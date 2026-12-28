using System.Net;
using AiRelay.Domain.ApiKeys;

namespace AiRelay.Domain.Shared.ExternalServices.ModelClient.Context;

/// <summary>
/// 下游请求上下文（客户端 → 网关）
/// 封装纯技术信息，不包含业务属性
/// 优化设计：全流式处理，零分配，禁止 LOH 驻留
/// </summary>
public class DownRequestContext
{
    // ============ 请求端点信息 ============
    public HttpMethod Method { get; init; } = HttpMethod.Post;
    public string RelativePath { get; init; } = string.Empty;
    public string? QueryString { get; init => field = WithoutApiKey(value, isUrl: false); }
    public Dictionary<string, string> Headers { get; init; } = new(StringComparer.OrdinalIgnoreCase);

    // ============ 原始数据域 ============
    /// <summary>
    /// 原始求体流（已开启 Buffering，随时可重置 Position=0 读取）
    /// 支持零分配网络直通（Streaming Network Pass-through）
    /// </summary>
    public Stream? RawStream { get; init; }

    /// <summary>
    /// 是否为 multipart 请求
    /// </summary>
    public bool IsMultipart { get; init; }

    // ============ 从拦截源懒加载一次性提取的字典缓存 ============
    public IReadOnlyDictionary<string, string> ExtractedProps { get; init; } = new Dictionary<string, string>();
    public string? PreloadedBodyPreview { get; init; }

    /// <summary>
    /// 是否为流式响应（从各个可能位置嗅探流标志）
    /// </summary>
    public bool IsStreaming
    {
        get
        {
            if (_isStreaming.HasValue) return _isStreaming.Value;

            // 1. 检查 QueryString
            if (QueryString?.Contains("stream=true", StringComparison.OrdinalIgnoreCase) == true)
            {
                _isStreaming = true;
                return true;
            }

            // 2. 检查 URL 路径（Gemini API: :streamGenerateContent）
            if (RelativePath?.Contains(":streamGenerateContent", StringComparison.OrdinalIgnoreCase) == true)
            {
                _isStreaming = true;
                return true;
            }

            // 3. 检查 Header（X-Stainless-Helper-Method: stream）
            if (Headers.TryGetValue("X-Stainless-Helper-Method", out var helperMethod) &&
                helperMethod.Equals("stream", StringComparison.OrdinalIgnoreCase))
            {
                _isStreaming = true;
                return true;
            }

            // 4. 检查解析好的特征字典
            if (ExtractedProps.TryGetValue("public.stream", out var streamStr) &&
                bool.TryParse(streamStr, out var isStream) && isStream)
            {
                _isStreaming = true;
                return true;
            }

            _isStreaming = false;
            return false;
        }
        init => _isStreaming = value;
    }
    private bool? _isStreaming;


    // ============ 提取的业务特征信息（由 ExtractModelInfo 赋值） ============
    // 只提供简单属性！这些属性的灌扫发生在一开始。

    public string? ModelId { get; set; }
    /// <summary>
    /// 路由解析后的当前模型 ID。auto 场景下由中间件初始化，failover 时由 ExecuteRouteAsync 更新。
    /// 所有路由/映射/限流逻辑应读取此属性而非 ModelId。ModelId 保持原始入站值不变。
    /// </summary>
    public string? ResolvedModelId { get; set; }
    public string? SessionId { get; set; }
    public string? DownRequestUrl { get; init => field = WithoutApiKey(value, isUrl: true); }
    public string? ClientIp { get; init; }

    // 模拟指纹信息
    public int? PromptIndex { get; set; }
    public string? StickySessionId { get; set; }
    public string? FingerprintClientId { get; set; }

    // ============ 辅助方法 ============
    // 在构造上下文时统一处理转发查询和用量 URL。仅解码参数名，保留原始顺序、重复项与转义。
    private static string? WithoutApiKey(string? value, bool isUrl)
    {
        if (string.IsNullOrEmpty(value)) return value;

        var start = isUrl ? value.IndexOf('?') + 1 : value.StartsWith('?') ? 1 : 0;
        if (isUrl && start == 0) return value;
        var query = value.AsSpan(start);
        if (!query.Contains('%') && !query.Contains(ApiKeyConstants.QueryParameterName, StringComparison.OrdinalIgnoreCase))
            return value;

        var parts = value[start..].Split('&', StringSplitOptions.RemoveEmptyEntries);
        var kept = parts.Where(static part =>
        {
            var separator = part.IndexOf('=');
            var name = separator < 0 ? part : part[..separator];
            return !string.Equals(WebUtility.UrlDecode(name), ApiKeyConstants.QueryParameterName, StringComparison.OrdinalIgnoreCase);
        }).ToArray();

        if (kept.Length == parts.Length) return value;
        if (kept.Length == 0) return start == 0 ? string.Empty : value[..(start - 1)];
        return value[..start] + string.Join('&', kept);
    }

    public string? GetUserAgent() => Headers.TryGetValue("user-agent", out var ua) ? ua : null;

}
