namespace AiRelay.Application.UsageRecords.Dtos.Query;

/// <summary>
/// 趋势数据内部聚合传输对象
/// </summary>
public class TrendDataDto
{
    // 仅 Claude 的原始输入未包含缓存读取，建缓存单独计费。
    public long TotalTokens { get; set; }

    public DateTime Date { get; set; }
    public int Hour { get; set; }
    public int Requests { get; set; }
    public long InputTokens { get; set; }
    public long OutputTokens { get; set; }
}
