using AiRelay.Tests.ApiKeys;
using Xunit;

namespace AiRelay.Tests.ProxyContracts;

[Collection("Proxy HTTP")]
public sealed class ProxyContractTests(RelayFixture fixture) : IClassFixture<RelayFixture>
{
    public static IEnumerable<object[]> Cases() =>
        new[] { "routes", "authentication", "responses", "requests", "failures", "disconnects", "billing", "adapters" }
            .SelectMany(suite => Contract.Read(suite).Select(c => new object[] { suite, c.Id }));

    [ContractTheory]
    [MemberData(nameof(Cases))]
    public Task ReplayAsync(string suite, string id)
    {
        var contract = Contract.Read(suite).Single(c => c.Id == id);
        return new ContractReplay(fixture).ReplayAsync(contract);
    }

    [PostgresFact]
    public Task StreamingBaselineAsync() => ProxyBaseline.RunAsync(fixture);

    [ContractTheory]
    [MemberData(nameof(LocalConcurrency))]
    public Task LocalConcurrencyAsync(string id) =>
        new ContractReplay(fixture).ReplayConcurrencyAsync(Contract.Read("concurrency").Single(c => c.Id == id));

    public static IEnumerable<object[]> LocalConcurrency() => Contract.Read("concurrency")
        .Where(c => c.Concurrency is { Redis: false }).Select(c => new object[] { c.Id });
}

[Collection("Proxy HTTP")]
public sealed class RedisConcurrencyTests(RedisRelayFixture fixture) : IClassFixture<RedisRelayFixture>
{
    [RedisContractTheory]
    [MemberData(nameof(RedisConcurrency))]
    public Task RedisConcurrencyAsync(string id) =>
        new ContractReplay(fixture).ReplayConcurrencyAsync(Contract.Read("concurrency").Single(c => c.Id == id));

    public static IEnumerable<object[]> RedisConcurrency() => Contract.Read("concurrency")
        .Where(c => c.Concurrency is { Redis: true }).Select(c => new object[] { c.Id });
}

internal class ContractTheoryAttribute : TheoryAttribute
{
    public ContractTheoryAttribute()
    {
        if (Environment.GetEnvironmentVariable(ApiKeyPostgres.PortVariable) == null &&
            Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true")
            Skip = $"Set {ApiKeyPostgres.PortVariable} to run the HTTP contracts against PostgreSQL.";
    }
}

internal sealed class RedisContractTheoryAttribute : ContractTheoryAttribute
{
    public RedisContractTheoryAttribute()
    {
        if (Environment.GetEnvironmentVariable(RedisRelayFixture.RedisPort) == null &&
            Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true")
            Skip = $"Set {RedisRelayFixture.RedisPort} to run the Redis contracts.";
    }
}
