using System.Buffers.Text;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AiRelay.Application.Auth.Options;
using AiRelay.Application.Auth.SignIn;
using AiRelay.Application.Settings.Provider;
using AiRelay.Domain.Users.Entities;
using AiRelay.Infrastructure.Persistence;
using Leistd.Security.OneTimeCodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;
using Microsoft.Net.Http.Headers;

namespace AiRelay.IntegrationTests;

/// <summary>认证中心的二次验证：授权端点按 <c>acr_values</c> 分流、二次验证端点与设置页把会话升为多因素、签出的认证声明与机器查询。</summary>
/// <remarks>多因素值取默认配置 <c>mfa</c>。时钟按整秒起步并可拨动：认证时刻按秒精确可比，同一个身份验证器码不会被拒为重用。</remarks>
public sealed class StepUpTests(ProjectWebApplicationFactory factory)
    : AuthorizationTestBase(factory), IClassFixture<ProjectWebApplicationFactory>
{
    private const string Callback = "https://localhost/step-up-test";
    private const string MultiFactor = "&acr_values=mfa";
    private static readonly string ApiScope = new OAuthResourceOptions().Resource;
    private static readonly string Verifier = new('s', 64);

    [Fact]
    public async Task A_fresh_multi_factor_session_gets_tokens_carrying_acr_amr_and_auth_time_and_refresh_keeps_them()
    {
        var (host, clock) = CreateHost();
        using var owned = host;
        var (user, secret) = await CreateFactorUserAsync(host, clock);
        var cookie = await SignInWithAuthenticatorAsync(host, user.Username, secret, clock);
        var session = SessionCookieTickets.Read(host, cookie).Principal;
        Assert.True(MultiFactorClaims.IsPresent(session));
        var authenticatedAt = long.Parse(session.FindFirst("auth_time")!.Value);
        var client = await CreatePublicClientAsync(host);

        // acr_values 按空格分隔，含配置的多因素值即可
        var location = await AuthorizeAsync(host, cookie, AuthorizationUrl(client, "&acr_values=urn%3Aother%20mfa&max_age=600"));

        Assert.StartsWith(Callback, location);
        var tokens = await RedeemAsync(host, client, location);
        AssertMultiFactor(Payload(tokens.GetProperty("access_token").GetString()!), authenticatedAt);
        AssertMultiFactor(Payload(tokens.GetProperty("id_token").GetString()!), authenticatedAt);

        // 刷新保留源凭据的认证时刻与方式，不因换了一枚令牌就显得刚认证过
        clock.Advance(TimeSpan.FromMinutes(1));
        using var exchange = CreateHttpsClient(host);
        using var refreshed = await exchange.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token", ["client_id"] = client,
            ["refresh_token"] = tokens.GetProperty("refresh_token").GetString()!
        }));
        Assert.True(refreshed.IsSuccessStatusCode, await refreshed.Content.ReadAsStringAsync());
        var renewed = await refreshed.Content.ReadFromJsonAsync<JsonElement>();
        AssertMultiFactor(Payload(renewed.GetProperty("access_token").GetString()!), authenticatedAt);
    }

    /// <summary>有第二因子的人：会话不是多因素或超出 max_age 时只要第二因子，不要求重新登录；prompt=login 与 max_age=0 照旧重新登录。</summary>
    [Fact]
    public async Task Requiring_multi_factor_sends_a_single_factor_or_stale_session_to_step_up_and_keeps_reauthentication_as_is()
    {
        var (host, clock) = CreateHost();
        using var owned = host;
        var (user, secret) = await CreateFactorUserAsync(host, clock);
        var cookie = await SignInWithAuthenticatorAsync(host, user.Username, secret, clock);
        var client = await CreatePublicClientAsync(host);

        // 记住设备那样的单因素会话（改写同一个会话票据）
        SessionCookieTickets.Change(host, cookie, identity =>
        {
            foreach (var claim in identity.FindAll(MultiFactorClaims.AuthenticationMethodsClaimType).ToArray()) identity.RemoveClaim(claim);
        });
        var stepUp = await AuthorizeAsync(host, cookie, AuthorizationUrl(client, MultiFactor));
        Assert.StartsWith("/auth/step-up?returnUrl=", stepUp);
        var returnUrl = ReturnUrl(stepUp);
        Assert.StartsWith("/connect/authorize?", returnUrl);
        Assert.Contains("request_uri=", returnUrl);
        Assert.Contains("error=interaction_required",
            await AuthorizeAsync(host, cookie, AuthorizationUrl(client, MultiFactor + "&prompt=none")));
        AssertReauthentication(await AuthorizeAsync(host, cookie, AuthorizationUrl(client, MultiFactor + "&prompt=login")));
        // 不要求多因素的请求照常签发
        Assert.StartsWith(Callback, await AuthorizeAsync(host, cookie, AuthorizationUrl(client, "")));

        // 多因素但很久以前认证：正数 max_age 超期时，要求多因素的只要第二因子，其余照旧重新登录
        SessionCookieTickets.Change(host, cookie, identity =>
        {
            identity.AddClaim(MultiFactorClaims.Create());
            SessionCookieTickets.SetAuthenticationTime(identity, clock.GetUtcNow().AddMinutes(-10));
        });
        Assert.StartsWith("/auth/step-up?returnUrl=", await AuthorizeAsync(host, cookie, AuthorizationUrl(client, MultiFactor + "&max_age=60")));
        AssertReauthentication(await AuthorizeAsync(host, cookie, AuthorizationUrl(client, "&max_age=60")));
        AssertReauthentication(await AuthorizeAsync(host, cookie, AuthorizationUrl(client, MultiFactor + "&max_age=0")));
        Assert.StartsWith(Callback, await AuthorizeAsync(host, cookie, AuthorizationUrl(client, MultiFactor + "&max_age=900")));

        // 没有会话：静默请求照旧 login_required，交互请求去登录
        Assert.Contains("error=login_required", await AuthorizeAsync(host, null, AuthorizationUrl(client, MultiFactor + "&prompt=none")));
        Assert.StartsWith("/auth/login?returnUrl=", await AuthorizeAsync(host, null, AuthorizationUrl(client, MultiFactor)));
    }

    /// <summary>二次验证只收第二因子，输错计入登录失败、通过后清零；通过后在同一会话上升为多因素、认证时刻为此刻，回到授权请求直接签发。</summary>
    [Fact]
    public async Task Step_up_counts_failures_and_reissues_the_same_session_as_multi_factor_and_fresh()
    {
        var (host, clock) = CreateHost();
        using var owned = host;
        var (user, secret) = await CreateFactorUserAsync(host, clock);
        var cookie = await SignInWithAuthenticatorAsync(host, user.Username, secret, clock);
        var sessionId = SessionCookieTickets.Read(host, cookie).Principal.FindFirst("sid")!.Value;
        SessionCookieTickets.Change(host, cookie, identity =>
        {
            foreach (var claim in identity.FindAll(MultiFactorClaims.AuthenticationMethodsClaimType).ToArray()) identity.RemoveClaim(claim);
            SessionCookieTickets.SetAuthenticationTime(identity, clock.GetUtcNow().AddHours(-1));
        });
        var client = await CreatePublicClientAsync(host);
        var returnUrl = ReturnUrl(await AuthorizeAsync(host, cookie, AuthorizationUrl(client, MultiFactor + "&max_age=300")));
        using var browser = ProjectWebApplicationFactory.CreateProjectClient(host);
        browser.DefaultRequestHeaders.Add("Cookie", cookie);

        var methods = await browser.GetFromJsonAsync<JsonElement>("/api/v1/auth/step-up");
        Assert.Equal("authenticator", methods.GetProperty("defaultTwoFactorMethod").GetString());

        using (var wrong = await browser.PostAsJsonAsync("/api/v1/auth/step-up",
                   new { Code = Totp.ComputeCode(Totp.ParseSecret(secret)!, Totp.TimeStepAt(clock.GetUtcNow().AddHours(1))) }))
        {
            Assert.Equal(HttpStatusCode.BadRequest, wrong.StatusCode);
            Assert.Equal("Auth:TwoFactorCodeInvalid", await ErrorCodeAsync(wrong));
        }
        Assert.Equal(1, await AccessFailedCountAsync(host, user.Id));
        Assert.False(MultiFactorClaims.IsPresent(SessionCookieTickets.Read(host, cookie).Principal));

        using (var passed = await browser.PostAsJsonAsync("/api/v1/auth/step-up", new { Code = Code(secret, clock) }))
            Assert.Equal(HttpStatusCode.NoContent, passed.StatusCode);

        // 通过与登录成功一样清零失败次数
        Assert.Equal(0, await AccessFailedCountAsync(host, user.Id));
        var session = SessionCookieTickets.Read(host, cookie).Principal;
        Assert.True(MultiFactorClaims.IsPresent(session));
        Assert.Equal(clock.GetUtcNow().ToUnixTimeSeconds(), long.Parse(session.FindFirst("auth_time")!.Value));
        Assert.Equal(sessionId, session.FindFirst("sid")!.Value);
        using var resumed = await Browser(host, cookie).GetAsync(returnUrl);
        Assert.StartsWith(Callback, resumed.Headers.Location!.OriginalString);
        Assert.Contains("code=", resumed.Headers.Location.Query);
    }

    /// <summary>
    /// 没有第二因子：去设置页登记，登记成功后当前会话升为多因素，回到授权请求直接签发。
    /// 访问令牌带签发此刻的二次验证状态（资源服务据此本地判定）：登记前无因子，之后签发的令牌有因子；id_token 不带。
    /// </summary>
    [Fact]
    public async Task Without_a_second_factor_the_session_registers_one_and_returns_as_multi_factor()
    {
        var (host, clock) = CreateHost();
        using var owned = host;
        var user = await CreatePasswordUserAsync(host);
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, user.Username, TestPassword);
        var client = await CreatePublicClientAsync(host);

        // 不要求多因素：照常签发，访问令牌带认证时刻、没有 acr 与 amr
        var plain = await RedeemAsync(host, client, await AuthorizeAsync(host, session.Cookie, AuthorizationUrl(client, "")));
        var access = Payload(plain.GetProperty("access_token").GetString()!);
        Assert.Equal(JsonValueKind.Number, access.GetProperty("auth_time").ValueKind);
        Assert.False(access.TryGetProperty("acr", out _));
        Assert.False(access.TryGetProperty("amr", out _));
        AssertStepUpState(access, hasSecondFactor: false, enabled: true, maxAgeSeconds: 300);
        var idToken = Payload(plain.GetProperty("id_token").GetString()!);
        Assert.All(new[] { "has_second_factor", "step_up_enabled", "step_up_max_age" }, name => Assert.False(idToken.TryGetProperty(name, out _)));

        Assert.Contains("error=interaction_required",
            await AuthorizeAsync(host, session.Cookie, AuthorizationUrl(client, MultiFactor + "&prompt=none")));
        var setup = await AuthorizeAsync(host, session.Cookie, AuthorizationUrl(client, MultiFactor));
        Assert.StartsWith("/auth/two-factor-setup?returnUrl=", setup);

        await EnableAuthenticatorAsync(session.Client, clock);

        Assert.True(MultiFactorClaims.IsPresent(SessionCookieTickets.Read(host, session.Cookie).Principal));
        using var resumed = await Browser(host, session.Cookie).GetAsync(ReturnUrl(setup));
        Assert.StartsWith(Callback, resumed.Headers.Location!.OriginalString);
        var tokens = await RedeemAsync(host, client, resumed.Headers.Location.AbsoluteUri);
        var multiFactor = Payload(tokens.GetProperty("access_token").GetString()!);
        Assert.Equal("mfa", multiFactor.GetProperty("acr").GetString());
        AssertStepUpState(multiFactor, hasSecondFactor: true, enabled: true, maxAgeSeconds: 300);
    }

    /// <summary>刷新按此刻重算二次验证状态：改了租户策略，下一枚令牌即带新的开关与有效期，认证事件（auth_time）沿用。</summary>
    [Fact]
    public async Task Refreshing_reissues_the_step_up_state_as_of_now()
    {
        var (host, _) = CreateHost();
        using var owned = host;
        var user = await CreatePasswordUserAsync(host);
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, user.Username, TestPassword);
        var client = await CreatePublicClientAsync(host);
        var issued = await RedeemAsync(host, client, await AuthorizeAsync(host, session.Cookie, AuthorizationUrl(client, "")));
        var first = Payload(issued.GetProperty("access_token").GetString()!);
        AssertStepUpState(first, hasSecondFactor: false, enabled: true, maxAgeSeconds: 300);

        await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationEnabled, "false");
        await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationWindowMinutes, "2");
        try
        {
            using var http = CreateHttpsClient(host);
            using var refreshed = await http.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "refresh_token", ["client_id"] = client,
                ["refresh_token"] = issued.GetProperty("refresh_token").GetString()!
            }));
            Assert.True(refreshed.IsSuccessStatusCode, await refreshed.Content.ReadAsStringAsync());
            var access = Payload((await refreshed.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("access_token").GetString()!);
            AssertStepUpState(access, hasSecondFactor: false, enabled: false, maxAgeSeconds: 120);
            Assert.Equal(first.GetProperty("auth_time").GetInt64(), access.GetProperty("auth_time").GetInt64());
        }
        finally
        {
            await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationEnabled, null);
            await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationWindowMinutes, null);
        }
    }

    private static void AssertStepUpState(JsonElement access, bool hasSecondFactor, bool enabled, long maxAgeSeconds)
    {
        Assert.Equal(hasSecondFactor, access.GetProperty("has_second_factor").GetBoolean());
        Assert.Equal(enabled, access.GetProperty("step_up_enabled").GetBoolean());
        Assert.Equal(maxAgeSeconds, access.GetProperty("step_up_max_age").GetInt64());
    }

    /// <summary>开着第二步、此刻却用不了（只开了邮箱验证码而发码不可用）：不进登记、不豁免，二次验证按登录的原因拒绝。</summary>
    [Fact]
    public async Task A_second_factor_that_cannot_be_used_now_is_refused_like_sign_in_and_not_exempted()
    {
        var (baseHost, _) = CreateHost();
        using var ownedBase = baseHost;
        using var host = baseHost.WithWebHostBuilder(builder => builder.ConfigureAppConfiguration((_, configuration) =>
            configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Leistd:Security:VerificationCodes:Key"] = ""
            })));
        var user = await CreatePasswordUserAsync(host);
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, user.Username, TestPassword);
        await using (var scope = host.Services.CreateAsyncScope())
        {
            // 登录之后再开：开着它登录本身就会被拒。直接写字段，不轮换安全版本
            var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
            var entity = await db.Set<User>().SingleAsync(u => u.Id == user.Id);
            if (!entity.EmailConfirmed) entity.ConfirmEmail();
            db.Entry(entity).Property(u => u.EmailTwoFactorEnabled).CurrentValue = true;
            await db.SaveChangesAsync();
        }
        await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.AllowEmailTwoFactor, "true");
        try
        {
            var client = await CreatePublicClientAsync(host);

            Assert.StartsWith("/auth/step-up?returnUrl=", await AuthorizeAsync(host, session.Cookie, AuthorizationUrl(client, MultiFactor)));
            using var refused = await session.Client.GetAsync("/api/v1/auth/step-up");
            Assert.Equal("Auth:EmailVerificationUnavailable", await ErrorCodeAsync(refused));
            // 开着却此刻用不了的因子算"有因子"：签进令牌的状态与授权端点的分流同一口径
            var plain = await RedeemAsync(host, client, await AuthorizeAsync(host, session.Cookie, AuthorizationUrl(client, "")));
            Assert.True(Payload(plain.GetProperty("access_token").GetString()!).GetProperty("has_second_factor").GetBoolean());
        }
        finally
        {
            await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.AllowEmailTwoFactor, null);
        }
    }

    private static void AssertMultiFactor(JsonElement payload, long authenticatedAt)
    {
        Assert.Equal("mfa", payload.GetProperty("acr").GetString());
        Assert.Equal(JsonValueKind.Array, payload.GetProperty("amr").ValueKind);
        Assert.Equal(["mfa"], payload.GetProperty("amr").EnumerateArray().Select(value => value.GetString()));
        Assert.Equal(JsonValueKind.Number, payload.GetProperty("auth_time").ValueKind);
        Assert.Equal(authenticatedAt, payload.GetProperty("auth_time").GetInt64());
    }

    private static void AssertReauthentication(string location)
    {
        Assert.StartsWith("/auth/login?returnUrl=", location);
        Assert.EndsWith("&reauthenticate=true", location);
    }

    private (WebApplicationFactory<Program> Host, FakeTimeProvider Clock) CreateHost()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
        var host = Factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(clock);
        }));
        return (host, clock);
    }

    private static async Task<Application.Users.Dtos.UserManagementOutputDto> CreatePasswordUserAsync(WebApplicationFactory<Program> host)
    {
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        return await CreateUserAsync(admin.Client);
    }

    // 建用户并在口令会话里启用身份验证器
    private static async Task<(Application.Users.Dtos.UserManagementOutputDto Account, string Secret)> CreateFactorUserAsync(
        WebApplicationFactory<Program> host, FakeTimeProvider clock)
    {
        var user = await CreatePasswordUserAsync(host);
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, user.Username, TestPassword);
        return (user, await EnableAuthenticatorAsync(session.Client, clock));
    }

    // 启用身份验证器，返回密钥；之后拨到下一个码，同一个码不会被拒为重用
    private static async Task<string> EnableAuthenticatorAsync(HttpClient client, FakeTimeProvider clock)
    {
        using var setup = await client.PostAsJsonAsync("/api/v1/auth/me/two-factor/setup", new { });
        Assert.Equal(HttpStatusCode.OK, setup.StatusCode);
        using var body = JsonDocument.Parse(await setup.Content.ReadAsStringAsync());
        var secret = body.RootElement.GetProperty("secret").GetString()!;
        using var enable = await client.PostAsJsonAsync("/api/v1/auth/me/two-factor/enable",
            new { SetupId = body.RootElement.GetProperty("setupId").GetGuid(), Code = Code(secret, clock) });
        Assert.Equal(HttpStatusCode.OK, enable.StatusCode);
        clock.Advance(TimeSpan.FromSeconds(30));
        return secret;
    }

    // 口令加身份验证器登录，返回会话 Cookie（name=value）
    private static async Task<string> SignInWithAuthenticatorAsync(
        WebApplicationFactory<Program> host, string username, string secret, FakeTimeProvider clock)
    {
        using var client = ProjectWebApplicationFactory.CreateProjectClient(host);
        using var first = await client.PostAsJsonAsync("/api/v1/auth/session-login", new { UsernameOrEmail = username, Password = TestPassword });
        Assert.True((await first.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("requiresTwoFactor").GetBoolean());
        client.DefaultRequestHeaders.Add("Cookie",
            string.Join("; ", first.Headers.GetValues("Set-Cookie").Select(value => value.Split(';', 2)[0])));
        using var second = await client.PostAsJsonAsync("/api/v1/auth/two-factor", new { Code = Code(secret, clock) });
        Assert.Equal(HttpStatusCode.NoContent, second.StatusCode);
        clock.Advance(TimeSpan.FromSeconds(30));
        var auth = SetCookieHeaderValue.ParseList(second.Headers.GetValues("Set-Cookie").ToList())
            .Single(cookie => cookie.Name.Value!.EndsWith(".Auth", StringComparison.Ordinal));
        return $"{auth.Name}={auth.Value}";
    }

    private static string Code(string secret, FakeTimeProvider clock) =>
        Totp.ComputeCode(Totp.ParseSecret(secret)!, Totp.TimeStepAt(clock.GetUtcNow()));

    private static async Task<string> CreatePublicClientAsync(WebApplicationFactory<Program> host)
    {
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var id = $"stepup-{Guid.NewGuid():N}";
        using var response = await admin.Client.PostAsJsonAsync("/api/v1/open-applications", new
        {
            sessionBound = false,
            displayName = "Step-up probe",
            clientId = id, applicationType = "web", clientType = "public", redirectUris = new[] { Callback },
            permissions = new[] { "ept:authorization", "ept:token", "gt:authorization_code", "gt:refresh_token", "rst:code", "scp:openid", "scp:offline_access", $"scp:{ApiScope}" },
            requirements = new[] { "ft:pkce" }
        });
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        return id;
    }

    private static string AuthorizationUrl(string client, string parameters) =>
        $"/connect/authorize?client_id={client}&redirect_uri={Uri.EscapeDataString(Callback)}&response_type=code" +
        $"&scope=openid%20offline_access%20{ApiScope}&code_challenge={Base64Url.EncodeToString(SHA256.HashData(Encoding.ASCII.GetBytes(Verifier)))}" +
        $"&code_challenge_method=S256{parameters}";

    private static HttpClient Browser(WebApplicationFactory<Program> host, string? cookie)
    {
        var browser = CreateHttpsClient(host);
        if (cookie is not null) browser.DefaultRequestHeaders.Add("Cookie", cookie);
        return browser;
    }

    // 授权端点的去向（先跟随请求缓存的那一跳）
    private static async Task<string> AuthorizeAsync(WebApplicationFactory<Program> host, string? cookie, string url)
    {
        using var browser = Browser(host, cookie);
        using var response = await browser.GetCachedAsync(url);
        Assert.True(response.StatusCode == HttpStatusCode.Found, await response.Content.ReadAsStringAsync());
        return response.Headers.Location!.OriginalString;
    }

    private static string ReturnUrl(string location) =>
        QueryHelpers.ParseQuery(new Uri(new Uri("https://localhost"), location).Query)["returnUrl"].ToString();

    private static async Task<JsonElement> RedeemAsync(WebApplicationFactory<Program> host, string clientId, string location)
    {
        var code = QueryHelpers.ParseQuery(new Uri(location).Query)["code"].ToString();
        using var client = CreateHttpsClient(host);
        using var issued = await client.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code", ["client_id"] = clientId, ["code"] = code,
            ["redirect_uri"] = Callback, ["code_verifier"] = Verifier
        }));
        Assert.True(issued.IsSuccessStatusCode, await issued.Content.ReadAsStringAsync());
        return await issued.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static JsonElement Payload(string jwt)
    {
        using var document = JsonDocument.Parse(Base64Url.DecodeFromChars(jwt.Split('.')[1]));
        return document.RootElement.Clone();
    }

    private static async Task<int> AccessFailedCountAsync(WebApplicationFactory<Program> host, Guid userId)
    {
        await using var scope = host.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
        return (await db.Users.AsNoTracking().SingleAsync(u => u.Id == userId)).Lockout.AccessFailedCount;
    }

    private static async Task<string?> ErrorCodeAsync(HttpResponseMessage response)
    {
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
    }
}
