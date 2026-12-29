using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AiRelay.Application.Permissions.Provider;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.Errors;
using AiRelay.Domain.Shared.OAuth.Authorize;
using AiRelay.Domain.Shared.OAuth.Authorize.ValueObjects;
using AiRelay.Infrastructure;
using AiRelay.Infrastructure.Persistence;
using AiRelay.Infrastructure.Shared.OAuth.Authorize;
using AiRelay.IntegrationTests.ProxyContracts;
using Leistd.Authorization.Constants;
using Leistd.ExceptionHandling;
using Leistd.Timing;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace AiRelay.IntegrationTests;

public sealed class ProviderOAuthSessionTests(ProjectWebApplicationFactory factory)
    : AuthorizationTestBase(factory), IClassFixture<ProjectWebApplicationFactory>
{
    private const string Accounts = "/api/v1/account-tokens";
    private const string Authorize = Accounts + "/oauth-url?provider=Claude";

    [Fact]
    public async Task Authorization_requires_the_matching_action_and_a_failed_exchange_consumes_the_session()
    {
        var upstream = new UnavailableProvider();
        using var host = Factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            services.AddKeyedSingleton<IOAuthProvider>(Provider.Claude, upstream)));
        using var admin = await ProjectWebApplicationFactory.SignInAsync(host);
        var creator = await CreateUserAsync(admin.Client);
        var editor = await CreateUserAsync(admin.Client);
        await GrantAsync(PermissionGrantProviderNames.User, creator.Id,
            PermissionConstant.AccountTokens.Default, PermissionConstant.AccountTokens.Create);
        await GrantAsync(PermissionGrantProviderNames.User, editor.Id,
            PermissionConstant.AccountTokens.Default, PermissionConstant.AccountTokens.Update);
        using var create = await ProjectWebApplicationFactory.LoginAsync(host, creator.Username, TestPassword);
        using var update = await ProjectWebApplicationFactory.LoginAsync(host, editor.Username, TestPassword);
        await using var scope = host.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var first = new AccountToken(Provider.Claude, AuthMethod.OAuth, "first", 1);
        var other = new AccountToken(Provider.Claude, AuthMethod.OAuth, "other", 1);
        db.AddRange(first, other);
        await db.SaveChangesAsync();

        var renew = $"{Authorize}&accountId={first.Id}";
        using var cannotCreate = await update.Client.GetAsync(Authorize);
        using var cannotRenew = await create.Client.GetAsync(renew);
        Assert.Equal(HttpStatusCode.Forbidden, cannotCreate.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, cannotRenew.StatusCode);
        var creation = await create.Client.GetFromJsonAsync<JsonElement>(Authorize);
        var renewal = await update.Client.GetFromJsonAsync<JsonElement>(renew);
        Assert.Equal(["authUrl", "sessionId"], renewal.EnumerateObject().Select(p => p.Name).Order().ToArray());
        var input = new { authCode = Guid.NewGuid().ToString("N"), sessionId = renewal.GetProperty("sessionId").GetString() };
        var path = $"{Accounts}/{first.Id}";
        await AssertInvalidAsync(await admin.Client.PutAsJsonAsync(path, input));
        await AssertInvalidAsync(await update.Client.PutAsJsonAsync($"{Accounts}/{other.Id}", input));
        await AssertInvalidAsync(await update.Client.PutAsJsonAsync(path,
            new { input.authCode, sessionId = creation.GetProperty("sessionId").GetString() }));
        Assert.Equal(0, upstream.Exchanges);

        using var failed = await update.Client.PutAsJsonAsync(path, input);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, failed.StatusCode);
        await AssertInvalidAsync(await update.Client.PutAsJsonAsync(path, input));
        Assert.Equal(1, upstream.Exchanges);
    }

    private static async Task AssertInvalidAsync(HttpResponseMessage response)
    {
        using (response)
        {
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            var body = await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(RelayErrorCodes.InvalidRequest, body.GetProperty("code").GetString());
        }
    }

    [Fact]
    public async Task Local_session_expires_at_thirty_minutes_and_is_claimed_once()
    {
        var clock = new SessionClock();
        await using var provider = BuildProvider(clock, null);
        await AssertIsolatedAsync(provider, provider, clock);
    }

    [RedisContractTheory]
    [InlineData(Provider.Gemini)]
    [InlineData(Provider.OpenAI)]
    public async Task Redis_session_is_claimed_only_once_across_two_hosts(Provider vendor)
    {
        var clock = new SessionClock();
        var connection = $"127.0.0.1:{int.Parse(Environment.GetEnvironmentVariable(RedisRelayFixture.RedisPort)!)}";
        await using var first = BuildProvider(clock, connection);
        await using var second = BuildProvider(clock, connection);
        await AssertIsolatedAsync(first, second, clock, vendor);
    }

    private static ServiceProvider BuildProvider(SessionClock clock, string? connection)
    {
        var configuration = new ConfigurationManager { ["ConnectionStrings:Redis"] = connection };
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddSingleton<IClock>(clock);
        services.AddAiRelayCacheAndLock(configuration);
        services.AddTransient<IOAuthSessionManager, OAuthSessionManager>();
        return services.BuildServiceProvider();
    }

    private static async Task AssertIsolatedAsync(IServiceProvider first, IServiceProvider second, SessionClock clock,
        Provider vendor = Provider.Gemini)
    {
        var owner = new OAuthSessionScope(Guid.NewGuid(), vendor, Guid.NewGuid());
        var writer = first.GetRequiredService<IOAuthSessionManager>();
        var peer = second.GetRequiredService<IOAuthSessionManager>();
        var session = new OAuthSession { State = Guid.NewGuid().ToString("N"), CodeVerifier = Guid.NewGuid().ToString("N") };
        var id = await writer.CreateSessionAsync(owner, session);
        Assert.Null(await peer.GetAndRemoveSessionAsync(owner with { UserId = Guid.NewGuid() }, id));
        Assert.Null(await peer.GetAndRemoveSessionAsync(owner with { Provider = Provider.Claude }, id));
        Assert.Null(await peer.GetAndRemoveSessionAsync(owner with { AccountId = null }, id));
        Assert.Null(await peer.GetAndRemoveSessionAsync(owner with { AccountId = Guid.NewGuid() }, id));

        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var claims = Enumerable.Range(0, 8).Select(async index =>
        {
            await gate.Task;
            return await (index % 2 == 0 ? writer : peer).GetAndRemoveSessionAsync(owner, id) != null;
        }).ToArray();
        gate.SetResult();
        Assert.Single(await Task.WhenAll(claims), claimed => claimed);

        var expired = await writer.CreateSessionAsync(owner, session);
        clock.Now = clock.Now.AddMinutes(30);
        Assert.Null(await peer.GetAndRemoveSessionAsync(owner, expired));
    }

    private sealed class SessionClock : IClock
    {
        public DateTime Now { get; set; } = DateTime.UtcNow;
        public DateTime Normalize(DateTime dateTime) => dateTime.ToUniversalTime();
    }

    private sealed class UnavailableProvider : IOAuthProvider
    {
        public int Exchanges { get; private set; }

        public string GetAuthorizationUrl(Provider provider, string state, string codeChallenge) => "https://provider.example.test";
        public string GetAuthorizationUrl(string redirectUri, string state) => throw new NotSupportedException();

        public Task<OAuthTokenInfo> ExchangeCodeForTokenAsync(string code, string? redirectUri = null,
            string? codeVerifier = null, Provider? provider = null, CancellationToken cancellationToken = default)
        {
            Exchanges++;
            throw new BusinessException(RelayErrorCodes.Unavailable, "Exchange failed.");
        }

        public Task<ExternalUserInfo> GetUserInfoAsync(string accessToken, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<OAuthTokenInfo> RefreshTokenAsync(string refreshToken, Provider provider, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }
}
