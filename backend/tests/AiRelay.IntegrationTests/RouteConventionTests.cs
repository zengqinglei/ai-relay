using AiRelay.Api.Auth.Authorization;
using Leistd.Security.Claims;
using AiRelay.Api.Hosting;
using System.Net;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Infrastructure;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.Extensions.DependencyInjection;

namespace AiRelay.IntegrationTests;

/// <summary>路由约定：业务端点以 <c>/api/v1/</c> 开头（api.md §6），机器端点与 <c>/internal/v1/</c> 一一对应（服务调用规范），未声明授权的端点默认要求登录。</summary>
/// <remarks>
/// 判定在宿主实际映射出的端点上做，控制器与组件的 Minimal API 端点一起覆盖；
/// 协议与基础设施端点的路径由外部约定决定，列入带理由的白名单。
/// </remarks>
public sealed class RouteConventionTests(ProjectWebApplicationFactory factory)
    : IClassFixture<ProjectWebApplicationFactory>
{
    /// <summary>不受版本前缀约束的路由，每项写明理由；以 <c>/</c> 结尾的按前缀匹配，其余按整条路由匹配。</summary>
    private static readonly RouteExemption[] Exemptions =
    [
        new("/connect/", "OIDC 协议端点，路径由客户端配置与发现文档约定"),
        new("/hubs/", "实时连接端点，不是版本化的资源接口"),
        new("/healthz/", "部署探针，路径由编排配置引用"),
        new("/api/health", "兼容原部署探针"),
        new("/v1/models", "模型列表协议"),
        new("/v1/messages/{**catch-all}", "Claude Messages 协议"),
        new("/v1/responses/{**catch-all}", "OpenAI Responses 协议"),
        new("/v1/chat/completions/{**catch-all}", "Chat Completions 协议"),
        new("/v1beta/{**catch-all}", "Google Gemini 协议"),
        new("/v1internal/{**catch-all}", "Google 内部协议"),
        new("/v1internal:{method}", "保留冒号形式的 405"),
        new("/backend-api/codex/{**catch-all}", "Codex 协议"),
        new("/" + SpaExtensions.SpaFallbackPattern, "SPA 回落：服务端前缀之外、未命中静态文件的路径交给前端路由"),
    ];

    /// <summary>宿主映射的端点全部满足约定。</summary>
    [Fact]
    public void Mapped_endpoints_are_versioned_or_exempted()
    {
        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints;

        // 防止取错数据源后变成"零个端点、零个问题"的空转通过
        Assert.Contains(endpoints.OfType<RouteEndpoint>(), endpoint => endpoint.RoutePattern.RawText == "/healthz/live");
        Assert.Empty(FindViolations(endpoints, Exemptions));
    }

    /// <summary>默认拒绝：兜底授权策略要求登录，没有声明授权元数据的端点不会被匿名访问。</summary>
    [Fact]
    public async Task Fallback_policy_requires_an_authenticated_user()
    {
        var policy = await factory.Services.GetRequiredService<IAuthorizationPolicyProvider>().GetFallbackPolicyAsync();

        Assert.NotNull(policy);
        Assert.Contains(policy.Requirements, requirement => requirement is DenyAnonymousAuthorizationRequirement);
    }

    /// <summary>未知路径（含带扩展名的路径）也受兜底策略约束：未登录答 401（ASP.NET Core 的设计），登录后答 404。</summary>
    [Theory]
    [InlineData("/api/v1/route-convention-missing")]
    [InlineData("/api/v1/route-convention-missing.json")]
    [InlineData("/route-convention-missing.js")]
    public async Task Unknown_paths_challenge_anonymous_requests_and_answer_404_after_login(string path)
    {
        using var anonymous = factory.CreateClient();
        using var session = await ProjectWebApplicationFactory.SignInAsync(factory);

        using var challenged = await anonymous.GetAsync(path);
        using var notFound = await session.Client.GetAsync(path);

        Assert.Equal(HttpStatusCode.Unauthorized, challenged.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, notFound.StatusCode);
    }

    /// <summary>用错方法或媒体类型：路由的拒绝端点同样受兜底策略约束，未登录答 401，登录后答 405 / 415。</summary>
    /// <remarks>
    /// 同进程托管前端时，GET / HEAD 会选中前端回落所在的方法分支，回落再被服务端前缀排除，结果是 404 而非 405。
    /// 官方把回落限定为 GET / HEAD 时说明只部分解决（.NET 7 破坏性变更 "Fallback file endpoints"），这里记录现状。
    /// </remarks>
    [Fact]
    public async Task Method_and_media_type_mismatches_answer_405_and_415_after_login()
    {
        using var host = factory.WithWebHostBuilder(builder => builder.ConfigureServices(services => services
            .AddControllers().AddApplicationPart(typeof(RouteConventionProbeController).Assembly)));
        using var anonymous = host.CreateClient();
        using var session = await ProjectWebApplicationFactory.SignInAsync(host);

        using var challenged = await anonymous.DeleteAsync("/api/v1/route-convention-probe");
        using var challengedMediaType = await anonymous.PostAsync("/api/v1/route-convention-probe",
            new StringContent("probe", System.Text.Encoding.UTF8, "text/plain"));
        using var wrongMethod = await session.Client.DeleteAsync("/api/v1/route-convention-probe");
        using var wrongGet = await session.Client.GetAsync("/api/v1/route-convention-probe");
        using var wrongMediaType = await session.Client.PostAsync("/api/v1/route-convention-probe",
            new StringContent("probe", System.Text.Encoding.UTF8, "text/plain"));

        Assert.Equal(HttpStatusCode.Unauthorized, challenged.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, challengedMediaType.StatusCode);
        Assert.Equal(HttpStatusCode.MethodNotAllowed, wrongMethod.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, wrongGet.StatusCode);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, wrongMediaType.StatusCode);
    }

    /// <summary>合规、违规与白名单的端点各一：只有不带版本前缀且不在白名单的被报出。</summary>
    [Fact]
    public void Unversioned_routes_outside_the_exemptions_are_reported()
    {
        Endpoint[] endpoints =
        [
            Route("api/v1/orders/{id}"),
            Route("/api/orders"),
            Route("/hubs/orders"),
            Route("/api"),
        ];

        // 整条匹配的豁免只放过它自己："/api" 不能顺带放过 "/api/orders"
        var violation = Assert.Single(FindViolations(endpoints, [new("/hubs/", "夹具：实时连接"), new("/api", "夹具：接口兜底")]));

        Assert.Contains("/api/orders", violation);
    }

    /// <summary>机器端点与内部前缀一一对应：机器端点都在 <c>/internal/v1/</c> 下，内部前缀下也只有机器端点。</summary>
    [Fact]
    public async Task Machine_endpoints_and_the_internal_prefix_match_one_to_one()
    {
        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints;
        var policies = factory.Services.GetRequiredService<IAuthorizationPolicyProvider>();

        // 防空转：Identity 至少映射了二次验证状态这个机器端点
        Assert.NotEmpty(await ClassifyAsync(endpoints, policies.GetPolicyAsync).Where(entry => entry.Machine).ToListAsync());
        Assert.Empty(await FindMachineViolationsAsync(endpoints, policies.GetPolicyAsync));
    }

    /// <summary>逐端点判定：同一路径上一个方法是机器端点、另一个不是时，不是的那个被报出；任何登记了机器 scope 要求的策略都算机器策略。</summary>
    [Fact]
    public async Task Machine_and_internal_mismatches_are_reported_per_endpoint()
    {
        var machine = new AuthorizationPolicyBuilder().AddRequirements(new MachineScopeRequirement("orders-api", new ClaimTypeOptions())).Build();
        var human = new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build();
        Endpoint[] endpoints =
        [
            Route("/internal/v1/orders", "GET", "Orders.Machine"),
            Route("/internal/v1/orders", "POST", "Orders.Human"),
            Route("/api/v1/orders/runtime", "GET", "Orders.Machine"),
            Route("/api/v1/orders", "GET", "Orders.Human"),
        ];

        var violations = await FindMachineViolationsAsync(endpoints,
            name => Task.FromResult<AuthorizationPolicy?>(name == "Orders.Machine" ? machine : human));

        Assert.Equal(["POST /internal/v1/orders", "GET /api/v1/orders/runtime"], violations.Select(v => v.Split(':')[0]));
    }

    private static async Task<List<string>> FindMachineViolationsAsync(
        IEnumerable<Endpoint> endpoints, Func<string, Task<AuthorizationPolicy?>> getPolicy) =>
        await ClassifyAsync(endpoints, getPolicy)
            .Where(entry => entry.Machine != entry.Path.StartsWith("/internal/v1/", StringComparison.OrdinalIgnoreCase))
            .Select(entry => entry.Machine
                ? $"{entry.Method} {entry.Path}: machine endpoint outside /internal/v1/"
                : $"{entry.Method} {entry.Path}: non-machine endpoint under /internal/v1/")
            .ToListAsync();

    private static async IAsyncEnumerable<(string Method, string Path, bool Machine)> ClassifyAsync(
        IEnumerable<Endpoint> endpoints, Func<string, Task<AuthorizationPolicy?>> getPolicy)
    {
        foreach (var endpoint in endpoints.OfType<RouteEndpoint>())
        {
            var machine = false;
            foreach (var data in endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>().Where(data => data.Policy is not null))
            {
                machine |= (await getPolicy(data.Policy!))?.Requirements.OfType<MachineScopeRequirement>().Any() == true;
            }

            var path = "/" + endpoint.RoutePattern.RawText?.TrimStart('/');
            var methods = endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods ?? ["*"];
            foreach (var method in methods)
            {
                yield return (method, path, machine);
            }
        }
    }

    private static RouteEndpoint Route(string pattern, string method, string policy) =>
        new(_ => Task.CompletedTask, RoutePatternFactory.Parse(pattern), order: 0,
            new EndpointMetadataCollection(new AuthorizeAttribute(policy), new HttpMethodMetadata([method])), pattern);

    private static List<string> FindViolations(IEnumerable<Endpoint> endpoints, IReadOnlyList<RouteExemption> exemptions) =>
        endpoints.OfType<RouteEndpoint>()
            .Select(endpoint => "/" + endpoint.RoutePattern.RawText?.TrimStart('/'))
            .Where(path => !path.StartsWith("/api/v1/", StringComparison.Ordinal) &&
                           !path.StartsWith("/internal/v1/", StringComparison.Ordinal))
            .Where(path => !exemptions.Any(exemption => exemption.Covers(path)))
            .Distinct()
            .Select(path => $"{path}: route is not under /api/v1/ or /internal/v1/ and has no exemption")
            .ToList();

    private static RouteEndpoint Route(string pattern) =>
        new(_ => Task.CompletedTask, RoutePatternFactory.Parse(pattern), order: 0, EndpointMetadataCollection.Empty, pattern);

    private sealed record RouteExemption(string Route, string Reason)
    {
        public bool Covers(string path) => Route.EndsWith('/')
            ? path.StartsWith(Route, StringComparison.Ordinal)
            : path == Route;
    }
}

/// <summary>只收 JSON 的匿名写端点，供方法与媒体类型不符的用例匹配。</summary>
[AllowAnonymous]
[ApiController]
[Route("api/v1/route-convention-probe")]
public sealed class RouteConventionProbeController : ControllerBase
{
    /// <summary>只接受 application/json。</summary>
    [HttpPost]
    [Consumes("application/json")]
    public IActionResult Post([FromBody] object body) => NoContent();
}
