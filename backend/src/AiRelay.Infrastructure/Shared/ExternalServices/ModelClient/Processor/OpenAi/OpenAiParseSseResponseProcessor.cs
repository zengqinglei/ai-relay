using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Processor;

namespace AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Processor.OpenAi;

/// <summary>
/// OpenAI 平台 SSE 解析 Processor
/// 内聚原 OpenAiChatModelResponseParser 的全部逻辑，直接操作 StreamEvent 消除中间对象分配
/// </summary>
public class OpenAiParseSseResponseProcessor : IResponseProcessor
{
    private static readonly Regex ImageMarkdownRegex = new(@"!\[.*?\]\((.*?)\)", RegexOptions.Compiled);

    public bool RequiresMutation => false;

    public Task ProcessAsync(StreamEvent evt, CancellationToken ct)
    {
        if (evt.Type == StreamEventType.Error) return Task.CompletedTask;

        if (evt.SseLine != null)
            ParseChunk(evt.SseLine, evt);
        else if (evt.Content != null)
        {
            ParseCompleteResponse(evt);
        }

        return Task.CompletedTask;
    }

    private static void ParseChunk(string chunk, StreamEvent evt)
    {
        var trimmed = chunk.Trim();
        if (string.IsNullOrEmpty(trimmed) || !trimmed.StartsWith("data: ")) return;

        var json = trimmed[6..].Trim();
        if (json == "[DONE]") { evt.IsComplete = true; return; }

        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;

            if (root.TryGetProperty("type", out var typeProperty))
            {
                // Responses API 格式
                switch (typeProperty.GetString())
                {
                    case "response.output_text.delta":
                        if (root.TryGetProperty("delta", out var delta))
                        {
                            var text = delta.GetString();
                            evt.Content = text;
                            if (!string.IsNullOrEmpty(text)) evt.HasOutput = true;
                        }
                        break;

                    case "response.reasoning_summary_text.delta":
                        if (root.TryGetProperty("delta", out var reasoningDelta))
                        {
                            evt.ReasoningContent = reasoningDelta.GetString();
                        }
                        break;

                    case "response.output_item.added":
                        // 工具调用 item 开始即代表有输出意图
                        if (root.TryGetProperty("item", out var item) &&
                            item.TryGetProperty("type", out var itemType) &&
                            itemType.GetString() == "function_call")
                        {
                            evt.HasOutput = true;
                        }
                        break;

                    case "response.completed":
                        evt.IsComplete = true;
                        if (root.TryGetProperty("response", out var response))
                        {
                            if (response.TryGetProperty("model", out var m)) evt.ModelId ??= m.GetString();
                            if (response.TryGetProperty("usage", out var u)) evt.Usage = ExtractResponsesApiUsage(u);
                        }
                        break;

                    case "response.failed":
                        string? errorMsg = null;
                        if (root.TryGetProperty("response", out var failedResponse) &&
                            failedResponse.TryGetProperty("error", out var error))
                        {
                            if (error.TryGetProperty("message", out var msg))
                                errorMsg = msg.GetString();
                            if (error.TryGetProperty("code", out var code))
                            {
                                var codeStr = code.GetString();
                                errorMsg = string.IsNullOrEmpty(errorMsg)
                                    ? $"Error code: {codeStr}"
                                    : $"{errorMsg} (code: {codeStr})";
                            }
                        }
                        evt.Type = StreamEventType.Error;
                        evt.Content = errorMsg ?? "Unknown error from upstream";
                        break;
                }
            }
            else
            {
                // Chat Completions API 格式
                if (root.TryGetProperty("model", out var modelProp)) evt.ModelId ??= modelProp.GetString();

                if (root.TryGetProperty("choices", out var choices) && choices.GetArrayLength() > 0)
                {
                    var choice = choices[0];
                    if (choice.TryGetProperty("delta", out var delta))
                    {
                        if (delta.TryGetProperty("content", out var c))
                        {
                            var text = c.GetString();
                            evt.Content = text;
                            if (!string.IsNullOrEmpty(text))
                            {
                                evt.HasOutput = true;
                                ExtractInlineData(evt);
                            }
                        }

                        if (delta.TryGetProperty("tool_calls", out _))
                        {
                            evt.HasOutput = true;
                        }

                        if (delta.TryGetProperty("reasoning_content", out var reasoningNode) &&
                            reasoningNode.ValueKind == JsonValueKind.String)
                        {
                            evt.ReasoningContent = reasoningNode.GetString();
                        }
                    }
                }
                else if (root.TryGetProperty("error", out var errorProp))
                {
                    evt.Type = StreamEventType.Error;

                    string? errorMsg = null;
                    if (errorProp.TryGetProperty("message", out var msg))
                    {
                        errorMsg = msg.GetString();
                    }
                    evt.Content = errorMsg ?? errorProp.ToString();
                }

                if (root.TryGetProperty("usage", out var u)) evt.Usage = ExtractUsage(u);
            }
        }
        catch { }
    }

    private static void ParseCompleteResponse(StreamEvent evt)
    {
        // If the body is SSE text (upstream returned SSE without text/event-stream header),
        // skip JSON parsing here and let OpenAiBufferedChatResponseProcessor.ProcessFullBody handle it.
        // Attempting JsonDocument.Parse on multi-line SSE would fail and corrupt the event.
        var trimmed = evt.Content!.AsSpan().TrimStart();
        if (trimmed.StartsWith("data:".AsSpan(), StringComparison.Ordinal) ||
            trimmed.StartsWith("event:".AsSpan(), StringComparison.Ordinal))
            return;

        try
        {
            using var doc = JsonDocument.Parse(evt.Content!);
            var root = doc.RootElement;

            if (root.TryGetProperty("model", out var modelProp)) evt.ModelId ??= modelProp.GetString();

            // 兼容端点可能返回另一种格式，依据报文而非请求路径辨认用量。
            bool responsesUsage = false;
            if (root.TryGetProperty("usage", out var usage) && usage.ValueKind == JsonValueKind.Object)
            {
                responsesUsage = usage.TryGetProperty("input_tokens", out _) ||
                                 usage.TryGetProperty("output_tokens", out _) ||
                                 usage.TryGetProperty("input_tokens_details", out _);
                evt.Usage = responsesUsage ? ExtractResponsesApiUsage(usage) : ExtractUsage(usage);
            }

            if (responsesUsage || root.TryGetProperty("output", out _) ||
                (root.TryGetProperty("object", out var kind) && kind.ValueEquals("response")))
            {
                ParseResponsesOutput(root, evt);
            }
            else if (root.TryGetProperty("choices", out var choices) && choices.GetArrayLength() > 0)
            {
                var choice = choices[0];
                if (choice.TryGetProperty("message", out var message) &&
                    message.TryGetProperty("content", out var c))
                {
                    evt.Content = c.GetString();
                    ExtractInlineData(evt);
                }
            }
        }
        catch
        {
            evt.Type = StreamEventType.Error;
            evt.Content = "Invalid JSON response";
        }

        evt.IsComplete = true;
    }

    private static void ParseResponsesOutput(JsonElement root, StreamEvent evt)
    {
        bool hasError = root.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.Object;
        if (hasError || (root.TryGetProperty("status", out var status) && status.GetString() is "failed" or "cancelled"))
        {
            evt.Type = StreamEventType.Error;
            evt.IsTerminalFailure = true;
            evt.Content = hasError && error.TryGetProperty("message", out var message)
                ? message.GetString()
                : "Upstream response failed or was cancelled";
            return;
        }

        if (!root.TryGetProperty("output", out var output) || output.ValueKind != JsonValueKind.Array) return;

        var text = new StringBuilder();
        foreach (var item in output.EnumerateArray())
        {
            if (!item.TryGetProperty("type", out var type)) continue;
            if (type.ValueEquals("function_call")) evt.HasOutput = true;
            if (!type.ValueEquals("message") || !item.TryGetProperty("content", out var content) ||
                content.ValueKind != JsonValueKind.Array) continue;

            foreach (var part in content.EnumerateArray())
            {
                if (part.TryGetProperty("type", out var partType) && partType.ValueEquals("output_text") &&
                    part.TryGetProperty("text", out var value))
                    text.Append(value.GetString());
            }
        }

        evt.Content = text.Length == 0 ? null : text.ToString();
        evt.HasOutput |= text.Length > 0;
        ExtractInlineData(evt);
    }

    private static void ExtractInlineData(StreamEvent evt)
    {
        if (string.IsNullOrEmpty(evt.Content)) return;

        var matches = ImageMarkdownRegex.Matches(evt.Content);
        if (matches.Count == 0) return;

        evt.InlineData ??= new List<InlineDataPart>();
        foreach (Match match in matches)
        {
            var url = match.Groups[1].Value;
            if (!string.IsNullOrEmpty(url))
            {
                // 默认探测图片 MIME 类型，通用可设为 image/png 或由前端探测
                evt.InlineData.Add(new InlineDataPart("image/png", Url: url));
            }
        }
    }

    private static ResponseUsage ExtractUsage(JsonElement usageElement)
    {
        int input = 0, output = 0, cached = 0;
        if (usageElement.TryGetProperty("prompt_tokens", out var pt)) input = pt.GetInt32();
        if (usageElement.TryGetProperty("completion_tokens", out var ct)) output = ct.GetInt32();
        if (usageElement.TryGetProperty("prompt_tokens_details", out var details))
        {
            if (details.TryGetProperty("cached_tokens", out var c)) cached = c.GetInt32();
        }
        return new ResponseUsage(input, output, cached, InputIncludesCacheRead: true);
    }

    private static ResponseUsage ExtractResponsesApiUsage(JsonElement usageElement)
    {
        int input = 0, output = 0, cached = 0;
        if (usageElement.TryGetProperty("input_tokens", out var it)) input = it.GetInt32();
        if (usageElement.TryGetProperty("output_tokens", out var ot)) output = ot.GetInt32();
        if (usageElement.TryGetProperty("input_tokens_details", out var details) && details.ValueKind == JsonValueKind.Object)
        {
            if (details.TryGetProperty("cached_tokens", out var c)) cached = c.GetInt32();
        }
        return new ResponseUsage(input, output, cached, InputIncludesCacheRead: true);
    }
}

