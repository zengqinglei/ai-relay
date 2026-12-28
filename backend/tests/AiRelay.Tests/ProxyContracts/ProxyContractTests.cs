using System.Text;
using System.Text.Json.Nodes;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.UsageRecords.Entities;
using AiRelay.Tests.ApiKeys;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace AiRelay.Tests.ProxyContracts;

public sealed class ProxyContractTests(RelayFixture fixture) : IClassFixture<RelayFixture>
{
    public static IEnumerable<object[]> Cases() =>
        new[] { "routes", "authentication", "responses", "requests", "failures", "disconnects", "billing" }.SelectMany(suite =>
            Contract.Read(suite).Select(c => new object[] { suite, c.Id }));

    [ContractTheory]
    [MemberData(nameof(Cases))]
    public async Task ReplayAsync(string suite, string id)
    {
        var contract = Contract.Read(suite).Single(c => c.Id == id);
        var scenario = await fixture.SeedAsync(contract);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = timeout.Token;
        using var request = BuildRequest(contract.Request, scenario);
        using var response = await fixture.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        Assert.Equal(contract.Expect.Status, (int)response.StatusCode);
        foreach (var (name, expected) in contract.Expect.Headers)
        {
            var actual = response.Headers.Concat(response.Content.Headers)
                .SingleOrDefault(h => h.Key.Equals(name, StringComparison.OrdinalIgnoreCase)).Value;
            Assert.True(actual?.SingleOrDefault() == expected, $"Response header mismatch: {name}");
        }
        foreach (var name in contract.Expect.AbsentHeaders)
            Assert.DoesNotContain(response.Headers.Concat(response.Content.Headers),
                h => h.Key.Equals(name, StringComparison.OrdinalIgnoreCase));

        var reply = contract.Upstream.LastOrDefault()?.Reply;
        if (reply?.Chunks.Length > 0)
            await AssertStreamAsync(response, reply, scenario.Plan, ct);
        else
        {
            var actual = await response.Content.ReadAsStringAsync(ct);
            var expected = contract.Expect.Body;
            if (expected is JsonValue marker && marker.ToString() == "$upstream")
                expected = reply!.Body;
            if (expected == null)
                Assert.True(actual.Length == 0, "Expected an empty response.");
            else
                AssertJson(expected, JsonNode.Parse(actual));
        }

        AssertUpstream(contract, scenario);
        if (contract.Expect.Usage != null)
            await AssertUsageAsync(contract, scenario, ct);
    }

    internal static HttpRequestMessage BuildRequest(ClientRequest sample, Scenario scenario)
    {
        var message = new HttpRequestMessage(new HttpMethod(sample.Method), scenario.Expand(sample.Target));
        foreach (var (name, value) in sample.Headers)
            message.Headers.TryAddWithoutValidation(name, scenario.Expand(value));
        if (sample.Body != null)
            message.Content = new StringContent(sample.Body.ToJsonString(), Encoding.UTF8, "application/json");
        return message;
    }

    private static async Task AssertStreamAsync(
        HttpResponseMessage response, Reply reply, ExchangePlan plan, CancellationToken ct)
    {
        var stream = await response.Content.ReadAsStreamAsync(ct);
        var chunks = reply.Chunks;
        for (var i = 0; i < chunks.Length; i++)
        {
            var expected = Encoding.UTF8.GetBytes(chunks[i]);
            var actual = new byte[expected.Length];
            await stream.ReadExactlyAsync(actual, ct);
            Assert.True(expected.SequenceEqual(actual), $"Stream block {i} differs from the fixture.");
            if (i + 1 < chunks.Length)
                plan.NextChunk.Release();
        }

        switch (reply.End)
        {
            case "complete":
                Assert.Equal(0, await stream.ReadAsync(new byte[1], ct));
                break;
            case "upstream-abort":
                // 首块已写出，网关应中止连接，不能拼接另一条响应或错误体。
                plan.NextChunk.Release();
                await Assert.ThrowsAnyAsync<IOException>(async () => { await stream.ReadAsync(new byte[1], ct); });
                break;
            case "client-close":
                response.Dispose();
                await plan.ClientDisconnected.Task.WaitAsync(ct);
                break;
            default:
                throw new InvalidOperationException("Unknown stream termination.");
        }
    }

    private static void AssertUpstream(Contract contract, Scenario scenario)
    {
        var requests = scenario.Plan.Received.ToArray();
        Assert.Equal(contract.Upstream.Length, requests.Length);
        for (var i = 0; i < requests.Length; i++)
        {
            var sample = contract.Upstream[i];
            var actual = requests[i];
            Assert.Equal(sample.BackupEndpoint, actual.BackupEndpoint);
            Assert.Equal(contract.Request.Method, actual.Method);
            Assert.True(actual.Target == scenario.Expand(sample.Target, sample.Account), $"Wrong upstream path or query at exchange {i}.");
            foreach (var (name, expected) in sample.Headers)
                Assert.True(actual.Headers.TryGetValue(name, out var value) && value == scenario.Expand(expected, sample.Account),
                    $"Upstream header mismatch: {name}");
            foreach (var name in sample.AbsentHeaders)
                Assert.False(actual.Headers.ContainsKey(name), $"Unexpected upstream header: {name}");
            AssertJson(sample.Body ?? contract.Request.Body, actual.Body, sample.MatchSubset);
        }
    }

