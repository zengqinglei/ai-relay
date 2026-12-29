using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using System.Net.Http.Json;
using AiRelay.Application.Auth.Options;
using AiRelay.Application.Initialization;
using AiRelay.Application.OpenApplications.Dtos;
using OpenIddict.Abstractions;
using OpenIddict.Server;

namespace AiRelay.IntegrationTests;

public sealed class AuthenticationModeTests(ProjectWebApplicationFactory factory)
    : IClassFixture<ProjectWebApplicationFactory>
{
    [Fact]
    public void Identity_access_tokens_expire_after_ten_minutes()
    {
        var options = factory.Services
            .GetRequiredService<IOptionsMonitor<OpenIddictServerOptions>>()
            .CurrentValue;

        Assert.Equal(TimeSpan.FromMinutes(10), options.AccessTokenLifetime);
    }

    // 服务 API 以库为准：不在配置里的 scope 行（界面登记的服务 API）重启后仍在
    [Fact]
    public async Task Initialization_keeps_scopes_outside_the_configuration()
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var scopeManager = scope.ServiceProvider.GetRequiredService<IOpenIddictScopeManager>();
        var name = $"registered-{Guid.NewGuid():N}";
        await scopeManager.CreateAsync(new OpenIddictScopeDescriptor { Name = name });

        await scope.ServiceProvider.GetRequiredService<ISystemInitializer>().InitializeAsync();

        Assert.NotNull(await scopeManager.FindByNameAsync(name));
    }

    [Fact]
    public async Task Identity_registers_and_publishes_its_service_scope()
    {
        using var admin = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        await using var scope = factory.Services.CreateAsyncScope();
        var scopeManager = scope.ServiceProvider.GetRequiredService<IOpenIddictScopeManager>();
        var resource = scope.ServiceProvider.GetRequiredService<IOptions<OAuthResourceOptions>>().Value.Resource;

        var available = await admin.Client.GetFromJsonAsync<OpenApplicationScopeOutputDto[]>("/api/v1/open-applications/scopes");
        Assert.NotNull(available);
        Assert.Contains(available, option => option.Name == resource && option.Audience == resource);
        Assert.NotNull(await scopeManager.FindByNameAsync(resource));
    }
}
