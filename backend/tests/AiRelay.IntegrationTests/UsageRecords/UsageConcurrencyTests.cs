using Leistd.Data.Querying;
using System.Runtime.CompilerServices;
using System.Security.Claims;
using System.Security.Cryptography;
using AiRelay.Application.ChatSessions.AppServices;
using AiRelay.Application.ChatSessions.Dtos;
using AiRelay.Application.UsageRecords.AppServices;
using AiRelay.Domain.ApiKeys.DomainServices;
using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ApiKeys.Repositories;
using AiRelay.Domain.ChatSessions.Entities;
using AiRelay.Domain.ChatSessions.Repositories;
using Microsoft.Extensions.Options;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.ProviderGroups.Repositories;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Domain.Shared.Utilities;
using AiRelay.Domain.UsageRecords.DomainServices;
using AiRelay.Domain.UsageRecords.Entities;
using AiRelay.Domain.UsageRecords.Providers;
using AiRelay.Domain.UsageRecords.Repositories;
using AiRelay.Domain.UsageRecords.ValueObjects;
using AiRelay.Infrastructure.Persistence;
using AiRelay.IntegrationTests.ApiKeys;
using Leistd.Ddd.Domain.Entities;
using Leistd.Ddd.Domain.Repositories;
using Leistd.Ddd.Infrastructure.Persistence.Repositories;
using Leistd.Security.Claims;
using Leistd.Security.Users;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace AiRelay.IntegrationTests.UsageRecords;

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
        _provider = ApiKeyPostgres.CreateProvider($"airelay_usage_{Guid.NewGuid():N}",
            key: Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)), configure: services =>
        {
            Register<UsageRecord>(services);
            Register<UsageRecordDetail>(services);
            Register<UsageRecordAttempt>(services);
            Register<UsageRecordAttemptDetail>(services);
            Register<AccountToken>(services);
            Register<ApiKey>(services);
            Register<ApiKeyProviderGroupBinding>(services);
            Register<ChatSession>(services);
            Register<ChatMessage>(services);
            services.AddScoped<ApiKeyDomainService>();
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
    public async Task LateEvents_OnlyAddToTotalsAndNeverMoveTheDateBackwards()
    {
        var stats = _first.ServiceProvider.GetRequiredService<IUsageStatsRepository>();
        var today = LocalDayAnchor.GetTodayUtcAnchor();
        var yesterday = today.AddDays(-1);
        await stats.AccumulateAccountCallAsync(_account.Id, true, today);
        await stats.AccumulateAccountCostAsync(_account.Id, 3, 3m, today);
        await stats.AccumulateApiKeyAsync(_key.Id, 3, 3m, true, today);
        await stats.AccumulateAccountCallAsync(_account.Id, false, yesterday);
        await stats.AccumulateAccountCostAsync(_account.Id, 5, 2m, yesterday);
        await stats.AccumulateApiKeyAsync(_key.Id, 5, 2m, false, yesterday);

        await AssertTodayAsync(1, 3);
        var account = await Second.AccountTokens.AsNoTracking().SingleAsync();
        Assert.Equal((2L, 1L, 8L, 5m), (account.UsageTotal, account.SuccessTotal, account.TokensTotal, account.CostTotal));
        var key = await Second.ApiKeys.Select(k => new
        {
            k.StatsDate, k.UsageToday, k.SuccessToday, k.TokensToday, k.CostToday,
            k.UsageTotal, k.SuccessTotal, k.TokensTotal, k.CostTotal
        }).SingleAsync();
        Assert.Equal(today, key.StatsDate);
        Assert.Equal((1L, 1L, 3L, 3m), (key.UsageToday, key.SuccessToday, key.TokensToday, key.CostToday));
        Assert.Equal((2L, 1L, 8L, 5m), (key.UsageTotal, key.SuccessTotal, key.TokensTotal, key.CostTotal));
    }

    [PostgresFact]
    public async Task UpdateAsync_DetachedAccountStillPersists()
    {
        var detached = await First.AccountTokens.AsNoTracking().SingleAsync();
        detached.Disable();
        await _first.ServiceProvider.GetRequiredService<IRepository<AccountToken, Guid>>().UpdateAsync(detached);
        Assert.False(await Second.AccountTokens.Select(a => a.IsActive).SingleAsync());
    }

    [PostgresFact]
    public async Task UpdateAsync_PersistsInPlaceCollectionChanges()
    {
        var account = await First.AccountTokens.SingleAsync();
        account.MarkAsModelRateLimited("a", null, DateTime.UtcNow, TimeSpan.FromMinutes(5), null);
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
    public async Task UpdateAsync_ReplacingAndClearingGroupAssignments()
    {
        var groups = _first.ServiceProvider.GetRequiredService<IProviderGroupRepository>();
        var kept = Guid.NewGuid();
        var removed = Guid.NewGuid();
        var added = Guid.NewGuid();
        var group = await groups.InsertAsync(new ProviderGroup("group", null, [kept, removed]));
        var original = group.AssignedUsers.Single(u => u.UserId == kept).Id;

        async Task ChangeAsync(string name, List<Guid> users)
        {
            First.ChangeTracker.Clear();
            var loaded = await groups.GetWithDetailsAsync(group.Id);
            Assert.NotNull(loaded);
            loaded.Update(name, null, users, 1m);
            await groups.UpdateAsync(loaded);
            Assert.Equal(name, await Second.ProviderGroups.Select(g => g.Name).SingleAsync());
            Assert.Equal(users.Order(), (await Second.ProviderGroupAssignedUsers.Select(u => u.UserId).ToListAsync()).Order());
        }

        await ChangeAsync("group", [kept, added]);
        await ChangeAsync("renamed", [kept, added]);
        Assert.Equal(original, await Second.ProviderGroupAssignedUsers.Where(x => x.UserId == kept).Select(x => x.Id).SingleAsync());
        await ChangeAsync("empty", []);
        await ChangeAsync("restored", [removed]);
    }

    [PostgresFact]
    public async Task ApiKeyDomainService_CreatesAndRebuildsBindings()
    {
        var original = new ProviderGroup("original", null);
        var added = new ProviderGroup("added", null);
        First.AddRange(original, added);
        await First.SaveChangesAsync();
        var service = _first.ServiceProvider.GetRequiredService<ApiKeyDomainService>();
        var key = await service.CreateWithKeyAsync(Guid.NewGuid(), "bindings", null, null, null, [(1, original.Id)]);
        First.ChangeTracker.Clear();
        var loaded = await _first.ServiceProvider.GetRequiredService<IApiKeyRepository>().GetWithDetailsAsync(key.Id);
        Assert.NotNull(loaded);
        Assert.Equal(original.Id, Assert.Single(loaded.Bindings).ProviderGroupId);
        await service.UpdateAsync(loaded, "updated", null, null, [(1, added.Id), (2, original.Id)]);
        var bindings = await Second.ApiKeyProviderGroupBindings.Where(b => b.ApiKeyId == key.Id)
            .OrderBy(b => b.Priority).Select(b => b.ProviderGroupId).ToListAsync();
        Assert.Equal(new[] { added.Id, original.Id }, bindings);
    }

    [PostgresFact]
    public async Task ChatSessionAppService_SendMessageAsync_InsertsBothMessagesOnce()
    {
        var userId = Guid.NewGuid();
        var group = new ProviderGroup("chat", null);
        var session = new ChatSession(userId, "session", group.Id, "a");
        First.AddRange(group, new ProviderGroupAccountRelation(group.Id, _account.Id), session);
        await First.SaveChangesAsync();
        First.ChangeTracker.Clear();
        var services = _first.ServiceProvider;
        var models = services.GetRequiredService<IModelProvider>();
        var service = new ChatSessionAppService(
            services.GetRequiredService<IChatSessionRepository>(),
            services.GetRequiredService<IRepository<ChatMessage, Guid>>(),
            services.GetRequiredService<IProviderGroupRepository>(),
            services.GetRequiredService<IProviderGroupAccountRelationRepository>(),
            new ChatExecution(), new(null!, models), models, null!, new CurrentUser(new Principal(userId), Options.Create(new ClaimTypeOptions())),
            services.GetRequiredService<IQueryableAsyncExecuter>(), NullLogger<ChatSessionAppService>.Instance);
        await foreach (var item in service.SendMessageAsync(session.Id, new() { Content = "question" },
                           new WorkspaceChatRequestContextDto(new Dictionary<string, string>(), "/chat", null)))
            Assert.Equal("reply", item.Content);

        Assert.Equal(2, await Second.ChatSessions.Select(s => s.MessageCount).SingleAsync());
        var messages = await Second.ChatMessages.Select(m => m.Content).ToListAsync();
        Assert.Equal(new[] { "question", "reply" }, messages.Order());
    }

    private sealed class Principal(Guid id) : CurrentPrincipalAccessor
    {
        protected override ClaimsPrincipal GetClaimsPrincipal() =>
            new(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, id.ToString())], "test"));
    }

    private sealed class ChatExecution : IWorkspaceChatExecutionAppService
    {
        public async IAsyncEnumerable<StreamEvent> ExecuteAsync(ChatSession session,
            WorkspaceChatRequestContextDto requestContext, [EnumeratorCancellation] CancellationToken cancellationToken)
        {
            await Task.Yield();
            yield return new StreamEvent { Content = "reply" };
        }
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
            UPDATE airelay."AccountTokens" SET "StatsDate" = {yesterday}, "UsageToday" = 8,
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