    // 不在断言失败时输出请求体、响应体或头值。
    private static void AssertJson(JsonNode? expected, JsonNode? actual, bool subset = false, string path = "$")
    {
        if (expected is JsonObject obj && actual is JsonObject received)
        {
            if (!subset)
                Assert.True(obj.Count == received.Count, $"Object size differs at {path}.");
            foreach (var (key, value) in obj)
            {
                Assert.True(received.ContainsKey(key), $"Missing {path}.{key}");
                AssertJson(value, received[key], subset, $"{path}.{key}");
            }
        }
        else if (expected is JsonArray list && actual is JsonArray items)
        {
            Assert.Equal(list.Count, items.Count);
            for (var i = 0; i < list.Count; i++)
                AssertJson(list[i], items[i], subset, $"{path}[{i}]");
        }
        else if (expected is JsonValue stamp && stamp.ToString() == "$unix")
            Assert.True(actual is JsonValue at && at.TryGetValue<long>(out var seconds) && seconds > 0);
        else if (expected is JsonValue date && date.ToString() == "$timestamp")
            Assert.True(DateTimeOffset.TryParse(actual?.ToString(), out _), $"Expected a timestamp at {path}.");
        else
            Assert.True(JsonNode.DeepEquals(expected, actual), $"JSON mismatch at {path}.");
    }

    private async Task AssertUsageAsync(Contract contract, Scenario scenario, CancellationToken ct)
    {
        // 后台队列异步落库。每次观察新快照，仅在数据库出现终态后断言。
        await using var db = fixture.OpenDatabase();
        UsageRecord? record;
        while ((record = await db.UsageRecords.AsNoTracking()
                   .SingleOrDefaultAsync(r => r.ApiKeyId == scenario.KeyId && r.Status != UsageStatus.InProgress, ct)) == null)
            await Task.Delay(40, ct);

        var expected = contract.Expect.Usage!;
        Assert.Equal(expected.Status, record.Status.ToString().ToLowerInvariant());
        Assert.Equal(expected.Streaming, record.IsStreaming);
        Assert.Equal(expected.DownStatus ?? contract.Expect.Status, record.DownStatusCode);
        Assert.Equal(expected.Model, record.DownModelId);
        var expectedAttempts = expected.Attempts ?? contract.Upstream
            .Select(exchange => new ExpectedAttempt(exchange.Account, exchange.Reply.Status)).ToArray();
        Assert.Equal(expectedAttempts.Length, record.AttemptCount);
        var attempts = await db.UsageRecordAttempts.AsNoTracking().Where(a => a.UsageRecordId == record.Id)
            .OrderBy(a => a.AttemptNumber).ToListAsync(ct);
        Assert.Equal(expectedAttempts.Length, attempts.Count);
        for (var i = 0; i < attempts.Count; i++)
        {
            Assert.Equal(scenario.AccountId(expectedAttempts[i].Account), attempts[i].AccountTokenId);
            Assert.Equal(expectedAttempts[i].Status, attempts[i].UpStatusCode);
            var state = expectedAttempts[i].State ?? (expectedAttempts[i].Status is >= 200 and < 300 ? "success" : "failed");
            Assert.Equal(state, attempts[i].Status.ToString().ToLowerInvariant());
            Assert.Equal(expected.UpstreamModel ?? expected.Model, attempts[i].UpModelId);
        }

        if (expected.Billing is { } billing)
            await AssertBillingAsync(record, billing, scenario, ct);
    }

    private async Task AssertBillingAsync(
        UsageRecord record, ExpectedBilling billing, Scenario scenario, CancellationToken ct)
    {
        Assert.Equal(billing.Input, record.InputTokens);
        Assert.Equal(billing.Output, record.OutputTokens);
        Assert.Equal(billing.CacheRead, record.CacheReadTokens);
        Assert.Equal(billing.CacheCreation, record.CacheCreationTokens);
        Assert.Equal(billing.BaseCost, record.BaseCost);
        Assert.Equal(billing.FinalCost, record.FinalCost);

        await using var db = fixture.OpenDatabase();
        var accountId = scenario.AccountId();
        while (true)
        {
            var key = await db.ApiKeys.AsNoTracking().SingleAsync(x => x.Id == scenario.KeyId, ct);
            var account = await db.AccountTokens.AsNoTracking().SingleAsync(x => x.Id == accountId, ct);
            // 请求计数和费用由独立的更新写入，等两者均已落库再比较数值。
            if (key.UsageTotal > 0 && account.UsageTotal > 0 && (billing.Total == 0 || account.TokensTotal > 0))
            {
                Assert.Equal(1, key.UsageTotal);
                Assert.Equal(1, key.SuccessTotal);
                Assert.Equal(billing.Total, key.TokensTotal);
                Assert.Equal(billing.FinalCost, key.CostTotal);
                Assert.Equal(key.UsageTotal, account.UsageTotal);
                Assert.Equal(key.SuccessTotal, account.SuccessTotal);
                Assert.Equal(key.TokensTotal, account.TokensTotal);
                Assert.Equal(key.CostTotal, account.CostTotal);
                return;
            }

            await Task.Delay(40, ct);
        }
    }
}

internal sealed class ContractTheoryAttribute : TheoryAttribute
{
    public ContractTheoryAttribute()
    {
        if (Environment.GetEnvironmentVariable(ApiKeyPostgres.PortVariable) == null &&
            Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true")
            Skip = $"Set {ApiKeyPostgres.PortVariable} to run the HTTP contracts against PostgreSQL.";
    }
}
