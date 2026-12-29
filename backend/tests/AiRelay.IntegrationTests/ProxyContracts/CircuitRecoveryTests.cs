using System.Text.Json;
using AiRelay.Domain.ProviderAccounts.DomainServices;
using AiRelay.Domain.ProviderAccounts.Events;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace AiRelay.IntegrationTests.ProxyContracts;

[Collection("Proxy HTTP")]
public sealed class CircuitRecoveryTests(RelayFixture fixture, ITestOutputHelper output) : IClassFixture<RelayFixture>
{
    [Theory]
    [InlineData(RateLimitScope.Account, 0, 5)]
    [InlineData(RateLimitScope.Account, 3, 5)]
    [InlineData(RateLimitScope.Account, 216001, 216000)]
    [InlineData(RateLimitScope.Model, 0, 5)]
    [InlineData(RateLimitScope.Model, 3, 5)]
    [InlineData(RateLimitScope.Model, 216001, 216000)]
    public async Task A_normal_account_can_immediately_serve_the_previously_limited_model(
        RateLimitScope kind, int retryAfter, int expectedSeconds)
    {
        var contract = Contract.Read("billing").Single(c => c.Id == "bill-chat-json");
        var scenario = await fixture.SeedAsync(contract);
        var id = scenario.AccountId();
        var model = contract.AccountModel;
        var perModel = kind == RateLimitScope.Model;
        var key = perModel ? $"RateLimit:{id}:{model}" : $"RateLimit:{id}";
        var duration = TimeSpan.FromSeconds(expectedSeconds);
        await using var scope = fixture.CreateScope();
        var cache = scope.ServiceProvider.GetRequiredService<IDistributedCache>();
        var handler = scope.ServiceProvider.GetRequiredService<AccountResultHandlerDomainService>();
        await using var db = fixture.OpenDatabase();
        var account = await db.AccountTokens.SingleAsync(a => a.Id == id);
        account.UpdateRateLimitScope(kind);
        await handler.HandleFailureAsync(account, 503, null, true, TimeSpan.FromSeconds(retryAfter), model, model, default);
        var info = JsonSerializer.Deserialize<RateLimitLockInfo>((await cache.GetStringAsync(key))!)!;
        Assert.Equal(duration, info.UnlockAt - info.LockedAt);
        if (!perModel)
        {
            var evt = Assert.Single(account.GetLocalEvents().OfType<AccountCircuitBrokenEvent>());
            Assert.Equal(duration, evt.LockDuration);
            Assert.Equal(account.StatusDescription, evt.Description);
            Assert.Equal(expectedSeconds, account.RateLimitDurationSeconds);
        }

        await db.SaveChangesAsync();
        await db.Entry(account).ReloadAsync();
        Assert.Equal(perModel ? AccountStatus.PartiallyRateLimited : AccountStatus.RateLimited, account.GetEffectiveStatus());
        var limited = perModel ? Assert.Single(account.GetActiveLimitedModels()) : null;
        var until = (limited?.LockedUntil ?? account.LockedUntil)!.Value;
        var description = limited?.StatusDescription ?? account.StatusDescription;
        Assert.Contains($"for {expectedSeconds}s,", description);
        Assert.InRange((until - info.UnlockAt).Duration(), TimeSpan.Zero, TimeSpan.FromSeconds(1));

        if (expectedSeconds > 5)
        {
            // 校验真实上下限与持久化时间后，等量平移两份记录，保留最后一秒，避免等待 60 小时。
            var shift = info.UnlockAt - DateTime.UtcNow.AddSeconds(1);
            var shifted = info with { LockedAt = info.LockedAt - shift, UnlockAt = info.UnlockAt - shift };
            if (perModel)
                account.MarkAsModelRateLimited(model, model, shifted.LockedAt, duration, description);
            else
                account.MarkAsRateLimited(shifted.LockedAt, duration, description!);
            await db.SaveChangesAsync();
            await cache.SetStringAsync(key, JsonSerializer.Serialize(shifted));
        }

        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        while (account.GetEffectiveStatus() != AccountStatus.Normal)
            await Task.Delay(10, timeout.Token);
        await new ContractReplay(fixture, output).SendAsync(contract, scenario);
        Assert.Single(scenario.Plan.Received);
    }
}
