using System.Collections.Concurrent;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace AiRelay.IntegrationTests.ProxyContracts;

internal sealed class FakeUpstream : IAsyncDisposable
{
    private readonly ConcurrentDictionary<string, ExchangePlan> _plans = new();
    private readonly ConcurrentDictionary<string, string> _backupPaths = new();
    private readonly Socket _closedPort = new(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
    private readonly WebApplication _app;

    public FakeUpstream()
    {
        // 只绑定而不监听，稳定产生真正的连接拒绝，并防止该端口被其他测试占用。
        _closedPort.ExclusiveAddressUse = true;
        _closedPort.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(server =>
        {
            server.Listen(IPAddress.Loopback, 0);
            // 人为中断的流量使用独立端口，避免与正常上游共用 HttpClient 连接池。
            server.Listen(IPAddress.Loopback, 0);
        });
        _app = builder.Build();
        _app.Run(HandleAsync);
    }

    public Uri Origin { get; private set; } = null!;
    private Uri InterruptedOrigin { get; set; } = null!;
    private Uri RefusedOrigin => new($"http://{_closedPort.LocalEndPoint}");

    public async Task StartAsync()
    {
        await _app.StartAsync();
        var origins = _app.Urls.Select(url => new Uri(url)).ToArray();
        Origin = origins[0];
        InterruptedOrigin = origins[1];
        Assert.Equal(3, new[] { Origin.Port, InterruptedOrigin.Port, RefusedOrigin.Port }.Distinct().Count());
    }
    public async ValueTask DisposeAsync()
    {
        _closedPort.Dispose();
        await _app.DisposeAsync();
    }

    public string Register(ExchangePlan plan, string credential, bool refuseConnection = false, bool sharedOrigin = false)
    {
        var path = Guid.NewGuid().ToString("N");
        _plans[path] = plan;
        _plans["backup-" + path] = plan;
        _backupPaths[credential] = "backup-" + path;
        var origin = refuseConnection ? RefusedOrigin : plan.InterruptsConnection && !sharedOrigin ? InterruptedOrigin : Origin;
        return new Uri(origin, path).AbsoluteUri;
    }

    public ExchangePlan? RequireLocalEndpoint(HttpRequestMessage request)
    {
        var url = request.RequestUri!;
        // Gemini OAuth 的备用域名不读取账号 BaseUrl。只在此处改写目的地，保留协议路径和报文。
        if (url.Scheme == "https" && url.Host == "daily-cloudcode-pa.sandbox.googleapis.com" &&
            request.Headers.Authorization?.Parameter is { } credential &&
            _backupPaths.TryGetValue(credential, out var prefix))
        {
            request.RequestUri = new Uri(Origin, prefix + url.PathAndQuery);
            return _plans[prefix];
        }

        if (url.Scheme != Origin.Scheme || url.Host != Origin.Host ||
            (url.Port != Origin.Port && url.Port != RefusedOrigin.Port && url.Port != InterruptedOrigin.Port))
            throw new InvalidOperationException("Outbound request blocked outside the test upstream.");
        return _plans.GetValueOrDefault(url.AbsolutePath.Split('/', 3)[1]);
    }

    private async Task HandleAsync(HttpContext context)
    {
        var request = context.Request;
        var parts = request.Path.Value!.Split('/', 3);
        if (parts.Length != 3 || !_plans.TryGetValue(parts[1], out var plan))
        {
            context.Response.StatusCode = 404;
            return;
        }

        using var reader = new StreamReader(request.Body);
        var body = await reader.ReadToEndAsync(context.RequestAborted);
        var received = new ReceivedRequest(parts[1].StartsWith("backup-", StringComparison.Ordinal),
            request.Method, "/" + parts[2] + request.QueryString,
            request.Headers.ToDictionary(h => h.Key, h => h.Value.ToString(), StringComparer.OrdinalIgnoreCase),
            body.Length == 0 ? null : JsonNode.Parse(body));
        await plan.RespondAsync(received, context);
    }
}

internal sealed class ReceivedRequest(
    bool backupEndpoint, string method, string target, Dictionary<string, string> headers, JsonNode? body)
{
    public bool BackupEndpoint => backupEndpoint;
    public string Method => method;
    public string Target => target;
    public IReadOnlyDictionary<string, string> Headers => headers;
    public JsonNode? Body => body;
}

internal sealed class ExchangePlan(UpstreamExchange[] exchanges)
{
    private int _next;
    public bool InterruptsConnection => exchanges.Any(x => x.Reply.End != "complete");
    public ConcurrentQueue<string> Transport { get; } = new();
    public ConcurrentQueue<(int Port, Guid Pipeline)> Connections { get; } = new();
    public ConcurrentQueue<ReceivedRequest> Received { get; } = new();
    public SemaphoreSlim NextChunk { get; } = new(0);
    public TaskCompletionSource ClientDisconnected { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public async Task RespondAsync(ReceivedRequest request, HttpContext context)
    {
        Received.Enqueue(request);
        var index = Interlocked.Increment(ref _next) - 1;
        var response = context.Response;
        if (index >= exchanges.Length)
        {
            response.StatusCode = 400;
            return;
        }

        var reply = exchanges[index].Reply;
        response.StatusCode = reply.Status;
        foreach (var (name, value) in reply.Headers)
            response.Headers[name] = value;

        var ct = context.RequestAborted;
        if (reply.Chunks.Length == 0)
        {
            var bytes = Encoding.UTF8.GetBytes(reply.Body?.ToJsonString() ?? "");
            if (reply.Headers.TryGetValue("Content-Encoding", out var encoding))
                bytes = Compress(bytes, encoding);
            response.ContentLength = bytes.Length;
            await response.Body.WriteAsync(bytes, ct);
            return;
        }

        // 上游写完每块后等待下游确认。测试超时只作死锁保护，不参与先后顺序断言。
        for (var i = 0; i < reply.Chunks.Length; i++)
        {
            await response.Body.WriteAsync(Encoding.UTF8.GetBytes(reply.Chunks[i]), ct);
            await response.Body.FlushAsync(ct);
            if (i + 1 < reply.Chunks.Length)
                await NextChunk.WaitAsync(ct);
        }

        switch (reply.End)
        {
            case "complete":
                return;
            case "upstream-abort":
                await NextChunk.WaitAsync(ct);
                context.Abort();
                return;
            case "client-close":
                // 保持上游响应开启，只有代理端关闭连接才会触发此令牌。
                using (ct.Register(() => ClientDisconnected.TrySetResult()))
                    await ClientDisconnected.Task;
                return;
            default:
                throw new InvalidOperationException("Unknown stream termination.");
        }
    }

    private static byte[] Compress(byte[] bytes, string encoding)
    {
        using var buffer = new MemoryStream();
        using (Stream compressor = encoding switch
        {
            "gzip" => new GZipStream(buffer, CompressionMode.Compress, leaveOpen: true),
            "br" => new BrotliStream(buffer, CompressionMode.Compress, leaveOpen: true),
            "deflate" => new DeflateStream(buffer, CompressionMode.Compress, leaveOpen: true),
            _ => throw new InvalidOperationException("Unknown response compression.")
        })
            compressor.Write(bytes);
        return buffer.ToArray();
    }
}
