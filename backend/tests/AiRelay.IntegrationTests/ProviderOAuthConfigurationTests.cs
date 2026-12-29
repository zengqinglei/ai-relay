using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AiRelay.Domain.ProviderAccounts.DomainServices;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.Errors;
using AiRelay.Domain.Shared.OAuth.Authorize;
using AiRelay.Infrastructure.Persistence;
using AiRelay.Infrastructure.Shared.OAuth.Authorize;
using AiRelay.Infrastructure.Shared.OAuth.Google;
using Leistd.ExceptionHandling;
using Leistd.UnitOfWork;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace AiRelay.IntegrationTests;

public sealed class ProviderOAuthConfigurationTests(ProjectWebApplicationFactory factory)
    : IClassFixture<ProjectWebApplicationFactory>
{
    [Theory]
    [InlineData(Provider.Gemini)]
    [InlineData(Provider.Antigravity)]
    public async Task Missing_client_configuration_blocks_exchange_without_changing_the_account_and_recovers_on_reload(Provider provider)
    {
        using var upstream = new TokenEndpoint();
        using var host = factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            services.AddKeyedTransient<IOAuthProvider>(provider,
                (sp, _) => ActivatorUtilities.CreateInstance<GoogleOAuthProvider>(sp, upstream))));
        using var admin = await ProjectWebApplicationFactory.SignInAsync(host);
        await using var scope = host.Services.CreateAsyncScope();
        var services = scope.ServiceProvider;
        var settings = services.GetRequiredService<IOptionsMonitorCache<ProviderOAuthOptions>>();
        ReplaceSettings(new ProviderOAuthOptions());
        var url = $"/api/v1/account-tokens/oauth-url?provider={provider}";
        using var denied = await admin.Client.GetAsync(url);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, denied.StatusCode);
        var problem = await denied.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(RelayErrorCodes.ProviderOAuthConfiguration, problem.GetProperty("code").GetString());

        using var unit = services.GetRequiredService<IUnitOfWorkManager>().Begin(requiresNew: true);
        var db = await services.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var account = new AccountToken(provider, AuthMethod.OAuth, Guid.NewGuid().ToString("N"), 1,
            accessToken: Guid.NewGuid().ToString("N"), refreshToken: Guid.NewGuid().ToString("N"));
        db.Add(account);
        await db.SaveChangesAsync();
        var startup = services.GetRequiredService<ProviderOAuthStartupCheck>();
        await startup.CheckAsync(CancellationToken.None);
        Assert.Contains(services.GetFakeLogCollector().GetSnapshot(), record =>
            record.Level == LogLevel.Warning && record.Message.Contains($"ProviderOAuth:{provider}Secret", StringComparison.Ordinal));
        var initial = account.Status;
        var domain = services.GetRequiredService<AccountTokenDomainService>();
        var missing = await Assert.ThrowsAsync<BusinessException>(() => domain.RefreshTokenIfNeededAsync(account));
        Assert.Equal(RelayErrorCodes.ProviderOAuthConfiguration, missing.Code);
        var oauth = services.GetRequiredKeyedService<IOAuthProvider>(provider);
        var exchange = await Assert.ThrowsAsync<BusinessException>(() =>
            oauth.ExchangeCodeForTokenAsync(Guid.NewGuid().ToString("N"), provider: provider));
        Assert.Equal(RelayErrorCodes.ProviderOAuthConfiguration, exchange.Code);
        Assert.Equal(0, upstream.Calls);
        Assert.Equal(initial, account.Status);
        Assert.Equal(EntityState.Unchanged, db.Entry(account).State);

        ReplaceSettings(new ProviderOAuthOptions
        {
            GeminiSecret = Guid.NewGuid().ToString("N"),
            AntigravitySecret = Guid.NewGuid().ToString("N")
        });
        using var issued = await admin.Client.GetAsync(url);
        Assert.Equal(HttpStatusCode.OK, issued.StatusCode);
        var rejected = await Assert.ThrowsAsync<BusinessException>(() => domain.RefreshTokenIfNeededAsync(account));
        Assert.Equal(RelayErrorCodes.ProviderOAuthConfiguration, rejected.Code);
        Assert.Equal(initial, account.Status);
        Assert.Equal(EntityState.Unchanged, db.Entry(account).State);

        await db.Entry(account).ReloadAsync();
        Assert.Equal(initial, account.Status);
        upstream.Accept = true;
        await domain.RefreshTokenIfNeededAsync(account);
        await db.SaveChangesAsync();
        await db.Entry(account).ReloadAsync();
        Assert.Equal(2, upstream.Calls);
        Assert.Equal(initial, account.Status);
        Assert.False(account.IsNeedRefreshToken());
        await unit.CompleteAsync();

        void ReplaceSettings(ProviderOAuthOptions replacement)
        {
            settings.TryRemove(Options.DefaultName);
            Assert.True(settings.TryAdd(Options.DefaultName, replacement));
        }
    }

    private sealed class TokenEndpoint : HttpMessageHandler, IHttpClientFactory
    {
        public int Calls { get; private set; }
        public bool Accept { get; set; }
        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Calls++;
            return Task.FromResult(Accept
                ? new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new { access_token = Guid.NewGuid().ToString("N"), expires_in = 3600 })
                }
                : new HttpResponseMessage(HttpStatusCode.BadRequest)
                {
                    Content = JsonContent.Create(new { error = "invalid_client" })
                });
        }
    }
}
