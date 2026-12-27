using AiRelay.Application.UsageRecords.AppServices;
using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.ProviderGroups.Repositories;
using AiRelay.Domain.Shared.Utilities;
using AiRelay.Domain.UsageRecords.DomainServices;
using AiRelay.Domain.UsageRecords.Entities;
using AiRelay.Domain.UsageRecords.Providers;
using AiRelay.Domain.UsageRecords.ValueObjects;
using AiRelay.Infrastructure.Persistence;
using AiRelay.Tests.ApiKeys;
using Leistd.Ddd.Domain.Entities;
using Leistd.Ddd.Domain.Repositories;
using Leistd.Ddd.Infrastructure.Persistence.Repositories;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace AiRelay.Tests.UsageRecords;

public class UsageConcurrencyTests : IAsyncLifetime
{
    private ServiceProvider _provider = null!;
    private AsyncServiceScope _first;
    private AsyncServiceScope _second;
    private AiRelayDbContext First => _first.ServiceProvider.GetRequiredService<AiRelayDbContext>();
    private AiRelayDbContext Second => _second.ServiceProvider.GetRequiredService<AiRelayDbContext>();
    private UsageLifecycleAppService Usage => _first.ServiceProvider.GetRequiredService<UsageLifecycleAppService>();
    private readonly AccountToken _account = new(Provider.Claude, AuthMethod.ApiKey, "account", 1,
        extraProperties: new() { ["a"] = "a" }, modelWhites: ["a"], modelMapping: new() { ["a"] = "a" });
    private readonly ApiKey _key = new(Guid.NewGuid(), "usage", null, Guid.NewGuid().ToString(), Guid.NewGuid().ToString());

    public async Task InitializeAsync()
    {
        _provider = ApiKeyPostgres.CreateProvider($"airelay_usage_{Guid.NewGuid():N}", configure: services =>
        {
            Register<UsageRecord>(services);
            Register<UsageRecordDetail>(services);
            Register<UsageRecordAttempt>(services);
            Register<UsageRecordAttemptDetail>(services);
            Register<AccountToken>(services);
            Register<ApiKey>(services);
            services.AddSingleton<IPricingProvider, Pricing>();
            services.AddScoped<UsageRecordDomainService>();
            services.AddScoped<UsageLifecycleAppService>();
        });
        _first = _provider.CreateAsyncScope();
        _second = _provider.CreateAsyncScope();
        await First.Database.EnsureCreatedAsync();
        First.AddRange(_key, _account);
        await First.SaveChangesAsync();
        First.ChangeTracker.Clear();
    }

    public async Task DisposeAsync()
    {
        await First.Database.EnsureDeletedAsync();
        await _first.DisposeAsync();
        await _second.DisposeAsync();
        await _provider.DisposeAsync();
    }

    [PostgresFact]
    public async Task FinishUsageAsync_DoesNotReenableKey()
    {
        var usageId = await StartAsync(Usage);
        await First.ApiKeys.SingleAsync();
        (await Second.ApiKeys.SingleAsync()).Disable();
        await Second.SaveChangesAsync();
        await FinishAsync(Usage, usageId);
        var saved = await First.ApiKeys.AsNoTracking().SingleAsync();
        Assert.False(saved.IsActive);
        Assert.Equal(1, saved.UsageTotal);
        Assert.Equal(3m, saved.CostTotal);
    }

    [PostgresFact]
    public async Task CompleteAttemptAsync_DoesNotReenableAccount()
    {
        var usageId = await StartAsync(Usage);
        await First.AccountTokens.SingleAsync();
        (await Second.AccountTokens.SingleAsync()).Disable();
        await Second.SaveChangesAsync();
        await CompleteAsync(Usage, usageId);
        var saved = await First.AccountTokens.AsNoTracking().SingleAsync();
        Assert.False(saved.IsActive);
        Assert.Equal(1, saved.UsageTotal);
    }

    [PostgresFact]
    public async Task UpdateAsync_AccountEditPreservesConcurrentStats()
    {
        var account = await Second.AccountTokens.SingleAsync();
        var usageId = await StartAsync(Usage);
        await CompleteAsync(Usage, usageId);
        await FinishAsync(Usage, usageId);
        account.Update("edited", null, null, null);
        await _second.ServiceProvider.GetRequiredService<IRepository<AccountToken, Guid>>().UpdateAsync(account);
        var saved = await Second.AccountTokens.AsNoTracking().SingleAsync();
        Assert.Equal("edited", saved.Name);
        Assert.Equal(1, saved.UsageTotal);
        Assert.Equal(3, saved.TokensTotal);
        Assert.Equal(3m, saved.CostTotal);
    }

    [PostgresFact]
    public async Task ConcurrentCompletions_AddBothContributions()
    {
        var other = _second.ServiceProvider.GetRequiredService<UsageLifecycleAppService>();
        var a = await StartAsync(Usage);
        var b = await StartAsync(other);
        await First.AccountTokens.SingleAsync();
        await First.ApiKeys.SingleAsync();
        await Second.AccountTokens.SingleAsync();
        await Second.ApiKeys.SingleAsync();
        await Task.WhenAll(CompleteAsync(Usage, a), CompleteAsync(other, b));
        await Task.WhenAll(FinishAsync(Usage, a), FinishAsync(other, b));

        var account = await First.AccountTokens.AsNoTracking().SingleAsync();
        var key = await First.ApiKeys.AsNoTracking().SingleAsync();
        Assert.Equal((2L, 2L, 6L, 6m), (account.UsageTotal, account.SuccessTotal, account.TokensTotal, account.CostTotal));
        Assert.Equal((2L, 2L, 6L, 6m), (key.UsageTotal, key.SuccessTotal, key.TokensTotal, key.CostTotal));
    }

