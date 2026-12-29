using AiRelay.Application.ProviderAccounts.AppServices;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace AiRelay.IntegrationTests.ProxyContracts;

[Collection("Proxy HTTP")]
public sealed class ProxyContractTests(RelayFixture fixture, ITestOutputHelper output) : IClassFixture<RelayFixture>
{
    public static IEnumerable<object[]> Cases() =>
        new[] { "routes", "authentication", "responses", "requests", "failures", "disconnects", "billing", "adapters", "request-errors" }
            .SelectMany(suite => Contract.Read(suite).Select(c => new object[] { suite, c.Id }));

    [Theory]
    [MemberData(nameof(Cases))]
    public Task ReplayAsync(string suite, string id)
    {
        var contract = Contract.Read(suite).Single(c => c.Id == id);
        return new ContractReplay(fixture, output).ReplayAsync(contract);
    }

    [Fact]
    public async Task Billing_still_succeeds_immediately_after_rejected_and_aborted_connections()
    {
        var replay = new ContractReplay(fixture, output);
        var billing = Contract.Read("billing").Single(c => c.Id == "bill-internal-json");
        await replay.ReplayAsync(Contract.Read("failures").Single(c => c.Id == "switch-connection-refused"));
        await replay.ReplayAsync(billing);
        foreach (var fault in Contract.Read("disconnects"))
        {
            await replay.ReplayAsync(fault);
            await replay.ReplayAsync(billing);
        }
    }

    [Fact]
    public Task StreamingBaselineAsync() => ProxyBaseline.RunAsync(fixture);

    [Theory]
    [MemberData(nameof(LocalConcurrency))]
    public Task LocalConcurrencyAsync(string id) =>
        new ContractReplay(fixture, output).ReplayConcurrencyAsync(Contract.Read("concurrency").Single(c => c.Id == id));

    public static IEnumerable<object[]> LocalConcurrency() => Contract.Read("concurrency")
        .Where(c => c.Concurrency is { Redis: false }).Select(c => new object[] { c.Id });
}

[Collection("Proxy HTTP")]
public sealed class ProxyConnectionReuseTests(RelayFixture fixture, ITestOutputHelper output) : IClassFixture<RelayFixture>
{
    [Fact]
    public async Task The_same_client_and_upstream_pool_survive_twenty_pairs_of_stream_interruptions()
    {
        var replay = new ContractReplay(fixture, output);
        var billing = Contract.Read("billing").Single(c => c.Id == "bill-internal-json");
        var faults = Contract.Read("disconnects").ToList();
        Assert.Contains(faults, c => c.Id == "upstream-abort");
        Assert.Contains(faults, c => c.Id == "client-close");
        for (var round = 1; round <= 20; round++)
        {
            foreach (var fault in faults)
            {
                output.WriteLine($"Round {round}: {fault.Id} then {billing.Id}");
                await replay.ReplayAfterInterruptionAsync(fault, billing);
            }
        }
    }
}

[Collection("Proxy HTTP")]
public sealed class QuotaTrafficTests(RelayFixture fixture, ITestOutputHelper output) : IClassFixture<RelayFixture>
{
    [Fact]
    public async Task A_quota_refresh_reaches_the_same_origin_without_repeating_the_billed_request()
    {
        var billing = Contract.Read("billing").Single(c => c.Id == "bill-internal-json");
        var scenario = await fixture.SeedAsync(billing);
        await new ContractReplay(fixture, output).SendAsync(billing, scenario);
        Assert.Single(scenario.Plan.Received);

        // 在只有一份计费应答的脚本上重现额外请求。第二次访问应来自独立的配额查询。
        await using var scope = fixture.CreateScope();
        var quotas = scope.ServiceProvider.GetRequiredService<IAccountQuotaAppService>();
        await quotas.RefreshAllQuotasAsync();
        Assert.Collection(scenario.Plan.Received,
            first => Assert.Equal(billing.Upstream.Single().Target, first.Target),
            second => Assert.Equal("/v1internal:retrieveUserQuota", second.Target));
        Assert.Equal(new[] { "HTTP 200", "HTTP 400" }, scenario.Plan.Transport.ToArray());
    }
}

[Collection("Proxy HTTP")]
public sealed class RedisConcurrencyTests(RedisRelayFixture fixture, ITestOutputHelper output) : IClassFixture<RedisRelayFixture>
{
    [RedisContractTheory]
    [MemberData(nameof(RedisConcurrency))]
    public Task RedisConcurrencyAsync(string id) =>
        new ContractReplay(fixture, output).ReplayConcurrencyAsync(Contract.Read("concurrency").Single(c => c.Id == id));

    public static IEnumerable<object[]> RedisConcurrency() => Contract.Read("concurrency")
        .Where(c => c.Concurrency is { Redis: true }).Select(c => new object[] { c.Id });
}

internal sealed class RedisContractTheoryAttribute : TheoryAttribute
{
    public RedisContractTheoryAttribute()
    {
        if (Environment.GetEnvironmentVariable(RedisRelayFixture.RedisPort) == null &&
            Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true")
            Skip = $"Set {RedisRelayFixture.RedisPort} to run the Redis contracts.";
    }
}
