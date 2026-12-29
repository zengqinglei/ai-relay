using AiRelay.Domain.UsageRecords.ValueObjects;

namespace AiRelay.Application.UsageRecords.Dtos.Query;

public class UsageRecordDetailOutputDto
{
    // 仅 Claude 的原始输入未包含缓存读取，建缓存单独计费。
    public long TotalTokens { get; set; }

    public Guid UsageRecordId { get; set; }
    public UsageSource Source { get; set; }
    public string? ApiKeyName { get; set; }
    public string? DownRequestUrl { get; set; }
    public string? DownRequestHeaders { get; set; }
    public string? DownRequestBody { get; set; }
    public string? DownResponseBody { get; set; }
    public List<UsageRecordAttemptOutputDto> Attempts { get; set; } = [];
}

