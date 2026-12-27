using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.UsageRecords.Repositories;
using Leistd.Lock.Core;
using Microsoft.Extensions.DependencyInjection;

namespace AiRelay.Infrastructure.Persistence.Repositories;

// EF Core 内存提供程序不支持 ExecuteUpdate。持锁后使用新作用域读取最新统计。
internal sealed class InMemoryUsageStatsRepository(IServiceScopeFactory scopes, ILock statsLock) : IUsageStatsRepository
{
    public async Task AccumulateApiKeyAsync(
        Guid id, long tokens, decimal cost, bool isSuccess, DateTime anchor, CancellationToken cancellationToken = default)
    {
        await using var handle = await statsLock.LockAsync($"stats:apikey:{id}", cancellationToken);
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
        var key = await db.ApiKeys.FindAsync([id], cancellationToken);
        if (key == null || key.IsDeleted) return;
        key.AccumulateStats(tokens, cost, isSuccess, anchor);
        await db.SaveChangesAsync(cancellationToken);
    }

    public Task AccumulateAccountCallAsync(Guid id, bool isSuccess, DateTime anchor, CancellationToken cancellationToken = default) =>
        UpdateAccountAsync(id, account => account.AccumulateCallStats(isSuccess, anchor), cancellationToken);

    public Task AccumulateAccountCostAsync(Guid id, long tokens, decimal cost, DateTime anchor, CancellationToken cancellationToken = default) =>
        UpdateAccountAsync(id, account => account.AccumulateCostStats(tokens, cost, anchor), cancellationToken);

    private async Task UpdateAccountAsync(Guid id, Action<AccountToken> update, CancellationToken cancellationToken)
    {
        await using var handle = await statsLock.LockAsync($"stats:account:{id}", cancellationToken);
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
        var account = await db.AccountTokens.FindAsync([id], cancellationToken);
        if (account == null || account.IsDeleted) return;
        update(account);
        await db.SaveChangesAsync(cancellationToken);
    }
}
