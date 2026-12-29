using AiRelay.Domain.UsageRecords.Repositories;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.EntityFrameworkCore;

namespace AiRelay.Infrastructure.Persistence.Repositories;

public sealed class UsageStatsRepository(IDbContextProvider<AiRelayDbContext> contexts) : IUsageStatsRepository
{
    public async Task AccumulateApiKeyAsync(
        Guid id, long tokens, decimal cost, bool isSuccess, DateTime anchor, CancellationToken cancellationToken = default)
    {
        var db = await contexts.GetDbContextAsync(cancellationToken);
        var success = isSuccess ? 1L : 0L;
        await db.ApiKeys.Where(k => k.Id == id && !k.IsDeleted).ExecuteUpdateAsync(setters => setters
            .SetProperty(k => k.UsageTotal, k => k.UsageTotal + 1)
            .SetProperty(k => k.SuccessTotal, k => k.SuccessTotal + success)
            .SetProperty(k => k.TokensTotal, k => k.TokensTotal + tokens)
            .SetProperty(k => k.CostTotal, k => k.CostTotal + cost)
            .SetProperty(k => k.UsageToday, k => k.StatsDate > anchor ? k.UsageToday : k.StatsDate == anchor ? k.UsageToday + 1 : 1)
            .SetProperty(k => k.SuccessToday, k => k.StatsDate > anchor ? k.SuccessToday : k.StatsDate == anchor ? k.SuccessToday + success : success)
            .SetProperty(k => k.TokensToday, k => k.StatsDate > anchor ? k.TokensToday : k.StatsDate == anchor ? k.TokensToday + tokens : tokens)
            .SetProperty(k => k.CostToday, k => k.StatsDate > anchor ? k.CostToday : k.StatsDate == anchor ? k.CostToday + cost : cost)
            .SetProperty(k => k.StatsDate, k => k.StatsDate > anchor ? k.StatsDate : anchor),
            cancellationToken);
    }

    public Task AccumulateAccountCallAsync(Guid id, bool isSuccess, DateTime anchor, CancellationToken cancellationToken = default) =>
        AccumulateAccountAsync(id, 1, isSuccess ? 1 : 0, 0, 0, anchor, cancellationToken);

    public Task AccumulateAccountCostAsync(Guid id, long tokens, decimal cost, DateTime anchor, CancellationToken cancellationToken = default) =>
        AccumulateAccountAsync(id, 0, 0, tokens, cost, anchor, cancellationToken);

    // 两类事件共享同一日期。新一天的第一笔将另一类计数归零，迟到事件只计入累计值。
    private async Task AccumulateAccountAsync(
        Guid id, long calls, long success, long tokens, decimal cost, DateTime anchor, CancellationToken cancellationToken)
    {
        var db = await contexts.GetDbContextAsync(cancellationToken);
        await db.AccountTokens.Where(a => a.Id == id && !a.IsDeleted).ExecuteUpdateAsync(setters => setters
            .SetProperty(a => a.UsageTotal, a => a.UsageTotal + calls)
            .SetProperty(a => a.SuccessTotal, a => a.SuccessTotal + success)
            .SetProperty(a => a.TokensTotal, a => a.TokensTotal + tokens)
            .SetProperty(a => a.CostTotal, a => a.CostTotal + cost)
            .SetProperty(a => a.UsageToday, a => a.StatsDate > anchor ? a.UsageToday : a.StatsDate == anchor ? a.UsageToday + calls : calls)
            .SetProperty(a => a.SuccessToday, a => a.StatsDate > anchor ? a.SuccessToday : a.StatsDate == anchor ? a.SuccessToday + success : success)
            .SetProperty(a => a.TokensToday, a => a.StatsDate > anchor ? a.TokensToday : a.StatsDate == anchor ? a.TokensToday + tokens : tokens)
            .SetProperty(a => a.CostToday, a => a.StatsDate > anchor ? a.CostToday : a.StatsDate == anchor ? a.CostToday + cost : cost)
            .SetProperty(a => a.StatsDate, a => a.StatsDate > anchor ? a.StatsDate : anchor),
            cancellationToken);
    }
}
