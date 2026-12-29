using Leistd.Data.Querying;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.ExternalServices.ModelClient;
using Leistd.Ddd.Application.AppServices;
using Leistd.Ddd.Domain.Repositories;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.Logging;
using System.Text.Json;

namespace AiRelay.Application.ProviderAccounts.AppServices;

/// <summary>
/// 账号配额应用服务实现
/// </summary>
public class AccountQuotaAppService(
    IRepository<AccountToken, Guid> accountTokenRepository,
    IQueryableAsyncExecuter asyncExecuter,
    IDistributedCache cache,
    IChatModelHandlerFactory clientFactory,
    ILogger<AccountQuotaAppService> logger) : BaseAppService, IAccountQuotaAppService
{
    private const int CACHE_EXPIRATION_MINUTES = 10;

    public async Task RefreshAllQuotasAsync(CancellationToken cancellationToken = default)
    {
        // 仅刷新支持配额查询的平台
        var accountQuery = await accountTokenRepository.GetQueryableAsync();
        accountQuery = accountQuery.Where(a =>
            ((a.Provider == Provider.Antigravity && a.AuthMethod == AuthMethod.OAuth) ||
             (a.Provider == Provider.Gemini && a.AuthMethod == AuthMethod.OAuth)) &&
            a.IsActive);
        var accountTokens = await asyncExecuter.ToListAsync(accountQuery, cancellationToken);

        logger.LogInformation("Refreshing quotas for {Count} accounts", accountTokens.Count());

        int successCount = 0, failureCount = 0;

        foreach (var accountToken in accountTokens)
        {
            try
            {
                var client = clientFactory.CreateHandler(accountToken.Provider, accountToken.AuthMethod, accountToken.AccessToken!, accountToken.BaseUrl, accountToken.ExtraProperties);
                var quotaInfos = await client.FetchQuotaAsync(cancellationToken);

                if (quotaInfos == null)
                {
                    continue;
                }
                foreach (var quotaInfo in quotaInfos)
                {
                    var cacheKey = $"account:quota:{accountToken.Id}:{quotaInfo.ModelId}";
                    await cache.SetStringAsync(
                        cacheKey,
                        JsonSerializer.Serialize(quotaInfos),
                        new DistributedCacheEntryOptions
                        {
                            AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(CACHE_EXPIRATION_MINUTES)
                        },
                        cancellationToken);
                    logger.LogDebug(
                        "Quota for {AccountName} ({Provider} {AuthMethod}): Model={Model}, Remaining={Remaining}, Tier={Tier}",
                        accountToken.Name,
                        accountToken.Provider,
                        accountToken.AuthMethod,
                        quotaInfo.ModelId,
                        quotaInfo.RemainingQuota,
                        quotaInfo.SubscriptionTier);
                }

                successCount++;
            }
            catch (Exception ex)
            {
                failureCount++;
                logger.LogError(ex, "Failed to refresh quota for {AccountName} ({Provider}-{AuthMethod})", accountToken.Name, accountToken.Provider, accountToken.AuthMethod);
            }
        }

        logger.LogInformation(
            "Quota refresh completed. Succeeded={Success}, failed={Failure}, total={Total}",
            successCount,
            failureCount,
            accountTokens.Count());
    }
}
