using Leistd.EventBus.Events;

namespace AiRelay.Domain.ProviderAccounts.Events;

public class AccountModelCacheRefreshRequestedEvent(Guid accountId) : LocalEvent
{
    public Guid AccountId { get; } = accountId;
}
