using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.ExternalServices.ModelClient;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Context;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Processor;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider.Dto;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Buffer;
using Microsoft.Extensions.Logging;
using System.Buffers;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace AiRelay.Infrastructure.Shared.ExternalServices.ModelClient;

public abstract partial class BaseChatModelHandler : IChatModelHandler
{
    private const int SessionHashLength = 16;
    private const int FallbackSessionIdLength = 19;
    protected const int BackoffBaseSeconds = 5;
    protected const int BackoffMaxSeconds = 3600;

    protected readonly ChatModelConnectionOptions Options;
    protected readonly IHttpClientFactory HttpClientFactory;
    protected readonly ILogger Logger;

    protected BaseChatModelHandler(
        ChatModelConnectionOptions options,
        IHttpClientFactory httpClientFactory,
        ILogger logger)
    {
        Options = options;
        HttpClientFactory = httpClientFactory;
        Logger = logger;
    }

    public abstract bool Supports(Provider provider, AuthMethod authMethod);

    protected virtual string? GetFallbackBaseUrl(int statusCode) => null;

    /// <summary>
    /// 子类根据请求路由和降级级别返回 Request Processor 列表
    /// </summary>
    protected abstract IReadOnlyList<IRequestProcessor> GetRequestProcessors(
        DownRequestContext down,
        int degradationLevel);

    /// <summary>
    /// 子类返回 Response Processor 列表（按平台 + 请求上下文定制）
    /// </summary>
    protected abstract IReadOnlyList<IResponseProcessor> GetResponseProcessors(
        UpRequestContext up,
        DownRequestContext down);

    // ═══════════════════════════════════════════════════════════════════
    // ProcessRequestContextAsync
    // ═══════════════════════════════════════════════════════════════════

    public async Task<UpRequestContext> ProcessRequestContextAsync(
        DownRequestContext down,
        int degradationLevel = 0,
        CancellationToken ct = default)
    {
        var up = new UpRequestContext { Method = down.Method, MappedModelId = down.ResolvedModelId ?? down.ModelId };

        foreach (var processor in GetRequestProcessors(down, degradationLevel))
        {
            await processor.ProcessAsync(down, up, ct);
        }

        return up;
    }

    // ═══════════════════════════════════════════════════════════════════
    // SendCoreRequestAsync（含 Fallback 重试，仅供内部及子类调用）
    // ═══════════════════════════════════════════════════════════════════

