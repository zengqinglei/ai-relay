using AiRelay.Application.ProviderAccounts.AppServices;
using Leistd.BackgroundJobs.Recurring;

namespace AiRelay.Application.ProviderAccounts.BackgroundJobs;

/// <summary>由集群周期任务刷新账号配额，避免多副本重复访问上游。</summary>
internal sealed class AccountQuotaRefreshJob(IAccountQuotaAppService quotas) : IRecurringJob
{
    public Task ExecuteAsync(RecurringJobContext context, CancellationToken cancellationToken)
        => quotas.RefreshAllQuotasAsync(cancellationToken);
}
