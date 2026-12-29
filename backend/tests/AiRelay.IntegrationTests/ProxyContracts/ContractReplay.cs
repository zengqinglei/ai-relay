using System.Text;
using System.Text.Json.Nodes;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.UsageRecords.Entities;
using Microsoft.EntityFrameworkCore;
using Xunit.Abstractions;

namespace AiRelay.IntegrationTests.ProxyContracts;

internal sealed class ContractReplay(RelayFixture fixture, ITestOutputHelper output)
{
    public Task ReplayAsync(Contract contract) => WithDiagnosticsAsync(contract, async scenario =>
    {
        for (var i = 0; i < contract.Repetitions; i++)
            await SendAsync(contract, scenario);
        if (contract.FollowUp != null)
            await SendAsync(contract.FollowUp, scenario);
    });

    public async Task ReplayAfterInterruptionAsync(Contract interruption, Contract billing)
    {
        // 提前建好两组数据，两次 SendAsync 之间不写库也不等待异步用量落库。
        var interrupted = await fixture.SeedAsync(interruption, sharedOrigin: true);
        var next = await fixture.SeedAsync(billing, sharedOrigin: true);
        await ObserveAsync(interrupted, async () =>
        {
            await SendAsync(interruption, interrupted, waitForUsage: false);
            await ObserveAsync(next, async () =>
            {
                await SendAsync(billing, next);
                Assert.Single(next.Plan.Received);
                Assert.Equal(Assert.Single(interrupted.Plan.Connections), Assert.Single(next.Plan.Connections));
            });
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            await AssertUsageAsync(interruption, interrupted, timeout.Token);
        });
    }

    private async Task WithDiagnosticsAsync(Contract contract, Func<Scenario, Task> run)
    {
        var scenario = await fixture.SeedAsync(contract);
        await ObserveAsync(scenario, () => run(scenario));
    }