    [PostgresFact]
    public async Task NewDay_CallFirst_ResetsStoredCostAndTokens()
    {
        var id = await StartWithYesterdayAsync();
        await CompleteAsync(Usage, id);
        await AssertTodayAsync(1, 0);
        await FinishAsync(Usage, id);
        await AssertTodayAsync(1, 3);
    }

    [PostgresFact]
    public async Task NewDay_CostFirst_ResetsStoredUsageAndSuccess()
    {
        var id = await StartWithYesterdayAsync();
        await FinishAsync(Usage, id);
        await AssertTodayAsync(0, 3);
        await CompleteAsync(Usage, id);
        await AssertTodayAsync(1, 3);
    }

    [PostgresFact]
    public async Task UpdateAsync_PersistsInPlaceCollectionChanges()
    {
        var account = await First.AccountTokens.SingleAsync();
        account.MarkAsModelRateLimited("a", null, TimeSpan.FromMinutes(5), null);
        await First.SaveChangesAsync();
        account.ExtraProperties["a"] = "updated";
        account.ModelWhites!.Add("b");
        account.ModelMapping!["a"] = "b";
        account.LimitedModels!.Add(new LimitedModelState { ModelKey = "b", LockedUntil = DateTime.UtcNow.AddMinutes(5) });
        await _first.ServiceProvider.GetRequiredService<IRepository<AccountToken, Guid>>().UpdateAsync(account);
        var saved = await Second.AccountTokens.SingleAsync();
        Assert.Equal("updated", saved.ExtraProperties["a"]);
        Assert.Contains("b", saved.ModelWhites!);
        Assert.Equal("b", saved.ModelMapping!["a"]);
        Assert.Contains(saved.LimitedModels!, model => model.ModelKey == "b");
    }

    [PostgresFact]
    public async Task UpdateAsync_TrackedGroupInsertsNewAssignedUsers()
    {
        var groups = _first.ServiceProvider.GetRequiredService<IProviderGroupRepository>();
        var group = await groups.InsertAsync(new ProviderGroup("group", null));
        First.ChangeTracker.Clear();
        var loaded = await groups.GetWithDetailsAsync(group.Id);
        Assert.NotNull(loaded);
        var userId = Guid.NewGuid();
        loaded.Update("group", null, [userId], 1m);
        await groups.UpdateAsync(loaded);
        Assert.Equal(userId, await Second.ProviderGroupAssignedUsers.Select(u => u.UserId).SingleAsync());
    }

    private async Task<Guid> StartWithYesterdayAsync()
    {
        var yesterday = LocalDayAnchor.GetTodayUtcAnchor().AddDays(-1);
        await First.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE "AccountTokens" SET "StatsDate" = {yesterday}, "UsageToday" = 8,
                "SuccessToday" = 7, "TokensToday" = 50, "CostToday" = 20
            """);
        return await StartAsync(Usage);
    }

    private async Task AssertTodayAsync(long calls, long tokens)
    {
        // 只投影存储列，不经过实体的跨日 getter。
        var row = await Second.AccountTokens.Select(a => new
            { a.UsageToday, a.SuccessToday, a.TokensToday, a.CostToday, a.StatsDate }).SingleAsync();
        Assert.Equal((calls, calls, tokens, (decimal)tokens), (row.UsageToday, row.SuccessToday, row.TokensToday, row.CostToday));
        Assert.Equal(LocalDayAnchor.GetTodayUtcAnchor(), row.StatsDate);
    }

    private async Task<Guid> StartAsync(UsageLifecycleAppService service)
    {
        var id = Guid.NewGuid();
        await service.StartUsageAsync(new(id, _key.UserId, UsageSource.ApiProxy, id.ToString(), null, _key.Id,
            _key.Name, false, "POST", "/v1/test", null, null, null, null, null));
        await service.StartAttemptAsync(new(id, 1, _account.Id, _account.Name, Provider.Claude, AuthMethod.ApiKey,
            null, null, 1m, "model", null, null, null, null));
        return id;
    }

    private static Task CompleteAsync(UsageLifecycleAppService service, Guid id) =>
        service.CompleteAttemptAsync(new(id, 1, 200, 1, UsageStatus.Success, null, null));

    private static Task FinishAsync(UsageLifecycleAppService service, Guid id) =>
        service.FinishUsageAsync(new(id, 1, UsageStatus.Success, null, null, 2, 1, null, null, 1, 200));

    private static void Register<T>(IServiceCollection services) where T : class, IEntity<Guid> =>
        services.AddScoped<IRepository<T, Guid>, EfCoreRepository<AiRelayDbContext, T, Guid>>();

    private sealed class Pricing : IPricingProvider
    {
        public Task<ModelPricingInfo?> GetPricingAsync(string modelName, CancellationToken cancellationToken = default) =>
            Task.FromResult<ModelPricingInfo?>(new(1m, 1m, 0, 0));

        public Task UpdatePricingCacheAsync(CancellationToken cancellationToken) => Task.CompletedTask;
    }
}
