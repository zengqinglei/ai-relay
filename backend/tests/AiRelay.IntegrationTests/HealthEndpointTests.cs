using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Options;

namespace AiRelay.IntegrationTests;

public sealed class HealthEndpointTests(ProjectWebApplicationFactory factory)
    : IClassFixture<ProjectWebApplicationFactory>
{
    [Fact]
    public async Task Live_and_ready_endpoints_should_be_available()
    {
        using var client = factory.CreateProjectClient();
        var live = await client.GetAsync("/healthz/live");
        var ready = await client.GetAsync("/healthz/ready");

        Assert.Equal(HttpStatusCode.OK, live.StatusCode);
        Assert.Equal(HttpStatusCode.OK, ready.StatusCode);
    }

    // 启动时宿主设置没应用上（如服务凭据只在设置里）不阻断启动，靠就绪检查挡住流量
    [Fact]
    public void Host_settings_should_gate_readiness()
    {
        var options = factory.Services.GetRequiredService<IOptions<HealthCheckServiceOptions>>().Value;

        Assert.Contains("ready", Assert.Single(options.Registrations, check => check.Name == "host-settings").Tags);
    }

    [Fact]
    public async Task Readiness_dependency_failure_must_not_fail_liveness()
    {
        using var host = factory.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddHealthChecks().AddCheck(
                    "readiness-dependency-test",
                    () => HealthCheckResult.Unhealthy(),
                    tags: ["ready"])));
        using var client = ProjectWebApplicationFactory.CreateProjectClient(host);

        var live = await client.GetAsync("/healthz/live");
        var ready = await client.GetAsync("/healthz/ready");

        Assert.Equal(HttpStatusCode.OK, live.StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, ready.StatusCode);
    }
}