    private async Task ObserveAsync(Scenario scenario, Func<Task> run)
    {
        try
        {
            await run();
        }
        catch
        {
            var quotaCount = scenario.Plan.Received.Count(r => r.Target == "/v1internal:retrieveUserQuota");
            output.WriteLine($"Transport: {string.Join(", ", scenario.Plan.Transport)}. Received: {scenario.Plan.Received.Count}. Quota: {quotaCount}.");
            try
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
                await using var db = fixture.OpenDatabase();
                var attempts = await db.UsageRecordAttempts.AsNoTracking()
                    .Where(a => db.UsageRecords.Any(u => u.Id == a.UsageRecordId && u.ApiKeyId == scenario.KeyId))
                    .OrderBy(a => a.StartTime)
                    .Select(a => new { a.AttemptNumber, a.UpStatusCode, a.Status, a.DurationMs })
                    .ToListAsync(timeout.Token);
                foreach (var attempt in attempts)
                    output.WriteLine($"Attempt {attempt.AttemptNumber}: {attempt.Status}, HTTP {attempt.UpStatusCode}, {attempt.DurationMs}ms.");
            }
            catch (Exception error)
            {
                output.WriteLine($"Attempt details unavailable: {error.GetType().Name}.");
            }
            throw;
        }
    }

    internal async Task SendAsync(Contract contract, Scenario scenario, bool waitForUsage = true)
    {
        var received = scenario.Plan.Received.Count;
        // 聚合或转换后逐事件比对的样本不要求上下游分块一一对应。
        var chunks = contract.Upstream.LastOrDefault()?.Reply.Chunks.Length ?? 0;
        if (chunks > 1 && (contract.Expect.Body is JsonObject or JsonArray || contract.Expect.DataEvents != null))
            scenario.Plan.NextChunk.Release(chunks - 1);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = timeout.Token;
        using var request = BuildRequest(contract.Request, scenario);
        using var response = await fixture.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        await AssertResponseAsync(response, contract, scenario, ct);
        AssertUpstream(contract, scenario, scenario.Plan.Received.ToArray()[received..]);
        if (contract.ExpectHealthyAccounts)
            await fixture.AssertHealthyAsync(scenario, ct);
        if (waitForUsage && contract.Expect.Usage != null)
            await AssertUsageAsync(contract, scenario, ct);
    }

    public Task ReplayConcurrencyAsync(Contract first) => WithDiagnosticsAsync(first, async scenario =>
    {
        var settings = first.Concurrency!;
        var second = settings.Competitor;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(45));
        var ct = timeout.Token;
        using var firstRequest = BuildRequest(first.Request, scenario);
        using var secondRequest = BuildRequest(second.Request, scenario);
        using var firstResponse = await fixture.Client.SendAsync(firstRequest, HttpCompletionOption.ResponseHeadersRead, ct);
        Task<HttpResponseMessage>? competing = null;

        await AssertResponseAsync(firstResponse, first, scenario, ct, async () =>
        {
            competing = fixture.Client.SendAsync(secondRequest, ct);
            if (settings.Sticky)
            {
                await fixture.WaitForQueueAsync(scenario.AccountId(), competing, ct);
                Assert.False(competing.IsCompleted);
                Assert.Equal(first.Upstream.Length, scenario.Plan.Received.Count);
            }
            else
            {
                // 未开粘性时要求第二个响应在首个流释放之前返回。
                await competing;
            }
        });

        using var secondResponse = await competing!;
        await AssertResponseAsync(secondResponse, second, scenario, ct);
        var requests = scenario.Plan.Received.ToArray();
        AssertUpstream(first, scenario, requests[..first.Upstream.Length]);
        AssertUpstream(second, scenario, requests[first.Upstream.Length..]);
        await AssertUsageAsync(first, scenario, ct, distinguishStreams: true);
        await AssertUsageAsync(second, scenario, ct, distinguishStreams: true);
    });

    private static async Task AssertResponseAsync(HttpResponseMessage response, Contract contract, Scenario scenario,
        CancellationToken ct, Func<Task>? afterFirstChunk = null)
    {
        Assert.True(contract.Expect.Status == (int)response.StatusCode,
            $"Expected HTTP {contract.Expect.Status}, received HTTP {(int)response.StatusCode}. " +
            $"Upstream calls observed: {scenario.Plan.Received.Count} of {contract.Upstream.Length}.");
        foreach (var (name, expected) in contract.Expect.Headers)
        {
            var actual = response.Headers.Concat(response.Content.Headers)
                .SingleOrDefault(h => h.Key.Equals(name, StringComparison.OrdinalIgnoreCase)).Value;
            Assert.True(actual?.SingleOrDefault() == expected, $"Response header mismatch: {name}");
        }
        foreach (var name in contract.Expect.AbsentHeaders)
            Assert.False(response.Headers.Concat(response.Content.Headers)
                .Any(h => h.Key.Equals(name, StringComparison.OrdinalIgnoreCase)), $"Unexpected response header: {name}");

        var reply = contract.Upstream.LastOrDefault()?.Reply;
        var echo = contract.Expect.Body is JsonValue marker && marker.ToString() == "$upstream";
        if (contract.Expect.DataEvents != null)
        {
            // 转换后的分块带动态 ID 和时间戳，沿用 JSON 占位符并核对事件顺序及结束标志。
            using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(ct));
            var events = new JsonArray();
            while (await reader.ReadLineAsync(ct) is { } line)
            {
                if (line.Length == 0) continue;
                Assert.True(line.StartsWith("data: ", StringComparison.Ordinal), "Expected an SSE data event.");
                events.Add(line == "data: [DONE]" ? JsonValue.Create("[DONE]") : JsonNode.Parse(line[6..]));
                Assert.True(await reader.ReadLineAsync(ct) == "", "Missing SSE event separator.");
            }
            AssertJson(contract.Expect.DataEvents, events);
        }
        else if (reply?.Chunks.Length > 0 && (echo || contract.Expect.Chunks != null))
            await AssertStreamAsync(response, contract.Expect.Chunks ?? reply.Chunks, reply, scenario.Plan, ct, afterFirstChunk);
        else
        {
            var actual = await response.Content.ReadAsStringAsync(ct);
            var expected = echo ? reply!.Body : contract.Expect.Body;
            if (expected == null)
                Assert.True(actual.Length == 0, "Expected an empty response.");
            else
                AssertJson(expected, JsonNode.Parse(actual));
        }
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
        HttpResponseMessage response, string[] chunks, Reply reply, ExchangePlan plan, CancellationToken ct,
        Func<Task>? afterFirstChunk)
    {
        var stream = await response.Content.ReadAsStreamAsync(ct);
        Assert.Equal(reply.Chunks.Length, chunks.Length);
        for (var i = 0; i < chunks.Length; i++)
        {
            var expected = Encoding.UTF8.GetBytes(chunks[i]);
            var actual = new byte[expected.Length];
            await stream.ReadExactlyAsync(actual, ct);
            Assert.True(expected.SequenceEqual(actual), $"Stream block {i} differs from the fixture.");
            if (i == 0 && afterFirstChunk != null)
                await afterFirstChunk();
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
                await Assert.ThrowsAnyAsync<IOException>(() => stream.ReadAsync(new byte[1], ct).AsTask());
                break;
            case "client-close":
                response.Dispose();
                await plan.ClientDisconnected.Task.WaitAsync(ct);
                break;
            default:
                throw new InvalidOperationException("Unknown stream termination.");
        }
    }

    private static void AssertUpstream(Contract contract, Scenario scenario, ReceivedRequest[] requests)
    {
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
        else if (expected is JsonValue text && text.ToString() == "$nonempty")
            Assert.True(actual is JsonValue node && node.TryGetValue<string>(out var content) && !string.IsNullOrWhiteSpace(content),
                $"Expected text at {path}.");
        else if (expected is JsonValue stamp && stamp.ToString() == "$unix")
            Assert.True(actual is JsonValue at && at.TryGetValue<long>(out var seconds) && seconds > 0);
        else if (expected is JsonValue date && date.ToString() == "$timestamp")
            Assert.True(DateTimeOffset.TryParse(actual?.ToString(), out _), $"Expected a timestamp at {path}.");
        else
            Assert.True(JsonNode.DeepEquals(expected, actual), $"JSON mismatch at {path}.");
    }

    private async Task AssertUsageAsync(
        Contract contract, Scenario scenario, CancellationToken ct, bool distinguishStreams = false)
    {
        // 后台队列异步落库。每次观察新快照，仅在数据库出现终态后断言。
        await using var db = fixture.OpenDatabase();
        var expected = contract.Expect.Usage!;
        var records = db.UsageRecords.AsNoTracking()
            .Where(r => r.ApiKeyId == scenario.KeyId && r.Status != UsageStatus.InProgress);
        if (distinguishStreams)
            records = records.Where(r => r.IsStreaming == expected.Streaming);
        UsageRecord? record;
        while ((record = await records.SingleOrDefaultAsync(ct)) == null)
            await Task.Delay(40, ct);

        Assert.Equal(expected.Status, record.Status.ToString().ToLowerInvariant());
        Assert.Equal(expected.Streaming, record.IsStreaming);
        Assert.Equal(expected.DownStatus ?? contract.Expect.Status, record.DownStatusCode);
        Assert.Equal(expected.Model, record.DownModelId);
        if (expected.DownstreamTarget != null)
        {
            Assert.True(record.DownRequestUrl.EndsWith(expected.DownstreamTarget, StringComparison.Ordinal),
                "Unexpected downstream path or query in usage record.");
            Assert.False(scenario.ContainsClientKey(record.DownRequestUrl));
            Assert.False(scenario.ContainsClientKey(record.StatusDescription));
        }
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
            if (expected.DownstreamTarget != null)
            {
                Assert.True(attempts[i].UpRequestUrl?.EndsWith(contract.Upstream[i].Target, StringComparison.Ordinal) == true,
                    "Unexpected upstream path or query in usage attempt.");
                Assert.False(scenario.ContainsClientKey(attempts[i].UpRequestUrl));
                Assert.False(scenario.ContainsClientKey(attempts[i].StatusDescription));
            }
            var state = expectedAttempts[i].State ?? (expectedAttempts[i].Status is >= 200 and < 300 ? "success" : "failed");
            Assert.Equal(state, attempts[i].Status.ToString().ToLowerInvariant());
            Assert.Equal(expected.UpstreamModel ?? expected.Model, attempts[i].UpModelId);
        }

        if (expected.Billing is { } billing)
            await AssertBillingAsync(record, billing, scenario, scenario.AccountId(expectedAttempts[^1].Account), ct);
    }

    private async Task AssertBillingAsync(
        UsageRecord record, ExpectedBilling billing, Scenario scenario, Guid accountId, CancellationToken ct)
    {
        Assert.Equal(billing.Input, record.InputTokens);
        Assert.Equal(billing.Output, record.OutputTokens);
        Assert.Equal(billing.CacheRead, record.CacheReadTokens);
        Assert.Equal(billing.CacheCreation, record.CacheCreationTokens);
        Assert.Equal(billing.BaseCost, record.BaseCost);
        Assert.Equal(billing.FinalCost, record.FinalCost);

        await using var db = fixture.OpenDatabase();
        while (true)
        {
            var key = await db.ApiKeys.AsNoTracking().SingleAsync(x => x.Id == scenario.KeyId, ct);
            var account = await db.AccountTokens.AsNoTracking().SingleAsync(x => x.Id == accountId, ct);
            // 请求计数和费用由独立的更新写入，等两者均已落库再比较数值。
            if (key.UsageTotal > 0 && account.UsageTotal > 0 && (billing.Total == 0 || account.TokensTotal > 0))
            {
                Assert.Equal(1, key.UsageTotal);
                Assert.Equal(record.Status == UsageStatus.Success ? 1L : 0L, key.SuccessTotal);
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
