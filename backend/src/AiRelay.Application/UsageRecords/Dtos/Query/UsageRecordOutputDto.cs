using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.UsageRecords.ValueObjects;

namespace AiRelay.Application.UsageRecords.Dtos.Query;

/// <summary>
/// 使用记录列表输出（含最新一次 Attempt 的关键字段）
/// </summary>
public class UsageRecordOutputDto
{
    // 仅 Claude 的原始输入未包含缓存读取，建缓存单独计费。
    public long TotalTokens { get; set; }

    /// <summary>记录 ID</summary>
    public Guid Id { get; set; }

    /// <summary>所属用户 ID</summary>
    public Guid UserId { get; set; }

    /// <summary>所属用户名</summary>
    public string? Username { get; set; }

    /// <summary>所属用户邮箱</summary>
    public string? Email { get; set; }

    /// <summary>请求时间</summary>
    public DateTime CreationTime { get; set; }

    /// <summary>来源</summary>
    public UsageSource Source { get; set; }

    /// <summary>API KEY 名称</summary>
    public string? ApiKeyName { get; set; }

    /// <summary>会话ID</summary>
    public string? SessionId { get; set; }

    /// <summary>供应商</summary>
    public Provider? Provider { get; set; }

    /// <summary>下游请求模型ID</summary>
    public string? DownModelId { get; set; }

    /// <summary>请求路径</summary>
    public string DownRequestUrl { get; set; } = string.Empty;

    /// <summary>请求方法</summary>
    public string DownRequestMethod { get; set; } = "POST";

    /// <summary>是否流式</summary>
    public bool IsStreaming { get; set; }

    /// <summary>User Agent</summary>
    public string DownUserAgent { get; set; } = string.Empty;

    /// <summary>输入 Token 数</summary>
    public int? InputTokens { get; set; }

    /// <summary>输出 Token 数</summary>
    public int? OutputTokens { get; set; }

    /// <summary>缓存读取 Token 数</summary>
    public int? CacheReadTokens { get; set; }

    /// <summary>缓存创建 Token 数</summary>
    public int? CacheCreationTokens { get; set; }

    /// <summary>请求 IP</summary>
    public string DownClientIp { get; set; } = string.Empty;

    /// <summary>消耗金额</summary>
    public decimal? FinalCost { get; set; }

    /// <summary>状态</summary>
    public UsageStatus Status { get; set; }

    /// <summary>耗时（毫秒）</summary>
    public long? DurationMs { get; set; }

    /// <summary>状态描述 (错误信息)</summary>
    public string? StatusDescription { get; set; }

    /// <summary>总尝试次数</summary>
    public int AttemptCount { get; set; }

    // --- 来自最新一次 Attempt ---

    /// <summary>分组名称（取最新 Attempt）</summary>
    public string? ProviderGroupName { get; set; }

    /// <summary>账号名称（取最新 Attempt）</summary>
    public string? AccountTokenName { get; set; }

    /// <summary>上游模型ID（取最新 Attempt）</summary>
    public string? UpModelId { get; set; }

    /// <summary>上游状态码（取最新 Attempt）</summary>
    public int? UpStatusCode { get; set; }

    /// <summary>返回给下游客户端的 HTTP 状态码</summary>
    public int? DownStatusCode { get; set; }

    /// <summary>认证方式（取最新 Attempt）</summary>
    public AuthMethod? AuthMethod { get; set; }
}
