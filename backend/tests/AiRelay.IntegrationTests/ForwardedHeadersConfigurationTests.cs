using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace AiRelay.IntegrationTests;

/// <summary>转发头信任配置：只采信登记过的紧邻一跳；写错的地址/网段必须让宿主起不来，且错误里带着键名与值。</summary>
/// <remarks>
/// <para>这段配置无条件存在（与多租户是否启用无关），因此测试也放在无条件生成的类里。</para>
/// <para>只验"合法值被采信"是不够的：<c>Configure&lt;ForwardedHeadersOptions&gt;</c> 是延迟回调，
/// 编译通过不能证明异常真的发生在启动阶段。忽略非法值在安全上是 fail-closed，
/// 但表现为网关后的 <c>X-Forwarded-*</c> 全部失效——HTTPS 重定向、OAuth 回调、子域租户解析
/// 一起坏，而配置看起来是对的。这类错误必须大声失败。</para>
/// </remarks>
public sealed class ForwardedHeadersConfigurationTests
{
    [Theory]
    [InlineData("ForwardedHeaders:KnownProxies:0", "not-an-ip")]
    [InlineData("ForwardedHeaders:KnownNetworks:0", "not-a-cidr")]
    public void Invalid_trusted_proxy_configuration_stops_the_host(string key, string value)
    {
        using var factory = new ProjectWebApplicationFactory();

        var error = Record.Exception(() =>
        {
            using var broken = factory.WithWebHostBuilder(builder =>
                builder.ConfigureAppConfiguration((_, configuration) =>
                    configuration.AddInMemoryCollection(new Dictionary<string, string?>
                    {
                        [key] = value
                    })));

            // 触发宿主构建：延迟回调若从未执行，这里就不会抛
            using var client = ProjectWebApplicationFactory.CreateProjectClient(broken);
            _ = broken.Services;
        });

        Assert.NotNull(error);

        var message = Flatten(error);
        Assert.Contains(key.Split(':')[1], message, StringComparison.Ordinal);
        Assert.Contains(value, message, StringComparison.Ordinal);
    }

    /// <summary>默认只信环回：其他来源自报的协议与客户端地址一律不采信。</summary>
    /// <remarks>放宽成"私网默认可信"或清空信任表，这条会红：任何能直连 API 的客户端都能自报 HTTPS 与 IP。</remarks>
    [Theory]
    [InlineData("198.51.100.9")]
    [InlineData("10.0.0.5")]
    public async Task Forwarded_headers_from_an_unregistered_source_are_ignored_by_default(string source)
    {
        var request = await ForwardAsync([], IPAddress.Parse(source), "203.0.113.7");

        Assert.Equal("http", request.Request.Scheme);
        Assert.Equal(IPAddress.Parse(source), request.Connection.RemoteIpAddress);
    }

    /// <summary>云负载均衡直连 Pod 时来源在 VPC 网段，可能不在 RFC1918 内；登记该网段后协议与客户端地址被采信。</summary>
    [Fact]
    public async Task A_registered_load_balancer_network_outside_private_ranges_is_trusted()
    {
        var request = await ForwardAsync(
            new() { ["ForwardedHeaders:KnownNetworks:0"] = "11.0.0.0/16" },
            IPAddress.Parse("11.0.30.40"),
            "203.0.113.7");

        Assert.Equal("https", request.Request.Scheme);
        Assert.Equal(IPAddress.Parse("203.0.113.7"), request.Connection.RemoteIpAddress);
    }

    /// <summary>
    /// 部署文档里的"只信紧邻一跳"不需要改代码：填 <c>0.0.0.0/0</c> 与 <c>::/0</c> 即可，IPv4、IPv4 映射的 IPv6 与原生 IPv6 来源都命中；
    /// <c>ForwardLimit = 1</c> 只取最右一项，客户端自填在左边的地址不被采信。
    /// </summary>
    [Theory]
    [InlineData("11.0.30.40")]
    [InlineData("::ffff:11.0.30.40")]
    [InlineData("2001:db8::40")]
    public async Task Trusting_any_immediate_hop_takes_only_the_rightmost_forwarded_address(string source)
    {
        var request = await ForwardAsync(
            new()
            {
                ["ForwardedHeaders:KnownNetworks:0"] = "0.0.0.0/0",
                ["ForwardedHeaders:KnownNetworks:1"] = "::/0"
            },
            IPAddress.Parse(source),
            "192.0.2.9, 203.0.113.7");

        Assert.Equal("https", request.Request.Scheme);
        Assert.Equal(IPAddress.Parse("203.0.113.7"), request.Connection.RemoteIpAddress);
    }

    // 取宿主按配置算出的转发头选项，用官方中间件处理一个模拟请求
    private static async Task<HttpContext> ForwardAsync(
        Dictionary<string, string?> configuration, IPAddress source, string forwardedFor)
    {
        using var factory = new ProjectWebApplicationFactory();
        using var configured = factory.WithWebHostBuilder(builder =>
            builder.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(configuration)));
        var options = configured.Services.GetRequiredService<IOptions<ForwardedHeadersOptions>>();

        var context = new DefaultHttpContext();
        context.Connection.RemoteIpAddress = source;
        context.Request.Scheme = "http";
        context.Request.Headers["X-Forwarded-For"] = forwardedFor;
        context.Request.Headers["X-Forwarded-Proto"] = "https";
        await new ForwardedHeadersMiddleware(_ => Task.CompletedTask, NullLoggerFactory.Instance, options)
            .Invoke(context);
        return context;
    }

    private static string Flatten(Exception exception)
    {
        var parts = new List<string>();
        for (var current = exception; current is not null; current = current.InnerException)
        {
            parts.Add(current.Message);
        }

        return string.Join(" | ", parts);
    }
}