    protected async Task<HttpResponseMessage> SendCoreRequestAsync(
        UpRequestContext up, DownRequestContext down, CancellationToken ct = default)
    {
        var hasTriedFallback = false;

        while (true)
        {
            using var httpClient = HttpClientFactory.CreateClient("ModelProxyClient");

            // 统一交由 UpRequestContext 中心化构建请求报文
            using var request = up.BuildHttpRequestMessage(down);

            var response = await httpClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            if (response.IsSuccessStatusCode)
                return response;

            // 检查是否有备用 URL 可切换
            var fallbackUrl = GetFallbackBaseUrl((int)response.StatusCode);
            if (fallbackUrl != null && !hasTriedFallback)
            {
                Logger.LogWarning("Endpoint failed ({StatusCode}), switching endpoint", response.StatusCode);
                response.Dispose();
                hasTriedFallback = true;
                up.BaseUrl = fallbackUrl;
                continue;
            }

            return response;
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    // SendChatRequestAsync（Phase 1：发送请求，等待响应头）
    // ═══════════════════════════════════════════════════════════════════

    /// <summary>
    /// Phase 1：发送请求，等待响应头返回。
    /// 成功时 ProxyResponse.Events 携带懒加载事件流；
    /// 失败时 ProxyResponse.ErrorBody 携带错误体，HttpResponseMessage 已 Dispose。
    /// </summary>
    public async Task<ProxyResponse> SendChatRequestAsync(
        UpRequestContext up,
        DownRequestContext down,
        bool isStreaming,
        CancellationToken ct = default)
    {
        HttpResponseMessage response;
        try
        {
            response = await SendCoreRequestAsync(up, down, ct);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            // 非客户端主动取消 → 视为上游响应超时
            return new ProxyResponse(false, 504, new(), "Upstream timeout (Gateway Timeout)", null);
        }
        catch (Exception ex) when (ex is HttpRequestException || ex is IOException || ex is System.Net.Sockets.SocketException)
        {
            // 网络传输层异常（SSL 握手失败、DNS 失败、连接重置等）→ 转译为 502，触发中间件重试/切号
            var errorMsg = $"Transport error ({ex.GetType().Name}): {ex.Message}";
            Logger.LogWarning("Upstream transport error {ErrorType}", ex.GetType().Name);
            return new ProxyResponse(false, 502, [], errorMsg, null);
        }

        var statusCode = (int)response.StatusCode;
        var headers = ExtractResponseHeaders(response);

        if (!response.IsSuccessStatusCode)
        {
            var errorBody = await response.Content.ReadAsStringAsync(ct);
            response.Dispose();
            return new ProxyResponse(false, statusCode, headers, errorBody, null);
        }

        // Phase 2：懒加载事件流；非流式响应通过 Fast-Pass 整块透传，与流式路径等价
        var processors = GetResponseProcessors(up, down);
        bool isJson = string.Equals(response.Content.Headers.ContentType?.MediaType, "application/json", StringComparison.OrdinalIgnoreCase);
        return new ProxyResponse(true, statusCode, headers, null, StreamEventsAsync(response, processors, isJson, ct), isJson);
    }

    // ═══════════════════════════════════════════════════════════════════
    // StreamEventsAsync（Phase 2：读取上游字节流，解析事件）
    // ═══════════════════════════════════════════════════════════════════

    /// <summary>
    /// 持有 <paramref name="response"/> 所有权，在 finally 中 Dispose。
    /// <para>
    /// <b>双路径设计</b>：当 <c>requiresMutation = false</c> 时，原始字节以 Fast-Pass 方式整块透传，
    /// 同时仍执行 SSE 解析以采集 Usage / IsComplete 元数据（透传事件的 OriginalBytes ≠ null，
    /// 元数据事件的 OriginalBytes/ConvertedBytes = null，中间件侧通过 null 判断跳过转发）。
    /// </para>
    /// </summary>
    private async IAsyncEnumerable<StreamEvent> StreamEventsAsync(
        HttpResponseMessage response,
        IReadOnlyList<IResponseProcessor> processors,
        bool isJson,
        [EnumeratorCancellation] CancellationToken ct)
    {
        try
        {
            // Path A: Handle non-streaming JSON responses (e.g., error responses or direct JSON from providers)
            if (isJson)
            {
                var bodyBytes = await response.Content.ReadAsByteArrayAsync(ct);
                var bodyString = Encoding.UTF8.GetString(bodyBytes);
                var evt = new StreamEvent
                {
                    Content = bodyString,
                    IsComplete = true,
                    OriginalBytes = bodyBytes
                };
                foreach (var proc in processors) await proc.ProcessAsync(evt, ct);
                yield return evt;
                yield break;
            }

            // Path B: Handle SSE streaming responses
            var sseBuffer = new SseStreamBuffer();
            await using var responseStream = await response.Content.ReadAsStreamAsync(ct);
            var buffer = ArrayPool<byte>.Shared.Rent(8192);
            bool requiresMutation = processors.Any(p => p.RequiresMutation);
            bool firstChunkRead = false;

            try
            {
                int bytesRead;
                while ((bytesRead = await responseStream.ReadAsync(buffer, ct)) > 0)
                {
                    // ── 首包 HTML 检测（WAF/网关拦截页识别）──
                    // 仅检查第一个读取块的前缀，避免对每个块都做字符串扫描的性能开销。
                    // 上游返回 HTTP 200 + HTML body（如阿里云 WAF 验证页）时，
                    // 直接产出 Error 事件并终止枚举，触发健康检查的流崩溃重试逻辑。
                    if (!firstChunkRead)
                    {
                        firstChunkRead = true;
                        var prefix = Encoding.UTF8.GetString(buffer.AsSpan(0, Math.Min(bytesRead, 256)));
                        if (IsHtmlContent(prefix))
                        {
                            yield return new StreamEvent
                            {
                                Type = StreamEventType.Error,
                                Content = "Unexpected upstream HTML response",
                                OriginalBytes = buffer.AsSpan(0, bytesRead).ToArray()
                            };
                            yield break;
                        }
                    }

                    // Fast-pass：非变换路径整块透传，SSE 解析仅用于 Usage/IsComplete 元数据采集
                    if (!requiresMutation)
                        yield return new StreamEvent { OriginalBytes = buffer.AsSpan(0, bytesRead).ToArray() };

                    var lines = sseBuffer.ProcessChunk(buffer.AsSpan(0, bytesRead));
                    await foreach (var evt in ProcessLinesAsync(lines, requiresMutation, processors, ct))
                    {
                        yield return evt;
                        if (evt.IsComplete) yield break;
                    }
                }

                await foreach (var evt in ProcessLinesAsync(sseBuffer.Flush(), requiresMutation, processors, ct))
                {
                    yield return evt;
                    if (evt.IsComplete) yield break;
                }
            }
            finally
            {
                ArrayPool<byte>.Shared.Return(buffer);
            }

            // 补发完成事件（ConvertedBytes/OriginalBytes=null，让中间件补发 [DONE]）
            var completeEvt = new StreamEvent { IsComplete = true };
            foreach (var proc in processors) await proc.ProcessAsync(completeEvt, ct);
            yield return completeEvt;
        }
        finally
        {
            // 确保 HttpResponseMessage 在枚举完成（含取消）后正确释放
            response.Dispose();
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    // ProcessLinesAsync（文本行 → StreamEvent 转换与过滤）
    // ═══════════════════════════════════════════════════════════════════

    private static async IAsyncEnumerable<StreamEvent> ProcessLinesAsync(
        IEnumerable<string> lines,
        bool requiresMutation,
        IReadOnlyList<IResponseProcessor> processors,
        [EnumeratorCancellation] CancellationToken ct)
    {
        foreach (var line in lines)
        {
            if (string.IsNullOrEmpty(line))
            {
                if (requiresMutation) yield return new StreamEvent { OriginalBytes = "\n"u8.ToArray() };
                continue;
            }

            var trimmed = line.Trim();
            var evt = new StreamEvent();

            // Heuristic fallback: If a line in a supposedly SSE stream looks like a naked JSON object
            // (e.g., some proxies inject single-line JSON errors without 'data:' prefix),
            // we promote it to Content to allow processors to run ParseCompleteResponse.
            if (!trimmed.StartsWith("data:") && !trimmed.StartsWith("event:") && trimmed.StartsWith("{"))
            {
                evt.Content = line;
            }
            else
            {
                evt.SseLine = line;
            }

            if (requiresMutation)
            {
                evt.OriginalBytes = Encoding.UTF8.GetBytes(line + "\n\n");
            }

            foreach (var proc in processors) await proc.ProcessAsync(evt, ct);

            if (evt.Content != null || evt.ReasoningContent != null || evt.InlineData != null || evt.IsComplete
                || evt.Type == StreamEventType.Error || evt.Usage != null
                || evt.HasOutput
                || evt.OriginalBytes != null || evt.ConvertedBytes != null)
            {
                yield return evt;
            }
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    // Retry Policy
    // ═══════════════════════════════════════════════════════════════════

    public virtual Task<ModelErrorAnalysisResult> CheckRetryPolicyAsync(
        int statusCode,
        string? relativePath,
        Dictionary<string, IEnumerable<string>>? headers,
        string? responseBody)
    {
        var isOfficialAccount = string.IsNullOrEmpty(Options.BaseUrl);

        if (statusCode == 429 || statusCode == 503) // 限流 / 容量不足
        {
            return Task.FromResult(new ModelErrorAnalysisResult
            {
                RetryType = RetryType.RetrySameAccount,
                RetryAfter = ExtractRetryAfter(headers, responseBody)
            });
        }

        if (statusCode == 502 || statusCode == 504) // 网络层转译错误（Bad Gateway / Gateway Timeout）
        {
            // 这种错误通常是瞬时网络抖动或代理故障，允许同号重试，耗尽后由中间件切号
            return Task.FromResult(new ModelErrorAnalysisResult
            {
                RetryType = RetryType.RetrySameAccount,
                RetryAfter = ExtractRetryAfter(headers, responseBody)
            });
        }

        // 厂商特定的签名、配额等错误已由子类先行处理。
        if (!isOfficialAccount && statusCode is 400 or 413 or 422)
            return Task.FromResult(new ModelErrorAnalysisResult { RetryType = RetryType.NoRetry, RequestRejected = true });

        // 兜底策略：
        // 非官方中转账号的状态码/错误语义通常不稳定，保持改造前的宽松容错：
        // 未显式分类的 4xx/5xx 统一允许同号重试，耗尽后再交由外层切号。
        // 官方账号仍交由外层做一次盲切补偿或最终失败。
        if (!isOfficialAccount && statusCode >= 400)
        {
            return Task.FromResult(new ModelErrorAnalysisResult
            {
                RetryType = RetryType.RetrySameAccount,
                RetryAfter = ExtractRetryAfter(headers, responseBody)
            });
        }

        return Task.FromResult(new ModelErrorAnalysisResult { RetryType = RetryType.NoRetry });
    }

    public abstract void ExtractModelInfo(DownRequestContext down, Guid apiKeyId);
    public abstract DownRequestContext CreateChatDownContext(ChatDownContextInput input);
    public virtual Task<ConnectionValidationResult> ValidateConnectionAsync(CancellationToken ct = default) =>
        Task.FromResult(new ConnectionValidationResult(true));
    public virtual Task<IReadOnlyList<AccountQuotaInfo>?> FetchQuotaAsync(CancellationToken ct = default) =>
        Task.FromResult<IReadOnlyList<AccountQuotaInfo>?>(null);

    /// <summary>
    /// 从上游 API 拉取可用模型列表（默认不支持，返回 null）
    /// </summary>
    public virtual Task<IReadOnlyList<ModelOption>?> GetModelsAsync(CancellationToken ct = default) =>
        Task.FromResult<IReadOnlyList<ModelOption>?>(null);

    // ═══════════════════════════════════════════════════════════════════
    // Retry-After 解析
    // ═══════════════════════════════════════════════════════════════════

    /// <summary>
    /// 优先从响应头解析，其次从响应体文本中匹配。
    /// </summary>
    protected virtual TimeSpan? ExtractRetryAfter(
        Dictionary<string, IEnumerable<string>>? headers, string? body)
        => ExtractRetryAfterFromHeader(headers) ?? ExtractRetryAfterFromBody(body);

    private static TimeSpan? ExtractRetryAfterFromHeader(Dictionary<string, IEnumerable<string>>? headers)
    {
        if (headers == null || !headers.TryGetValue("Retry-After", out var values)) return null;

        var value = values.FirstOrDefault();
        if (string.IsNullOrEmpty(value)) return null;

        // 尝试解析为秒数
        if (double.TryParse(value, out var seconds))
            return TimeSpan.FromSeconds(seconds);

        // 尝试解析为 HTTP Date
        if (DateTime.TryParse(value, out var date))
        {
            var delta = date - DateTime.UtcNow;
            return delta > TimeSpan.Zero ? delta : TimeSpan.Zero;
        }

        return null;
    }

    private static TimeSpan? ExtractRetryAfterFromBody(string? body)
    {
        if (string.IsNullOrEmpty(body)) return null;

        return TryMatchDuration(RetryDelayRegex(), body)         // retryDelay: "8085.07s"
            ?? TryMatchDuration(QuotaResetDelayRegex(), body)   // quotaResetDelay: "2h14m45s"
            ?? TryMatchDuration(RetryAfterRegex(), body)        // retry-after: 60
            ?? TryMatchDuration(RetryAfterSecondsRegex(), body) // retry after 60 seconds
            ?? TryMatchDuration(WaitSecondsRegex(), body)       // wait 60 seconds
            ?? TryMatchDuration(SecondsLaterRegex(), body)      // 60 seconds later
            ?? TryMatchDuration(RateLimitResetRegex(), body);   // x-ratelimit-reset: 1234567890
    }

    private static TimeSpan? TryMatchDuration(Regex regex, string body)
    {
        var match = regex.Match(body);
        if (!match.Success) return null;

        var value = match.Groups[1].Value;

        if (int.TryParse(value, out var intValue))
        {
            // 大数值视为 Unix 时间戳
            if (intValue > 1_000_000_000)
            {
                var wait = (DateTimeOffset.FromUnixTimeSeconds(intValue).UtcDateTime - DateTime.UtcNow).TotalSeconds;
                return wait > 0 ? TimeSpan.FromSeconds(wait) : TimeSpan.Zero;
            }
            return TimeSpan.FromSeconds(intValue);
        }

        var durationSeconds = ParseDurationToSeconds(value);
        return durationSeconds.HasValue ? TimeSpan.FromSeconds(durationSeconds.Value) : null;
    }

    // ═══════════════════════════════════════════════════════════════════
    // 时长字符串解析（"591ms" / "8085.07s" / "2h14m45s"）
    // ═══════════════════════════════════════════════════════════════════

    protected static int? ParseDurationToSeconds(string? duration)
    {
        if (string.IsNullOrEmpty(duration)) return null;

        // 1. 毫秒格式: "591.851946ms"
        if (duration.EndsWith("ms", StringComparison.Ordinal))
        {
            var msValue = duration[..^2]; // 去除 "ms" 后缀
            return double.TryParse(msValue, NumberStyles.Float, CultureInfo.InvariantCulture, out var ms)
                ? (int)Math.Ceiling(ms / 1000.0)
                : null;
        }

        // 2. 纯秒格式: "8085.070001278s"（不含 h/m 组件）
        if (duration.EndsWith('s') && !duration.Contains('h') && !duration.Contains('m'))
        {
            var secValue = duration[..^1]; // 去除 "s" 后缀
            return double.TryParse(secValue, NumberStyles.Float, CultureInfo.InvariantCulture, out var secs)
                ? (int)Math.Ceiling(secs)
                : null;
        }

        // 3. 复合格式: "2h14m45.070001278s"
        // 负向断言确保匹配的单位前无小数点，且 m 不是 ms 的一部分
        int total = 0;

        var hourMatch = DurationHourRegex().Match(duration);
        if (hourMatch.Success && int.TryParse(hourMatch.Groups[1].Value, out var hours))
            total += hours * 3600;

        var minuteMatch = DurationMinuteRegex().Match(duration);
        if (minuteMatch.Success && int.TryParse(minuteMatch.Groups[1].Value, out var minutes))
            total += minutes * 60;

        var secondMatch = DurationSecondRegex().Match(duration);
        if (secondMatch.Success && double.TryParse(secondMatch.Groups[1].Value,
                NumberStyles.Float, CultureInfo.InvariantCulture, out var seconds))
            total += (int)Math.Ceiling(seconds);

        return total > 0 ? total : null;
    }

    // ═══════════════════════════════════════════════════════════════════
    // Session Hash 生成
    // ═══════════════════════════════════════════════════════════════════

    protected string GenerateSessionHashWithContext(
        string messageContent,
        DownRequestContext downContext,
        Guid apiKeyId,
        bool useUuidFormat = false)
    {
        if (string.IsNullOrEmpty(messageContent))
            return GenerateFallbackSessionId();

        // 核心因子：UA + KeyID + 内容指纹。
        // 这确保了：不同用户隔离、同一用户不同会话隔离、同一用户 UA 变更时尽量保持连贯。
        var ua = downContext.GetUserAgent() ?? string.Empty;
        var combined = $"{ua}:{apiKeyId}|{messageContent}";
        var hashBytes = SHA256.HashData(Encoding.UTF8.GetBytes(combined));
        var hex = Convert.ToHexString(hashBytes).ToLowerInvariant();

        if (useUuidFormat)
        {
            // 转换为标准的 UUID 格式以模拟官方客户端行为 (8-4-4-4-12)
            return $"{hex[..8]}-{hex[8..12]}-{hex[12..16]}-{hex[16..20]}-{hex[20..32]}";
        }

        return $"sid-{hex[..SessionHashLength]}";
    }

    protected static string GenerateFallbackSessionId() =>
        $"sid-{Guid.NewGuid():N}"[..FallbackSessionIdLength];

    // ═══════════════════════════════════════════════════════════════════
    // 通用辅助
    // ═══════════════════════════════════════════════════════════════════

    private static Dictionary<string, IEnumerable<string>> ExtractResponseHeaders(HttpResponseMessage response)
    {
        var headers = new Dictionary<string, IEnumerable<string>>(StringComparer.OrdinalIgnoreCase);
        foreach (var header in response.Headers)
            headers[header.Key] = header.Value;
        if (response.Content?.Headers != null)
            foreach (var header in response.Content.Headers)
                headers[header.Key] = header.Value;
        return headers;
    }

    // ═══════════════════════════════════════════════════════════════════
    // Source-Generated Regex（编译时生成，零运行时启动开销）
    // ═══════════════════════════════════════════════════════════════════

    // ── Retry-After 响应体模式 ──

    [GeneratedRegex(@"retryDelay[""']?\s*:\s*[""']?(\d+(?:\.\d+)?)[""']?s", RegexOptions.IgnoreCase)]
    private static partial Regex RetryDelayRegex();

    [GeneratedRegex(@"quotaResetDelay[""']?\s*:\s*[""']?([\dhms.]+)[""']?", RegexOptions.IgnoreCase)]
    private static partial Regex QuotaResetDelayRegex();

    [GeneratedRegex(@"retry[-_]?after[:\s=]+(\d+)", RegexOptions.IgnoreCase)]
    private static partial Regex RetryAfterRegex();

    [GeneratedRegex(@"retry\s+after\s+(\d+)\s*seconds?", RegexOptions.IgnoreCase)]
    private static partial Regex RetryAfterSecondsRegex();

    [GeneratedRegex(@"wait\s+(\d+)\s*seconds?", RegexOptions.IgnoreCase)]
    private static partial Regex WaitSecondsRegex();

    [GeneratedRegex(@"(\d+)\s*seconds?\s+later", RegexOptions.IgnoreCase)]
    private static partial Regex SecondsLaterRegex();

    [GeneratedRegex(@"x-ratelimit-reset:\s*(\d+)", RegexOptions.IgnoreCase)]
    private static partial Regex RateLimitResetRegex();

    // ── 复合时长格式解析 ──

    [GeneratedRegex(@"(?<![\d.])(\d+)h")]
    private static partial Regex DurationHourRegex();

    [GeneratedRegex(@"(?<![\d.])(\d+)m(?!s)")]
    private static partial Regex DurationMinuteRegex();

    [GeneratedRegex(@"(?<![\d.])(\d+(?:\.\d+)?)s")]
    private static partial Regex DurationSecondRegex();

    // ═══════════════════════════════════════════════════════════════════
    // WAF HTML 检测辅助方法
    // ═══════════════════════════════════════════════════════════════════

    private static bool IsHtmlContent(string prefix)
    {
        var trimmed = prefix.TrimStart();
        return trimmed.StartsWith("<!doctype", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("<html", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("<meta", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("<head", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("<script", StringComparison.OrdinalIgnoreCase);
    }
}
