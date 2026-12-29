using AiRelay.Domain.UsageRecords;
using AiRelay.Application.Shared;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using Leistd.Data.Querying;
using AiRelay.Application.Shared.Paging;
using AiRelay.Application.UsageRecords.Dtos.Query;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.UsageRecords.Entities;
using Leistd.Ddd.Application.AppServices;
using Leistd.Data.Paging;
using Leistd.Ddd.Domain.Repositories;
using AiRelay.Domain.UsageRecords.Repositories;
using Leistd.ExceptionHandling;
using AiRelay.Domain.Shared.Errors;
using Leistd.ObjectMapping.Abstractions;

namespace AiRelay.Application.UsageRecords.AppServices;

/// <summary>
/// 使用记录应用服务实现
/// </summary>
public class UsageRecordAppService(
    IUsageRecordRepository usageRecordRepository,
    IUsageAttemptRepository usageRecordAttemptRepository,
    IRepository<User, Guid> userRepository,
    IQueryableAsyncExecuter asyncExecuter,
    IObjectMapper objectMapper,
    WorkspaceErrors errors,
    RelayDataScope scope) : BaseAppService, IUsageRecordAppService
{
    public async Task<UsageRecordDetailOutputDto> GetDetailAsync(Guid id, CancellationToken cancellationToken = default)
    {
        IQueryable<UsageRecord> query = await usageRecordRepository.GetWithDetailAsync(cancellationToken);

        var scopedUserId = scope.OwnerId(null);
        if (scopedUserId.HasValue)
        {
            query = query.Where(x => x.UserId == scopedUserId.Value);
        }

        var record = await asyncExecuter.SingleOrDefaultAsync(query.Where(x => x.Id == id), cancellationToken);

        if (record == null)
        {
            throw new BusinessException(RelayErrorCodes.NotFound, $"Usage record with id {id} not found.");
        }

        var attemptQuery = await usageRecordAttemptRepository.GetWithDetailAsync(cancellationToken);
        var attempts = await asyncExecuter.ToListAsync(
            attemptQuery
                .Where(x => x.UsageRecordId == id)
                .OrderBy(x => x.AttemptNumber),
            cancellationToken);

        var result = new UsageRecordDetailOutputDto
        {
            UsageRecordId = record.Id,
            TotalTokens = TotalTokens(record, attempts.LastOrDefault()),
            Source = record.Source,
            ApiKeyName = record.ApiKeyName,
            DownRequestUrl = record.DownRequestUrl,
            DownRequestHeaders = UsageRedaction.Headers(record.Detail?.DownRequestHeaders),
            DownRequestBody = UsageRedaction.Body(record.Detail?.DownRequestBody),
            DownResponseBody = UsageRedaction.Body(record.Detail?.DownResponseBody),
            Attempts = objectMapper.Map<List<UsageRecordAttempt>, List<UsageRecordAttemptOutputDto>>(attempts)
        };
        if (!scope.IsPlatform)
        {
            foreach (var attempt in result.Attempts)
            {
                attempt.StatusDescription = attempt.Status == UsageStatus.Failed
                    ? errors.Create(attempt.UpStatusCode, attempt.UpResponseBody).Content
                    : null;
            }

            if (record.Status == UsageStatus.Failed && result.DownResponseBody != null)
            {
                var last = result.Attempts.LastOrDefault();
                result.DownResponseBody = errors.Create(record.DownStatusCode,
                    last?.UpStatusCode == record.DownStatusCode ? last?.UpResponseBody : null).Content;
            }
        }
        return result;
    }

    public async Task<PagedResult<UsageRecordOutputDto>> GetPagedListAsync(
        UsageRecordPagedInputDto input,
        CancellationToken cancellationToken = default)
    {
        IQueryable<UsageRecord> query = await usageRecordRepository.GetWithAttemptsAsync(cancellationToken);
        var scopedUserId = scope.OwnerId(input.OnlyCurrentUser);
        if (scopedUserId.HasValue)
        {
            query = query.Where(r => r.UserId == scopedUserId.Value);
        }

        if (!string.IsNullOrWhiteSpace(input.SessionId))
            query = query.Where(r => r.SessionId == input.SessionId);

        if (!string.IsNullOrWhiteSpace(input.Keyword))
        {
            var keyword = input.Keyword.Trim();
            var includeAccounts = scope.IsPlatform;
            var matchedUserIds = await userRepository
                .GetListAsync(u => u.Username.Contains(keyword), cancellationToken);
            var userIds = matchedUserIds.Select(u => u.Id).ToList();

            query = query.Where(r =>
                (r.ApiKeyName != null && r.ApiKeyName.Contains(keyword)) ||
                (r.DownModelId != null && r.DownModelId.Contains(keyword)) ||
                (r.SessionId != null && r.SessionId.Contains(keyword)) ||
                (r.DownRequestUrl != null && r.DownRequestUrl.Contains(keyword)) ||
                (r.DownUserAgent != null && r.DownUserAgent.Contains(keyword)) ||
                (r.DownClientIp != null && r.DownClientIp.Contains(keyword)) ||
                userIds.Contains(r.UserId) ||
                r.Attempts.Any(a =>
                    (includeAccounts && a.AccountTokenName != null && a.AccountTokenName.Contains(keyword)) ||
                    (a.UpModelId != null && a.UpModelId.Contains(keyword))
                )
            );
        }

        if (input.Status.HasValue)
        {
            query = query.Where(r => r.Status == input.Status.Value);
        }

        if (input.Source.HasValue)
        {
            query = query.Where(r => r.Source == input.Source.Value);
        }

        if (input.Provider.HasValue)
        {
            query = query.Where(r => r.Attempts.Any(a => a.Provider == input.Provider.Value));
        }

        if (input.ProviderGroupId.HasValue)
        {
            query = query.Where(r => r.Attempts.Any(a => a.ProviderGroupId == input.ProviderGroupId.Value));
        }

        if (scope.IsPlatform && input.AuthMethod.HasValue)
        {
            query = query.Where(r => r.Attempts.Any(a => a.AuthMethod == input.AuthMethod.Value));
        }

        if (input.StartTime.HasValue)
        {
            query = query.Where(r => r.CreationTime >= input.StartTime.Value);
        }

        if (input.EndTime.HasValue)
        {
            query = query.Where(r => r.CreationTime < input.EndTime.Value);
        }

        var totalCount = await asyncExecuter.CountAsync(query, cancellationToken);

        var sorting = input.Sorting ?? $"{nameof(UsageRecord.CreationTime)} desc";
        sorting = System.Text.RegularExpressions.Regex.Replace(
            sorting,
            @"\b(finalCost|inputTokens|outputTokens|durationMs)\b",
            m => $"({m.Value} ?? 0)",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);

        var sortedQuery = query.OrderBySorting(sorting).ThenBy(x => x.Id);

        var workspace = !scope.IsPlatform;
        var pagedRecords = await asyncExecuter.ToListAsync(
            sortedQuery
                .Skip(input.Offset)
                .Take(input.Limit)
                .Select(r => new
                {
                    Record = r,
                    Rejection = workspace && r.Status == UsageStatus.Failed &&
                        (r.DownStatusCode == 400 || r.DownStatusCode == 413 || r.DownStatusCode == 422)
                        ? r.Attempts.OrderByDescending(a => a.AttemptNumber)
                            .Select(a => a.UpStatusCode == r.DownStatusCode ? a.Detail.UpResponseBody : null)
                            .FirstOrDefault()
                        : null,
                    LatestAttempt = r.Attempts
                        .OrderByDescending(a => a.AttemptNumber)
                        .FirstOrDefault()
                }),
            cancellationToken);

        var items = pagedRecords.Select(x =>
        {
            var dto = objectMapper.Map<UsageRecord, UsageRecordOutputDto>(x.Record);
            dto.ProviderGroupName = x.LatestAttempt?.ProviderGroupName;
            dto.AccountTokenName = x.LatestAttempt?.AccountTokenName;
            dto.UpModelId = x.LatestAttempt?.UpModelId;
            dto.UpStatusCode = x.LatestAttempt?.UpStatusCode;
            dto.Provider = x.LatestAttempt?.Provider;
            dto.TotalTokens = TotalTokens(x.Record, x.LatestAttempt);
            dto.AuthMethod = x.LatestAttempt?.AuthMethod;
            if (workspace)
                dto.StatusDescription = dto.Status == UsageStatus.Failed
                    ? errors.Create(dto.DownStatusCode, UsageRedaction.Body(x.Rejection)).Content : null;
            return dto;
        }).ToList();

        if (!workspace)
            await FillOwnerInfoAsync(items, cancellationToken);
        return new PagedResult<UsageRecordOutputDto>(totalCount, items);
    }

    private static long TotalTokens(UsageRecord record, UsageRecordAttempt? attempt) =>
        (long)(record.InputTokens ?? 0) + (record.OutputTokens ?? 0)
        + (attempt?.Provider == Provider.Claude ? record.CacheReadTokens ?? 0 : 0);

    private async Task FillOwnerInfoAsync(List<UsageRecordOutputDto> items, CancellationToken cancellationToken)
    {
        if (items.Count == 0)
        {
            return;
        }

        var userIds = items.Select(x => x.UserId).Distinct().ToList();
        var users = await userRepository.GetListAsync(x => userIds.Contains(x.Id), cancellationToken);
        var userLookup = users.ToDictionary(x => x.Id);

        foreach (var item in items)
        {
            if (!userLookup.TryGetValue(item.UserId, out var user))
            {
                continue;
            }

            item.Username = user.Username;
            item.Email = user.Email;
        }
    }
}
