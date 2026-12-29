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

public class GeminiAccountChatModelHandler(
    ChatModelConnectionOptions options,
    IHttpClientFactory httpClientFactory,
    GoogleJsonSchemaCleaner googleJsonSchemaCleaner,
    GoogleSignatureCleaner googleSignatureCleaner,
    GeminiSystemPromptInjector geminiSystemPromptInjector,
    IModelProvider modelProvider,
    ISignatureCache signatureCache,
    ILogger<GeminiAccountChatModelHandler> logger)
    : GoogleInternalChatModelHandlerBase(options, httpClientFactory, signatureCache, logger)
{
    public override bool Supports(Provider provider, AuthMethod authMethod) =>
        provider == Provider.Gemini && authMethod == AuthMethod.OAuth;

    protected override IReadOnlyList<IRequestProcessor> GetRequestProcessors(
        DownRequestContext down, int degradationLevel)
    {
        return [
            new ModelIdMappingRequestProcessor(modelProvider, Options.Provider, Options),
            new GoogleUrlRequestProcessor(Options),
            new GoogleHeaderRequestProcessor(Options),
            new GoogleModifyBodyRequestProcessor(
                Options, googleJsonSchemaCleaner, Logger,
                geminiSystemPromptInjector: geminiSystemPromptInjector,
                signatureCache: SignatureCache),
            new GoogleDegradationRequestProcessor(degradationLevel, googleSignatureCleaner)
        ];
    }

    public override void ExtractModelInfo(DownRequestContext down, Guid apiKeyId)
    {
        // 提取 PromptIndex：统计 contents[]/messages[] 中 user 角色数量 - 1
        if (down.ExtractedProps.TryGetValue("public.user_role_count", out var countStr) &&
            int.TryParse(countStr, out var count) && count > 0)
        {
            down.PromptIndex = count - 1;
        }
        else
        {
            down.PromptIndex = 0;
        }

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
        if (down.ExtractedProps.TryGetValue("google.cli_tmp_hash", out var tmpDirHash) && !string.IsNullOrWhiteSpace(tmpDirHash))
        {
            down.ExtractedProps.TryGetValue("google.request_session_id", out var sessionId);
            if (string.IsNullOrWhiteSpace(sessionId))
            {
                down.ExtractedProps.TryGetValue("public.conversation_id", out sessionId);
            }

            if (!string.IsNullOrWhiteSpace(sessionId))
            {
                var combined = $"{sessionId.Trim()}:{tmpDirHash}";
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
        if (down.ExtractedProps.TryGetValue("public.fingerprint", out var fingerprint) && !string.IsNullOrWhiteSpace(fingerprint))
        {
            down.SessionId = GenerateSessionHashWithContext(fingerprint, down, apiKeyId);
            return;
        }
    }

    /// <summary>
    /// 拉取用户配额信息（包含可用模型列表）
    /// </summary>
    public override async Task<IReadOnlyList<AccountQuotaInfo>?> FetchQuotaAsync(CancellationToken ct = default)
    {
        var projectId = Options.ExtraProperties.TryGetValue("project_id", out var pid) ? pid : "";
        var body = JsonSerializer.Serialize(new { project = projectId });
        var down = new DownRequestContext
        {
            Method = HttpMethod.Post,
            RelativePath = "/v1internal:retrieveUserQuota",
            RawStream = new MemoryStream(Encoding.UTF8.GetBytes(body))
        };
        var up = await ProcessRequestContextAsync(down, 0, ct);
        using var response = await SendCoreRequestAsync(up, down, ct);

        if (!response.IsSuccessStatusCode)
        {
            Logger.LogDebug("Gemini OAuth quota request failed: {StatusCode}", response.StatusCode);
            return null;
        }

        var json = await response.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(json);

        if (!doc.RootElement.TryGetProperty("buckets", out var buckets))
            return null;

        var quotaBuckets = new List<AccountQuotaInfo>();

        foreach (var bucket in buckets.EnumerateArray())
        {
            var modelIdStr = bucket.TryGetProperty("modelId", out var modelIdProp)
                ? modelIdProp.GetString()
                : null;

            var resetTime = bucket.TryGetProperty("resetTime", out var resetProp)
                ? resetProp.GetString()
                : null;

            var tokenType = bucket.TryGetProperty("tokenType", out var tokenTypeProp)
                ? tokenTypeProp.GetString()
                : null;

            var remainingFraction = bucket.TryGetProperty("remainingFraction", out var fractionProp)
                ? fractionProp.GetDecimal()
                : 0m;

            if (!string.IsNullOrEmpty(modelIdStr))
            {
                quotaBuckets.Add(new AccountQuotaInfo
                {
                    ModelId = modelIdStr,
                    QuotaResetTime = resetTime ?? string.Empty
                });
            }
        }

        return quotaBuckets;
    }

    public override async Task<IReadOnlyList<ModelOption>?> GetModelsAsync(CancellationToken ct = default)
    {
        var buckets = await FetchQuotaAsync(ct);
        if (buckets == null || buckets.Count == 0)
            return null;

        var upstreamModels = buckets
            .Select(b => b.ModelId)
            .Where(m => !string.IsNullOrEmpty(m))
            .Distinct()
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        Logger.LogInformation("Gemini OAuth loaded {Count} upstream models", upstreamModels.Count);

        return upstreamModels.Select(m => new ModelOption(m!, m!)).ToList();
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
            RelativePath = "/v1internal:streamGenerateContent",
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
}
