using System.Net;
using Microsoft.Extensions.Options;

namespace AiRelay.Api.Middlewares;

/// <summary>仅记录直连端点，不记录任何头值。转发头仍由 ASP.NET Core 中间件处理。</summary>
public sealed class ForwardedHeaderDiagnosticsMiddleware(
    RequestDelegate next,
    IOptions<ForwardedHeadersOptions> settings,
    ILogger<ForwardedHeaderDiagnosticsMiddleware> logger)
{
    public Task InvokeAsync(HttpContext context)
    {
        var options = settings.Value;
        var headers = context.Request.Headers;
        if (context.Connection.RemoteIpAddress is { } peer &&
            (headers.ContainsKey(options.ForwardedForHeaderName) ||
             headers.ContainsKey(options.ForwardedProtoHeaderName) ||
             headers.ContainsKey(options.ForwardedHostHeaderName)) &&
            !IsKnown(options, peer))
        {
            logger.LogWarning("Ignored forwarded headers from untrusted peer {Peer}. Check ForwardedHeaders:KnownProxies and the reverse proxy network", peer);
        }

        return next(context);
    }

    private static bool IsKnown(ForwardedHeadersOptions options, IPAddress peer) =>
        options.KnownProxies.Contains(peer) ||
        options.KnownIPNetworks.Any(network => network.Contains(peer)) ||
        (peer.IsIPv4MappedToIPv6 && IsKnown(options, peer.MapToIPv4()));
}
