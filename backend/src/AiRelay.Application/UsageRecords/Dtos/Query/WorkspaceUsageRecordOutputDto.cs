using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.UsageRecords.ValueObjects;

namespace AiRelay.Application.UsageRecords.Dtos.Query;

/// <summary>工作区只按明确的字段清单投影，不随管理端 DTO 增加诊断数据。</summary>
public sealed record WorkspaceUsageRecordOutputDto(
    Guid Id, DateTime CreationTime, UsageSource Source, string? ApiKeyName, string? SessionId,
    Provider? Provider, string? ProviderGroupName, string? DownModelId, string? UpModelId,
    string DownRequestUrl, string DownRequestMethod, bool IsStreaming, string DownUserAgent,
    string DownClientIp, int? InputTokens, int? OutputTokens, int? CacheReadTokens,
    int? CacheCreationTokens, long TotalTokens, decimal? FinalCost, UsageStatus Status,
    long? DurationMs, int AttemptCount, int? UpStatusCode, int? DownStatusCode, string? StatusDescription)
{
    public static WorkspaceUsageRecordOutputDto From(UsageRecordOutputDto item) => new(
        item.Id, item.CreationTime, item.Source, item.ApiKeyName, item.SessionId, item.Provider,
        item.ProviderGroupName, item.DownModelId, item.UpModelId, item.DownRequestUrl,
        item.DownRequestMethod, item.IsStreaming, item.DownUserAgent, item.DownClientIp,
        item.InputTokens, item.OutputTokens, item.CacheReadTokens, item.CacheCreationTokens,
        item.TotalTokens, item.FinalCost, item.Status, item.DurationMs, item.AttemptCount,
        item.UpStatusCode, item.DownStatusCode, item.StatusDescription);
}

public sealed record WorkspaceUsageAttemptOutputDto(
    int AttemptNumber, Provider Provider, string? UpModelId, int? UpStatusCode, long DurationMs,
    UsageStatus Status, DateTime StartTime, DateTime EndTime, string? StatusDescription);

public sealed record WorkspaceUsageDetailOutputDto(
    Guid UsageRecordId, UsageSource Source, string? ApiKeyName, long TotalTokens,
    string? DownRequestUrl, string? DownRequestHeaders, string? DownRequestBody, string? DownResponseBody,
    IReadOnlyList<WorkspaceUsageAttemptOutputDto> Attempts)
{
    public static WorkspaceUsageDetailOutputDto From(UsageRecordDetailOutputDto item) => new(
        item.UsageRecordId, item.Source, item.ApiKeyName, item.TotalTokens, item.DownRequestUrl,
        item.DownRequestHeaders, item.DownRequestBody, item.DownResponseBody,
        item.Attempts.Select(a => new WorkspaceUsageAttemptOutputDto(
            a.AttemptNumber, a.Provider, a.UpModelId, a.UpStatusCode, a.DurationMs,
            a.Status, a.StartTime, a.EndTime, a.StatusDescription)).ToList());
}
