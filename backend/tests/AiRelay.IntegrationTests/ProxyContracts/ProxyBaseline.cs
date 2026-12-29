using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Xunit;

namespace AiRelay.IntegrationTests.ProxyContracts;

internal static class ProxyBaseline
{
    private sealed record Sample(double FirstChunkMs, double TotalMs);
    private sealed record Batch(double ElapsedMs, Sample[] Samples);

    public static async Task RunAsync(RelayFixture fixture)
    {
        var path = Environment.GetEnvironmentVariable("AIRELAY_PROXY_BASELINE");
        var contract = Contract.Read("routes").Single(c => c.Id == "stream-ordered");
        var chunks = contract.Upstream.Single().Reply.Chunks.Select(Encoding.UTF8.GetBytes).ToArray();
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(2));
        var results = new List<object>();

        // 日常测试只验证两条路径能读到相同字节。独立作业才采集多轮数据。
        foreach (var width in path == null ? new[] { 1 } : new[] { 1, 4 })
        {
            var warmup = path == null ? 0 : 3;
            var rounds = path == null ? 1 : 24 / width;
            var direct = new List<Batch>();
            var relay = new List<Batch>();
            for (var round = -warmup; round < rounds; round++)
            {
                // 每对请求使用相同报文与独立信号，建库和准备账号的时间不计入测量。
                var upstream = new (HttpRequestMessage Request, ExchangePlan Plan)[width];
                var proxy = new (HttpRequestMessage Request, ExchangePlan Plan)[width];
                for (var i = 0; i < width; i++)
                {
                    var scenario = await fixture.SeedAsync(contract);
                    var target = fixture.DirectRequest(contract, scenario);
                    upstream[i] = (ContractReplay.BuildRequest(target.Request, scenario), target.Plan);
                    proxy[i] = (ContractReplay.BuildRequest(contract.Request, scenario), scenario.Plan);
                }

                // 交替先后顺序，减少共享运行器负载变化对两组结果的偏差。
                foreach (var viaProxy in new[] { round % 2 == 0, round % 2 != 0 })
                {
                    var batch = viaProxy ? proxy : upstream;
                    var start = Stopwatch.GetTimestamp();
                    var samples = await Task.WhenAll(batch.Select(x =>
                        MeasureAsync(fixture.Client, x.Request, x.Plan, chunks, timeout.Token)));
                    var elapsed = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
                    if (round >= 0)
                        (viaProxy ? relay : direct).Add(new Batch(elapsed, samples));
                }
            }

            results.Add(new { concurrency = width, warmupBatches = warmup, direct = Summary(direct), relay = Summary(relay) });
        }

        if (path != null)
        {
            var report = new
            {
                description = "Shared runner. Compare only within this run. No performance thresholds.",
                contract = contract.Id,
                firstChunk = "From SendAsync until the complete first SSE block has been read.",
                total = "Until EOF, including per-block acknowledgements.",
                results
            };
            await File.WriteAllTextAsync(path, JsonSerializer.Serialize(report, new JsonSerializerOptions(JsonSerializerDefaults.Web)
            {
                WriteIndented = true
            }));
        }
    }

    private static async Task<Sample> MeasureAsync(HttpClient client, HttpRequestMessage request,
        ExchangePlan plan, byte[][] chunks, CancellationToken ct)
    {
        using var message = request;
        var start = Stopwatch.GetTimestamp();
        using var response = await client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, ct);
        Assert.Equal(200, (int)response.StatusCode);
        var stream = await response.Content.ReadAsStreamAsync(ct);
        double first = 0;
        for (var i = 0; i < chunks.Length; i++)
        {
            var actual = new byte[chunks[i].Length];
            await stream.ReadExactlyAsync(actual, ct);
            if (i == 0)
                first = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            Assert.True(actual.SequenceEqual(chunks[i]), "Stream block differs from the baseline contract.");
            if (i + 1 < chunks.Length)
                plan.NextChunk.Release();
        }

        Assert.Equal(0, await stream.ReadAsync(new byte[1], ct));
        return new Sample(first, Stopwatch.GetElapsedTime(start).TotalMilliseconds);
    }

    private static object Summary(List<Batch> batches)
    {
        var samples = batches.SelectMany(b => b.Samples).ToArray();
        return new
        {
            requests = samples.Length,
            firstChunkMs = Percentiles(samples.Select(s => s.FirstChunkMs)),
            totalMs = Percentiles(samples.Select(s => s.TotalMs)),
            requestsPerSecond = Math.Round(1000 * samples.Length / batches.Sum(b => b.ElapsedMs), 2),
            batches
        };
    }

    private static object Percentiles(IEnumerable<double> source)
    {
        var sorted = source.Order().ToArray();
        double Rank(double percent) => Math.Round(sorted[(int)Math.Ceiling(percent * sorted.Length) - 1], 3);
        return new { p50 = Rank(0.50), p95 = Rank(0.95) };
    }
}
