using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Context;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Processor;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.SignatureCache;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider.Dto;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Cleaning;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Processor.Common;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Processor.Google;
using Microsoft.Extensions.Logging;

namespace AiRelay.Infrastructure.Shared.ExternalServices.ModelClient;

public class GeminiApiChatModelHandler(
    ChatModelConnectionOptions options,
    IHttpClientFactory httpClientFactory,
    GoogleJsonSchemaCleaner googleJsonSchemaCleaner,
    GoogleSignatureCleaner googleSignatureCleaner,
    GeminiSystemPromptInjector geminiSystemPromptInjector,
    IModelProvider modelProvider,
    ISignatureCache signatureCache,
    ILogger<GeminiApiChatModelHandler> logger)
    : GoogleInternalChatModelHandlerBase(options, httpClientFactory, signatureCache, logger)
{
    public override bool Supports(Provider provider, AuthMethod authMethod) =>
        provider == Provider.Gemini && authMethod == AuthMethod.ApiKey;

    protected override IReadOnlyList<IRequestProcessor> GetRequestProcessors(
        DownRequestContext down, int degradationLevel)
    {
        return [
            new ModelIdMappingRequestProcessor(modelProvider, Options.Provider, Options),
            new GoogleUrlRequestProcessor(Options),
            new GoogleHeaderRequestProcessor(Options),
            new GoogleModifyBodyRequestProcessor(
                Options, googleJsonSchemaCleaner, Logger,
                geminiSystemPromptInjector: geminiSystemPromptInjector),
            new GoogleDegradationRequestProcessor(degradationLevel, googleSignatureCleaner)
        ];
    }

    protected override string? GetFallbackBaseUrl(int statusCode) => null;

    public override void ExtractModelInfo(DownRequestContext down, Guid apiKeyId)
    {
        // 1. 提取 ModelId — 优先从 URL 路径提取
        if (!string.IsNullOrEmpty(down.RelativePath) && down.RelativePath.Contains("/models/"))
        {
            var parts = down.RelativePath.Split(["/models/"], StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length > 0)
            {
                var potentialModel = parts.Last();
                var colonIndex = potentialModel.IndexOf(':');
                if (colonIndex > 0)
                    down.ModelId = potentialModel[..colonIndex];
                else
                {
                    var slashIndex = potentialModel.IndexOf('/');
                    down.ModelId = slashIndex > 0 ? potentialModel[..slashIndex] : potentialModel;
                }
            }
        }

        // 2. 从 Body 提取
        if (string.IsNullOrEmpty(down.ModelId) &&
            down.ExtractedProps.TryGetValue("public.model", out var modelId) &&
            !string.IsNullOrWhiteSpace(modelId))
        {
            down.ModelId = modelId;
        }

        // ========== 提取 SessionHash ==========
        // 优先级 1: Gemini CLI 专用逻辑 (从 tmp 目录提取)
        // ApiKey 场景：通过 header x-gemini-api-privileged-user-id + tmpDirHash 组合
        if (down.ExtractedProps.TryGetValue("google.cli_tmp_hash", out var tmpDirHash) && !string.IsNullOrWhiteSpace(tmpDirHash))
        {
            string? privilegedUserId = null;
            if (down.Headers.TryGetValue("x-gemini-api-privileged-user-id", out var headerVal))
                privilegedUserId = headerVal;

            if (!string.IsNullOrWhiteSpace(privilegedUserId))
            {
                var combined = $"{privilegedUserId.Trim()}:{tmpDirHash}";
                var hashBytes = SHA256.HashData(Encoding.UTF8.GetBytes(combined));
                down.SessionId = Convert.ToHexString(hashBytes).ToLowerInvariant();
            }
            else
            {
                down.SessionId = tmpDirHash;
            }
            return;
        }

        // 优先级 2: 第一条消息内容
        if (down.ExtractedProps.TryGetValue("public.fingerprint", out var text) && !string.IsNullOrWhiteSpace(text))
        {
            down.SessionId = GenerateSessionHashWithContext(text, down, apiKeyId);
            return;
        }
    }

    public override async Task<IReadOnlyList<ModelOption>?> GetModelsAsync(CancellationToken ct = default)
    {
        // Gemini API Key 通过 URL 参数传递，Processor 会自动处理
        var down = new DownRequestContext
        {
            Method = HttpMethod.Get,
            RelativePath = "/v1beta/models",
            Headers = []
        };

        var up = await ProcessRequestContextAsync(down, 0, ct);
        using var response = await SendCoreRequestAsync(up, down, ct);

        if (!response.IsSuccessStatusCode)
        {
            Logger.LogWarning("Gemini upstream model request failed: {StatusCode}", response.StatusCode);
            return null;
        }

        var json = await response.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(json);
        var models = new List<ModelOption>();

        if (doc.RootElement.TryGetProperty("models", out var modelsArray))
        {
            foreach (var item in modelsArray.EnumerateArray())
            {
                if (item.TryGetProperty("name", out var nameProp))
                {
                    var fullName = nameProp.GetString(); // "models/gemini-2.5-pro"
                    if (!string.IsNullOrEmpty(fullName) && fullName.StartsWith("models/"))
                    {
                        var modelIdStr = fullName[7..];

                        // 过滤：仅保留 generateContent 支持的模型
                        if (item.TryGetProperty("supportedGenerationMethods", out var methodsArray))
                        {
                            var methods = methodsArray.EnumerateArray()
                                .Select(m => m.GetString())
                                .Where(m => m != null)
                                .ToList();

                            if (methods.Contains("generateContent"))
                            {
                                var displayName = item.TryGetProperty("displayName", out var dispProp)
                                    ? dispProp.GetString() ?? modelIdStr
                                    : modelIdStr;
                                models.Add(new ModelOption(displayName, modelIdStr));
                            }
                        }
                    }
                }
            }
        }

        Logger.LogInformation("Gemini loaded {Count} upstream models", models.Count);
        return models.Count > 0 ? models : null;
    }

    public override DownRequestContext CreateChatDownContext(ChatDownContextInput input)
    {
        var json = new JsonObject
        {
            ["contents"] = new JsonArray(
                input.Messages
                    .Where(message => message.Role != ChatDownContextMessageRole.System)
                    .Select(message => (JsonNode)BuildGoogleMessage(message))
                    .ToArray())
        };

        var systemMessages = input.Messages
            .Where(message => message.Role == ChatDownContextMessageRole.System && !string.IsNullOrWhiteSpace(message.Content))
            .Select(message => message.Content!.Trim())
            .ToList();

        if (systemMessages.Count > 0)
        {
            json["systemInstruction"] = new JsonObject
            {
                ["parts"] = new JsonArray(
                    systemMessages.Select(text => (JsonNode)new JsonObject { ["text"] = text }).ToArray())
            };
        }

        var body = json.ToJsonString();

        return new DownRequestContext
        {
            Method = HttpMethod.Post,
            RelativePath = $"/v1beta/models/{input.ModelId}:streamGenerateContent",
            QueryString = "?alt=sse",
            ModelId = input.ModelId,
            SessionId = input.SessionId,
            Headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["content-type"] = "application/json"
            },
            RawStream = new MemoryStream(Encoding.UTF8.GetBytes(body)),
            PreloadedBodyPreview = body
        };
    }

    private static JsonObject BuildGoogleMessage(ChatDownContextMessageInput message)
    {
        var parts = new JsonArray();
        if (!string.IsNullOrWhiteSpace(message.Content))
        {
            parts.Add(new JsonObject { ["text"] = message.Content });
        }

        foreach (var attachment in message.Attachments ?? [])
        {
            if (!string.IsNullOrWhiteSpace(attachment.Data))
            {
                parts.Add(new JsonObject
                {
                    ["inlineData"] = new JsonObject
                    {
                        ["mimeType"] = attachment.MimeType,
                        ["data"] = attachment.Data
                    }
                });
            }
            else if (!string.IsNullOrWhiteSpace(attachment.Url))
            {
                parts.Add(new JsonObject
                {
                    ["fileData"] = new JsonObject
                    {
                        ["mimeType"] = attachment.MimeType,
                        ["fileUri"] = attachment.Url
                    }
                });
            }
        }

        return new JsonObject
        {
            ["role"] = message.Role == ChatDownContextMessageRole.Assistant ? "model" : "user",
            ["parts"] = parts
        };
    }
    public override Task<ModelErrorAnalysisResult> CheckRetryPolicyAsync(int statusCode, string? relativePath, Dictionary<string, IEnumerable<string>>? headers, string? responseBody) =>
        base.CheckRetryPolicyAsync(statusCode, relativePath, headers, responseBody);

    public override Task<ConnectionValidationResult> ValidateConnectionAsync(CancellationToken ct = default) =>
        Task.FromResult(new ConnectionValidationResult(true));
}
