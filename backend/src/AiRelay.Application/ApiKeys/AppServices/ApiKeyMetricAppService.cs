using AiRelay.Application.Shared;
using AiRelay.Application.ApiKeys.Dtos;
using AiRelay.Domain.UsageRecords.DomainServices;
using Leistd.Ddd.Application.AppServices;

namespace AiRelay.Application.ApiKeys.AppServices;

/// <summary>
/// ApiKey 指标应用服务
/// </summary>
public class ApiKeyMetricAppService(
    ApiKeyUsageStatisticsDomainService statisticsDomainService,
    RelayDataScope scope) : BaseAppService, IApiKeyMetricAppService
{
    public async Task<SubscriptionMetricsOutputDto> GetMetricsAsync(CancellationToken cancellationToken = default)
    {
        var scopedUserId = scope.OwnerId();
        var stats = await statisticsDomainService.GetMetricsAsync(scopedUserId, cancellationToken);

        var result = new SubscriptionMetricsOutputDto
        {
            TotalSubscriptions = stats.TotalSubscriptions,
            ActiveSubscriptions = stats.ActiveSubscriptions,
            ExpiringSoon = stats.ExpiringSoon,
            TotalUsageToday = stats.TotalUsageToday,
            UsageGrowthRate = stats.UsageGrowthRate,
            TopUsageKeys = stats.TopUsageKeys.Select(x => new SubscriptionUsageDto
            {
                Name = x.Name,
                Usage = x.Usage,
                Unit = AiRelay.Domain.Shared.RelayText.Get("RequestUnit")
            }).ToList()
        };

        return result;
    }
}
