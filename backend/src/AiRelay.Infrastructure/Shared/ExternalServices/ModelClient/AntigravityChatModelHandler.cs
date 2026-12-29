using System.Text;
using System.Text.Json.Nodes;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Processor.Common;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Processor.Google;
using Microsoft.Extensions.Logging;
using System.Text.Json;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider.Dto;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Context;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Processor;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.SignatureCache;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Cleaning;

namespace AiRelay.Infrastructure.Shared.ExternalServices.ModelClient;

/// <summary>
/// Antigravity 聊天模型客户端
/// </summary>
public sealed class AntigravityChatModelHandler(
    ChatModelConnectionOptions options,
    IHttpClientFactory httpClientFactory,
    IModelProvider modelProvider,
    GoogleJsonSchemaCleaner googleJsonSchemaCleaner,
    GoogleSignatureCleaner googleSignatureCleaner,
    AntigravityIdentityInjector antigravityIdentityInjector,
    ISignatureCache signatureCache,
    ILogger<AntigravityChatModelHandler> logger)
    : GoogleInternalChatModelHandlerBase(options, httpClientFactory, signatureCache, logger)
{
    public override bool Supports(Provider provider, AuthMethod authMethod) =>
        provider == Provider.Antigravity && authMethod == AuthMethod.OAuth;

    protected override IReadOnlyList<IRequestProcessor> GetRequestProcessors(
        DownRequestContext down, int degradationLevel)
    {
        return
        [
            new ModelIdMappingRequestProcessor(modelProvider, Options.Provider, Options),
            new GoogleUrlRequestProcessor(Options),
            new GoogleHeaderRequestProcessor(Options),
            new GoogleModifyBodyRequestProcessor(
                Options, googleJsonSchemaCleaner, Logger,
                antigravityIdentityInjector: antigravityIdentityInjector),
            new GoogleDegradationRequestProcessor(degradationLevel, googleSignatureCleaner),
        ];
    }

    public override void ExtractModelInfo(DownRequestContext down, Guid apiKeyId)
    {
        // 提取 ModelId
        if (down.ExtractedProps.TryGetValue("public.model", out var modelId) && !string.IsNullOrWhiteSpace(modelId))
        {
            down.ModelId = modelId;
        }

        // 优先级 1: conversation_id
        if (down.ExtractedProps.TryGetValue("public.conversation_id", out var id) && !string.IsNullOrWhiteSpace(id))
        {
            down.SessionId = id;
            return;
        }

        // 优先级 2: 第一条消息内容
        if (down.ExtractedProps.TryGetValue("public.fingerprint", out var text) && !string.IsNullOrWhiteSpace(text))
        {
            down.SessionId = GenerateSessionHashWithContext(text, down, apiKeyId);
            return;
        }
    }

    /// <summary>
    /// 拉取可用模型配额信息
    /// </summary>
    public override async Task<IReadOnlyList<AccountQuotaInfo>?> FetchQuotaAsync(CancellationToken ct = default)
    {
        var projectId = Options.ExtraProperties.TryGetValue("project_id", out var pid) ? pid : "";
        var body = JsonSerializer.Serialize(new { project = projectId });
        var down = new DownRequestContext
        {
            Method = HttpMethod.Post,
            RelativePath = "/v1internal:fetchAvailableModels",
            RawStream = new MemoryStream(Encoding.UTF8.GetBytes(body))
        };
        var up = await ProcessRequestContextAsync(down, 0, ct);
        using var response = await SendCoreRequestAsync(up, down, ct);

        if (!response.IsSuccessStatusCode)
        {
            Logger.LogDebug("Antigravity quota request failed: {StatusCode}", response.StatusCode);
            return null;
        }

        var json = await response.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(json);

        if (!doc.RootElement.TryGetProperty("models", out var models))
            return null;

        var quotaList = new List<AccountQuotaInfo>();

        foreach (var model in models.EnumerateObject())
        {
            var modelIdStr = model.Name;

            double? remainingFraction = null;
            string? resetTime = null;

            if (model.Value.TryGetProperty("quotaInfo", out var quotaInfo))
            {
                if (quotaInfo.TryGetProperty("remainingFraction", out var fraction))
                    remainingFraction = fraction.GetDouble();
                if (quotaInfo.TryGetProperty("resetTime", out var reset))
                    resetTime = reset.GetString();
            }

            quotaList.Add(new AccountQuotaInfo
            {
                ModelId = modelIdStr,
                RemainingQuota = remainingFraction.HasValue ? (int)(remainingFraction.Value * 100) : null,
                QuotaResetTime = resetTime,
                LastRefreshed = DateTime.UtcNow
            });
        }

        return quotaList.Count > 0 ? quotaList : null;
    }

    public override async Task<IReadOnlyList<ModelOption>?> GetModelsAsync(CancellationToken ct = default)
    {
        var quotaList = await FetchQuotaAsync(ct);
        if (quotaList == null || quotaList.Count == 0)
            return null;

        var upstreamModels = quotaList
            .Select(q => q.ModelId)
            .Where(m => !string.IsNullOrEmpty(m))
            .Distinct()
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        Logger.LogInformation("Antigravity loaded {Count} upstream models", upstreamModels.Count);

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
}
