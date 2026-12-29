using AiRelay.Domain.ProviderAccounts.DomainServices;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.Events;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using Leistd.BackgroundJobs.Queues;
using Leistd.Ddd.Domain.Repositories;
using Leistd.EventBus.EventHandlers;
using Microsoft.Extensions.DependencyInjection;

namespace AiRelay.Application.ProviderAccounts.EventHandlers;

/// <summary>提交后只传账号标识，后台队列以独立作用域重新读取已提交状态。</summary>
public sealed class AccountModelCacheRefreshRequestedEventHandler(IBackgroundTaskQueue queue)
    : IEventHandler<AccountModelCacheRefreshRequestedEvent>
{
    public Task HandleAsync(AccountModelCacheRefreshRequestedEvent @event, CancellationToken cancellationToken = default)
    {
        var id = @event.AccountId;
        return queue.QueueAsync(async (services, token) =>
        {
            var account = await services.GetRequiredService<IRepository<AccountToken, Guid>>().GetByIdAsync(id, token);
            if (account is not { IsActive: true } || account.Status == AccountStatus.Error ||
                account.ModelWhites is { Count: > 0 })
                return;

            var domain = services.GetRequiredService<AccountTokenDomainService>();
            await domain.RefreshTokenIfNeededAsync(account, token);
            await domain.FetchAndCacheUpstreamModelsAsync(account, token);
        }, cancellationToken).AsTask();
    }
}
