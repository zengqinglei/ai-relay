using AiRelay.Domain.UsageRecords;
using AiRelay.Application.UsageRecords.Dtos.Lifecycle;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.Utilities;
using AiRelay.Domain.UsageRecords.DomainServices;
using AiRelay.Domain.UsageRecords.Entities;
using AiRelay.Domain.UsageRecords.Repositories;
using Leistd.Ddd.Application.AppServices;
using Leistd.Data.Querying;
using Microsoft.Extensions.Logging;

namespace AiRelay.Application.UsageRecords.AppServices;

/// <summary>
/// 使用记录生命周期应用服务
/// </summary>
public class UsageLifecycleAppService(
    IUsageRecordRepository usageRepository,
    IUsageAttemptRepository attemptRepository,
    IUsageStatsRepository statsRepository,
    UsageRecordDomainService usageRecordDomainService,
    IQueryableAsyncExecuter asyncExecuter,
    ILogger<UsageLifecycleAppService> logger) : BaseAppService, IUsageLifecycleAppService
{
    public async Task<StartUsageOutputDto> StartUsageAsync(
        StartUsageInputDto input,
        CancellationToken cancellationToken = default)
    {
        var record = new UsageRecord(
            input.UsageRecordId,
            input.UserId,
            input.Source,
            input.CorrelationId,
            input.SessionId,
            input.ApiKeyId,
            input.ApiKeyName,
            input.IsStreaming,
            input.DownRequestMethod,
            input.DownRequestUrl,
            input.DownModelId,
            input.DownClientIp,
            input.DownUserAgent,
            UsageRedaction.Headers(input.DownRequestHeaders),
            UsageRedaction.Body(input.DownRequestBody));

        await usageRepository.InsertAsync(record, cancellationToken);

        logger.LogDebug(
            "Starting usage: Id={UsageId}, UserId={UserId}, Source={Source}, Path={Path}",
            record.Id,
            record.UserId,
            record.Source,
            input.DownRequestUrl);

        return new StartUsageOutputDto { UsageRecordId = record.Id };
    }

    public async Task StartAttemptAsync(
        StartAttemptInputDto input,
        CancellationToken cancellationToken = default)
    {
        var attempt = new UsageRecordAttempt(
            input.UsageRecordId,
            input.AttemptNumber,
            input.AccountTokenId,
            input.AccountTokenName,
            input.Provider,
            input.AuthMethod,
            input.ProviderGroupId,
            input.ProviderGroupName,
            input.GroupRateMultiplier,
            input.UpModelId,
            input.UpUserAgent,
            input.UpRequestUrl,
            UsageRedaction.Headers(input.UpRequestHeaders),
            UsageRedaction.Body(input.UpRequestBody));

        await attemptRepository.InsertAsync(attempt, cancellationToken);

        logger.LogDebug(
            "Starting usage attempt: UsageId={UsageId}, Attempt={AttemptNumber}, Account={AccountName}",
            input.UsageRecordId,
            input.AttemptNumber,
            input.AccountTokenName);
    }

    public async Task CompleteAttemptAsync(
        CompleteAttemptInputDto input,
        CancellationToken cancellationToken = default)
    {
        var query = await attemptRepository.GetWithDetailAsync(cancellationToken);
        var attempt = await asyncExecuter.SingleOrDefaultAsync(
            query.Where(a => a.UsageRecordId == input.UsageRecordId && a.AttemptNumber == input.AttemptNumber),
            cancellationToken);

        if (attempt == null)
        {
            logger.LogWarning("Usage attempt not found: UsageId={UsageId}, Attempt={AttemptNumber}",
                input.UsageRecordId, input.AttemptNumber);
            return;
        }

        attempt.Complete(
            input.UpStatusCode,
            input.DurationMs,
            input.Status,
            input.StatusDescription,
            UsageRedaction.Body(input.UpResponseBody),
            UsageRedaction.Headers(input.UpRequestHeaders),
            UsageRedaction.Body(input.UpRequestBody));
        await attemptRepository.UpdateAsync(attempt, cancellationToken: cancellationToken);

        // 累加账号调用次数统计
        await statsRepository.AccumulateAccountCallAsync(attempt.AccountTokenId,
            input.Status == UsageStatus.Success, LocalDayAnchor.GetTodayUtcAnchor(), cancellationToken);

        logger.LogDebug(
            "Completed usageRecordAttempt: UsageId={UsageId}, Attempt={AttemptNumber}, Status={Status}",
            input.UsageRecordId,
            input.AttemptNumber,
            input.Status);
    }

    public async Task FinishUsageAsync(
        FinishUsageInputDto input,
        CancellationToken cancellationToken = default)
    {
        var query = await usageRepository.GetWithDetailAsync(cancellationToken);
        var record = await asyncExecuter.SingleOrDefaultAsync(query.Where(x => x.Id == input.UsageRecordId), cancellationToken);

        if (record == null)
        {
            logger.LogWarning("Usage record not found: Id={UsageId}", input.UsageRecordId);
            return;
        }

        // 从最后一次 Attempt 取 group/account/upModel 信息（用于定价和缓存统计）
        var attemptQuery = await attemptRepository.GetQueryableAsync(cancellationToken);
        var lastAttempt = await asyncExecuter.FirstOrDefaultAsync(
            attemptQuery
                .Where(a => a.UsageRecordId == input.UsageRecordId)
                .OrderByDescending(a => a.AttemptNumber),
            cancellationToken);

        var groupRateMultiplier = lastAttempt?.GroupRateMultiplier ?? 1m;
        var upModelId = lastAttempt?.UpModelId;
        var accountTokenId = lastAttempt?.AccountTokenId;

        await usageRecordDomainService.ProcessCompletionAsync(
            record,
            groupRateMultiplier,
            input.Duration,
            input.Status,
            input.StatusDescription,
            UsageRedaction.Body(input.DownResponseBody),
            input.InputTokens,
            input.OutputTokens,
            input.CacheReadTokens,
            input.CacheCreationTokens,
            input.AttemptCount,
            input.DownStatusCode,
            upModelId,
            UsageRedaction.Headers(input.DownRequestHeaders),
            UsageRedaction.Body(input.DownRequestBody),
            input.InputIncludesCacheRead,
            cancellationToken);

        logger.LogDebug(
            "Completed usage: Id={UsageRecordId}, Source={Source}, Tokens={In}/{Out}, Cost={Cost}",
            input.UsageRecordId,
            record.Source,
            input.InputTokens,
            input.OutputTokens,
            record.FinalCost);

        // 累加统计到 ApiKey
        var tokens = (long)(record.InputTokens ?? 0) + (record.OutputTokens ?? 0);
        if (!input.InputIncludesCacheRead)
            tokens += record.CacheReadTokens ?? 0;
        var cost = record.FinalCost ?? 0m;
        var isSuccess = record.Status == UsageStatus.Success;

        var anchor = LocalDayAnchor.GetTodayUtcAnchor();
        if (record.ApiKeyId.HasValue)
        {
            await statsRepository.AccumulateApiKeyAsync(record.ApiKeyId.Value, tokens, cost, isSuccess, anchor, cancellationToken);
        }

        // 若有最终账号，累加 token/cost 统计
        if (accountTokenId.HasValue)
        {
            await statsRepository.AccumulateAccountCostAsync(accountTokenId.Value, tokens, cost, anchor, cancellationToken);
        }
    }
}
