using System.Collections.Concurrent;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace AiRelay.Tests.ProxyContracts;

internal sealed class FakeUpstream : IAsyncDisposable
{
    private readonly ConcurrentDictionary<string, ExchangePlan> _plans = new();
    private readonly WebApplication _app;

    public FakeUpstream()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(server => server.Listen(IPAddress.Loopback, 0));
        _app = builder.Build();
        _app.Run(HandleAsync);
    }

    public Uri Origin => new(_app.Urls.Single());
    public Task StartAsync() => _app.StartAsync();
    public ValueTask DisposeAsync() => _app.DisposeAsync();

    public string Register(ExchangePlan plan)
    {
        var path = Guid.NewGuid().ToString("N");
        _plans[path] = plan;
        return new Uri(Origin, path).AbsoluteUri;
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
        var received = new ReceivedRequest(request.Method, "/" + parts[2] + request.QueryString,
            request.Headers.ToDictionary(h => h.Key, h => h.Value.ToString(), StringComparer.OrdinalIgnoreCase),
            body.Length == 0 ? null : JsonNode.Parse(body));
        await plan.RespondAsync(received, context);
    }
}

internal sealed class ReceivedRequest(
    string method, string target, Dictionary<string, string> headers, JsonNode? body)
{
    public string Method => method;
    public string Target => target;
    public IReadOnlyDictionary<string, string> Headers => headers;
    public JsonNode? Body => body;
}

internal sealed class ExchangePlan(UpstreamExchange[] exchanges)
{
    private int _next;
    public ConcurrentQueue<ReceivedRequest> Received { get; } = new();
    public SemaphoreSlim NextChunk { get; } = new(0);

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
