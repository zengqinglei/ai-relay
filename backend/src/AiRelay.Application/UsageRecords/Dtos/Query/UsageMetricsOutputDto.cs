namespace AiRelay.Application.UsageRecords.Dtos.Query;

/// <summary>
/// 流量指标输出
/// </summary>
public class UsageMetricsOutputDto
{
    // 仅 Claude 的原始输入未包含缓存读取，建缓存单独计费。
    public long TotalTokens { get; set; }

    /// <summary>
    /// 今日总请求数
    /// </summary>
    public int TotalRequests { get; set; }

    /// <summary>紧邻当前查询区间、长度相同的上一周期请求数。</summary>
    public int PreviousRequests { get; init; }

    /// <summary>
    /// 请求数趋势 (百分比)
    /// </summary>
    public decimal RequestsTrend { get; set; }

    /// <summary>
    /// 当前 RPS
    /// </summary>
    public decimal CurrentRps { get; set; }

    /// <summary>
    /// 今日输入 Token 总数
    /// </summary>
    public long TotalInputTokens { get; set; }

    /// <summary>
    /// 今日输出 Token 总数
    /// </summary>
    public long TotalOutputTokens { get; set; }

    /// <summary>
    /// 今日总消耗金额
    /// </summary>
    public decimal TotalCost { get; set; }

    /// <summary>
    /// 今日成功请求数
    /// </summary>
    public int SuccessRequests { get; set; }

    /// <summary>
    /// 今日失败请求数
    /// </summary>
    public int FailedRequests { get; set; }
}
