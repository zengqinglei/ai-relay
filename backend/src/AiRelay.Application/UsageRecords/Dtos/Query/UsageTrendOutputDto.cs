namespace AiRelay.Application.UsageRecords.Dtos.Query;

/// <summary>
/// 流量趋势输出
/// </summary>
public class UsageTrendOutputDto
{
    // 仅 Claude 的原始输入未包含缓存读取，建缓存单独计费。
    public long TotalTokens { get; set; }

    /// <summary>
    /// 时间点 (HH:mm)
    /// </summary>
    public string Time { get; set; } = string.Empty;

    /// <summary>
    /// 请求数
    /// </summary>
    public int Requests { get; set; }

    /// <summary>
    /// 输入 Token
    /// </summary>
    public long InputTokens { get; set; }

    /// <summary>
    /// 输出 Token
    /// </summary>
    public long OutputTokens { get; set; }
}
