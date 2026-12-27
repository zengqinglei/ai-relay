using System.Security.Claims;
using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.Utilities;
using AiRelay.Domain.UsageRecords.Repositories;
using AiRelay.Infrastructure;
using AiRelay.Infrastructure.Persistence;
using Leistd.Security.Claims;
using Leistd.Security.Users;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace AiRelay.Tests.UsageRecords;

public class InMemoryUsageStatsTests
{
    [Fact]
    public async Task WithoutPostgres_AccumulatesFromFreshStateAcrossDays()
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<ICurrentUser>(new CurrentUser(new AnonymousPrincipal()));
        services.AddInfrastructureServices(new ConfigurationManager());
        await using var provider = services.BuildServiceProvider();
        await using var first = provider.CreateAsyncScope();
        await using var second = provider.CreateAsyncScope();
        var db = first.ServiceProvider.GetRequiredService<AiRelayDbContext>();
        var other = second.ServiceProvider.GetRequiredService<AiRelayDbContext>();
        var stats = first.ServiceProvider.GetRequiredService<IUsageStatsRepository>();
        var today = LocalDayAnchor.GetTodayUtcAnchor();
        var yesterday = today.AddDays(-1);
        var account = new AccountToken(Provider.Claude, AuthMethod.ApiKey, "account", 1);
        var key = new ApiKey(Guid.NewGuid(), "usage", null, Guid.NewGuid().ToString(), Guid.NewGuid().ToString());
        account.AccumulateCallStats(true, yesterday);
        account.AccumulateCostStats(7, 2m, yesterday);
        key.AccumulateStats(7, 2m, true, yesterday);
        db.AddRange(account, key);
        await db.SaveChangesAsync();

        (await other.AccountTokens.SingleAsync(a => a.Id == account.Id)).Disable();
        (await other.ApiKeys.SingleAsync(k => k.Id == key.Id)).Disable();
        await other.SaveChangesAsync();
        await stats.AccumulateAccountCostAsync(account.Id, 3, 5m, today);
        var saved = await db.AccountTokens.AsNoTracking().SingleAsync(a => a.Id == account.Id);
        Assert.False(saved.IsActive);
        Assert.Equal((0L, 0L, 3L, 5m), (saved.UsageToday, saved.SuccessToday, saved.TokensToday, saved.CostToday));

        await Task.WhenAll(stats.AccumulateAccountCallAsync(account.Id, true, today),
            stats.AccumulateAccountCallAsync(account.Id, false, today));
        await stats.AccumulateApiKeyAsync(key.Id, 3, 5m, true, today);
        saved = await db.AccountTokens.AsNoTracking().SingleAsync(a => a.Id == account.Id);
        Assert.Equal((2L, 1L, 3L, 5m), (saved.UsageToday, saved.SuccessToday, saved.TokensToday, saved.CostToday));
        Assert.Equal((3L, 2L, 10L, 7m), (saved.UsageTotal, saved.SuccessTotal, saved.TokensTotal, saved.CostTotal));
        var savedKey = await db.ApiKeys.AsNoTracking().SingleAsync(k => k.Id == key.Id);
        Assert.False(savedKey.IsActive);
        Assert.Equal((1L, 1L, 3L, 5m), (savedKey.UsageToday, savedKey.SuccessToday, savedKey.TokensToday, savedKey.CostToday));
    }

    private sealed class AnonymousPrincipal : CurrentPrincipalAccessor
    {
        protected override ClaimsPrincipal? GetClaimsPrincipal() => null;
    }
}
