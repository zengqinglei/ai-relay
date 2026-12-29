using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Buffers.Text;
using System.Security.Claims;
using System.Text.Json;
using AiRelay.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.Authentication;
using System.Net.Http.Json;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.Auth.Options;
using Leistd.BackgroundJobs.Recurring;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using OpenIddict.Abstractions;
using Leistd.Security.OpenIddict.Server.Pruning;
using OpenIddict.Core;
using OpenIddict.Server;
using OpenIddict.EntityFrameworkCore;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace AiRelay.IntegrationTests;

public sealed class OpenIddictLifecycleTests(ProjectWebApplicationFactory factory) : IClassFixture<ProjectWebApplicationFactory>
{
    private const string Callback = "https://localhost/oidc-test";

    private async Task<string> CreatePublicClientAsync(HttpClient admin, string? homeUrl = null)
    {
        var id = $"prompt-{Guid.NewGuid():N}";
        var response = await admin.PostAsJsonAsync("/api/v1/open-applications", new
        {
            sessionBound = false,
            displayName = "Example application",
            homeUrl,
            clientId = id, applicationType = "web", clientType = "public", redirectUris = new[] { Callback },
            permissions = new[] { "ept:authorization", "ept:token", "gt:authorization_code", "gt:refresh_token", "rst:code", "scp:openid", "scp:email", $"scp:{new OAuthResourceOptions().Resource}" },
            requirements = new[] { "ft:pkce" }
        });
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        var output = await response.Content.ReadFromJsonAsync<OpenApplicationOutputDto>();
        Assert.NotNull(output);
        using var scope = factory.Services.CreateScope();
        var manager = scope.ServiceProvider.GetRequiredService<IOpenIddictApplicationManager>();
        var app = await manager.FindByClientIdAsync(id);
        Assert.Equal(ConsentTypes.Implicit, await manager.GetConsentTypeAsync(app!));
        return id;
    }

    private HttpClient Browser(string? cookie = null) => Browser(factory, cookie);

    private static HttpClient Browser(WebApplicationFactory<Program> host, string? cookie = null)
    {
        var client = ProjectWebApplicationFactory.CreateProjectClient(host);
        client.BaseAddress = new Uri("https://localhost");
        if (cookie is not null) client.DefaultRequestHeaders.Add("Cookie", cookie);
        return client;
    }

    private static string AuthorizationUrl(string client, string parameters) =>
        $"/connect/authorize?client_id={client}&redirect_uri={Uri.EscapeDataString(Callback)}&response_type=code" +
        $"&scope=openid%20{new OAuthResourceOptions().Resource}&code_challenge={Base64Url.EncodeToString(SHA256.HashData(Encoding.ASCII.GetBytes(new string('x', 64))))}&code_challenge_method=S256{parameters}";

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Email_verification_is_scoped_and_refresh_reads_the_current_database_value(bool emailScope)
    {
        using var session = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var clientId = await CreatePublicClientAsync(session.Client);
        bool original;
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
            var user = await db.Users.SingleAsync(u => u.Username == "admin" && u.TenantId == null);
            original = user.EmailConfirmed;
            db.Entry(user).Property(u => u.EmailConfirmed).CurrentValue = false;
            await db.SaveChangesAsync();
        }
        try
        {
            using var browser = Browser(session.Cookie);
            var url = AuthorizationUrl(clientId, "").Replace("&scope=openid%20",
                emailScope ? "&scope=openid%20offline_access%20email%20" : "&scope=openid%20offline_access%20");
            var authorization = await browser.GetCachedAsync(url);
            Assert.Equal(HttpStatusCode.Found, authorization.StatusCode);
            var code = QueryHelpers.ParseQuery(authorization.Headers.Location!.Query)["code"].ToString();
            using var exchange = Browser();
            var issued = await exchange.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "authorization_code", ["client_id"] = clientId, ["code"] = code,
                ["redirect_uri"] = Callback, ["code_verifier"] = new string('x', 64)
            }));
            Assert.True(issued.IsSuccessStatusCode, await issued.Content.ReadAsStringAsync());
            var tokens = await issued.Content.ReadFromJsonAsync<JsonElement>();
            AssertEmailVerified(tokens, emailScope, false);
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
                var user = await db.Users.SingleAsync(u => u.Username == "admin" && u.TenantId == null);
                user.ConfirmEmail();
                await db.SaveChangesAsync();
            }
            var refreshed = await exchange.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "refresh_token", ["client_id"] = clientId,
                ["refresh_token"] = tokens.GetProperty("refresh_token").GetString()!
            }));
            Assert.True(refreshed.IsSuccessStatusCode, await refreshed.Content.ReadAsStringAsync());
            AssertEmailVerified(await refreshed.Content.ReadFromJsonAsync<JsonElement>(), emailScope, true);
        }
        finally
        {
            using var scope = factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
            var user = await db.Users.SingleAsync(u => u.Username == "admin" && u.TenantId == null);
            db.Entry(user).Property(u => u.EmailConfirmed).CurrentValue = original;
            await db.SaveChangesAsync();
        }
    }

    private static void AssertEmailVerified(JsonElement tokens, bool included, bool expected)
    {
        foreach (var name in new[] { "access_token", "id_token" })
        {
            using var payload = JsonDocument.Parse(Base64Url.DecodeFromChars(tokens.GetProperty(name).GetString()!.Split('.')[1]));
            Assert.Equal(included, payload.RootElement.TryGetProperty("email_verified", out var verified));
            if (included) Assert.Equal(expected, verified.GetBoolean());
        }
    }

    [Fact]
    public async Task Client_type_conversion_returns_a_working_secret_once_and_clears_it_for_public_clients()
    {
        using var admin = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var clientId = await CreatePublicClientAsync(admin.Client);
        var list = await admin.Client.GetFromJsonAsync<JsonElement>($"/api/v1/open-applications?keyword={clientId}");
        var id = list.GetProperty("items")[0].GetProperty("id").GetString();
        // 机器授权只能经机器客户端接口登记：这里直接用管理器核对密钥，不走 client_credentials
        var input = new UpdateOpenApplicationInputDto
        {
            ApplicationType = "web", ClientType = "confidential", SessionBound = false,
            Permissions = ["ept:token", "gt:authorization_code"], RedirectUris = [Callback]
        };
        var converted = await admin.Client.PutAsJsonAsync($"/api/v1/open-applications/{id}", input);
        Assert.True(converted.IsSuccessStatusCode, await converted.Content.ReadAsStringAsync());
        var output = (await converted.Content.ReadFromJsonAsync<OpenApplicationOutputDto>())!;
        Assert.False(string.IsNullOrWhiteSpace(output.ClientSecret));
        async Task<bool> SecretWorksAsync()
        {
            await using var scope = factory.Services.CreateAsyncScope();
            var applications = scope.ServiceProvider.GetRequiredService<IOpenIddictApplicationManager>();
            return await applications.ValidateClientSecretAsync((await applications.FindByClientIdAsync(clientId))!, output.ClientSecret!);
        }
        Assert.True(await SecretWorksAsync());
        var unchanged = await admin.Client.PutAsJsonAsync($"/api/v1/open-applications/{id}", input);
        Assert.True(unchanged.IsSuccessStatusCode, await unchanged.Content.ReadAsStringAsync());
        Assert.Null((await unchanged.Content.ReadFromJsonAsync<OpenApplicationOutputDto>())!.ClientSecret);
        Assert.True(await SecretWorksAsync());
        var detail = await admin.Client.GetFromJsonAsync<OpenApplicationOutputDto>($"/api/v1/open-applications/{id}");
        Assert.Null(detail!.ClientSecret);
        var madePublic = await admin.Client.PutAsJsonAsync($"/api/v1/open-applications/{id}", input with
        {
            ClientType = "public", Permissions = ["ept:authorization", "ept:token", "gt:authorization_code", "rst:code"],
            Requirements = ["ft:pkce"], RedirectUris = [Callback]
        });
        Assert.True(madePublic.IsSuccessStatusCode, await madePublic.Content.ReadAsStringAsync());
        Assert.False((await madePublic.Content.ReadFromJsonAsync<OpenApplicationOutputDto>())!.HasClientSecret);
        Assert.False(await SecretWorksAsync());
    }

    [Fact]
    public async Task Updating_with_an_OpenIddict_invalid_callback_returns_a_business_error()
    {
        using var admin = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var clientId = await CreatePublicClientAsync(admin.Client);
        var list = await admin.Client.GetFromJsonAsync<JsonElement>($"/api/v1/open-applications?keyword={clientId}");
        var id = list.GetProperty("items")[0].GetProperty("id").GetString();
        var response = await admin.Client.PutAsJsonAsync($"/api/v1/open-applications/{id}", new UpdateOpenApplicationInputDto
        {
            ApplicationType = "web", ClientType = "public", SessionBound = false,
            // DTO 接受普通 query；iss 参数由 OpenIddict 管理器拒绝，验证其异常转换。
            RedirectUris = ["https://app.example.test/callback?iss=unexpected"], Requirements = ["ft:pkce"],
            Permissions = ["ept:authorization", "ept:token", "gt:authorization_code", "rst:code"]
        });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("OpenApp:UpdateFailed", error.GetProperty("code").GetString());
    }

    [Fact]
    public async Task A_missing_pkce_challenge_returns_the_local_protocol_error()
    {
        using var admin = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var client = await CreatePublicClientAsync(admin.Client);
        using var browser = Browser();
        using var response = await browser.GetAsync(
            $"/connect/authorize?client_id={client}&redirect_uri={Uri.EscapeDataString(Callback)}" +
            $"&response_type=code&scope=openid%20{new OAuthResourceOptions().Resource}");

        Assert.True(response.StatusCode == HttpStatusCode.BadRequest,
            $"Expected a local protocol error. Got {response.StatusCode} with Location {response.Headers.Location}.");
        Assert.Null(response.Headers.Location);
        Assert.Equal("text/plain", response.Content.Headers.ContentType?.MediaType);
        var error = await response.Content.ReadAsStringAsync();
        Assert.Contains("error:invalid_request", error);
        Assert.Contains("code_challenge", error);
    }

    [Theory]
    [InlineData(59, false)]
    [InlineData(61, true)]
    public async Task The_authorization_request_remains_usable_for_one_hour(int minutes, bool expired)
    {
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        using var admin = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var clientId = await CreatePublicClientAsync(admin.Client);
        using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
            services.Configure<OpenIddictServerOptions>(options => options.TimeProvider = clock)));
        using var browser = Browser(host);
        using var cached = await browser.GetAsync(AuthorizationUrl(clientId, ""));
        var returnUrl = OidcRequestCaching.CachedLocation(browser, cached, "/connect/authorize");

        clock.Advance(TimeSpan.FromMinutes(minutes));
        using var result = await browser.GetAsync(returnUrl);

        Assert.True(result.StatusCode == HttpStatusCode.Found, await result.Content.ReadAsStringAsync());
        if (expired)
            Assert.Equal($"/auth/login-expired?client_id={clientId}", result.Headers.Location?.OriginalString);
        else
            Assert.StartsWith("/auth/login?", result.Headers.Location?.OriginalString);
    }

    [Theory]
    [InlineData("registered", "https://app.example.test/home")]
    [InlineData("registered", null)]
    [InlineData("unknown", null)]
    [InlineData(null, null)]
    public async Task Recovery_returns_only_a_registered_application_destination(string? registration, string? homeUrl)
    {
        string? clientId = registration;
        if (registration == "registered")
        {
            using var admin = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
            clientId = await CreatePublicClientAsync(admin.Client, homeUrl);
        }

        using var browser = Browser();
        var path = "/api/v1/auth/interaction-application";
        if (clientId is not null)
            path = QueryHelpers.AddQueryString(path, "clientId", clientId);

        using var response = await browser.GetAsync(path);
        if (homeUrl is null)
        {
            Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
            Assert.Empty(await response.Content.ReadAsStringAsync());
            return;
        }

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Example application", result.GetProperty("displayName").GetString());
        Assert.Equal(homeUrl, result.GetProperty("homeUrl").GetString());
    }

    [Fact]
    public async Task An_unsupported_grant_returns_the_oauth_json_error()
    {
        using var browser = Browser();
        using var response = await browser.PostAsync("/connect/token", new FormUrlEncodedContent(
            new Dictionary<string, string> { ["grant_type"] = "unsupported" }));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var error = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(Errors.UnsupportedGrantType, error.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Userinfo_without_a_token_returns_a_bearer_challenge_without_a_body()
    {
        using var browser = Browser();
        using var response = await browser.GetAsync("/connect/userinfo");

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal("Bearer", Assert.Single(response.Headers.WwwAuthenticate).Scheme);
        Assert.Empty(await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task Prompt_none_without_a_session_returns_login_required_to_the_protocol_callback()
    {
        using var admin = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var id = await CreatePublicClientAsync(admin.Client);
        using var anonymous = Browser();
        var response = await anonymous.GetCachedAsync(AuthorizationUrl(id, "&prompt=none&state=probe"));
        Assert.Equal(HttpStatusCode.Found, response.StatusCode);
        Assert.StartsWith(Callback, response.Headers.Location!.AbsoluteUri);
        Assert.Contains("error=login_required", response.Headers.Location.Query);
        Assert.Contains("state=probe", response.Headers.Location.Query);
        Assert.DoesNotContain("/auth/login", response.Headers.Location.AbsoluteUri);
    }

    [Theory]
    [InlineData("&prompt=login")]
    [InlineData("&max_age=0")]
    public async Task Reauthentication_is_proven_for_the_cached_request_and_completes_without_looping(string parameter)
    {
        using var session = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var id = await CreatePublicClientAsync(session.Client);
        // 人为提供旧 auth_time，避免依赖秒级等待；续期不会改变真实认证时间。
        var oldTicket = ReadCookie(session.Cookie);
        var oldIdentity = (ClaimsIdentity)oldTicket.Principal.Identity!;
        foreach (var claim in oldIdentity.FindAll(Claims.AuthenticationTime).ToArray()) oldIdentity.RemoveClaim(claim);
        var oldTime = DateTimeOffset.UtcNow.AddMinutes(-5).ToUnixTimeSeconds();
        oldIdentity.AddClaim(new Claim(Claims.AuthenticationTime, oldTime.ToString(), ClaimValueTypes.Integer64));
        var oldCookie = CookieOf(oldTicket);
        using var browser = Browser(oldCookie);

        var returnUrl = await ReauthenticationReturnUrlAsync(browser, AuthorizationUrl(id, parameter));
        // 回跳只指向缓存的请求：协议参数全在 request token 里，URL 上只有引用与证明
        Assert.Equal(["client_id", "reauthentication", "request_uri"],
            QueryHelpers.ParseQuery(new Uri(browser.BaseAddress!, returnUrl).Query).Keys.Order());
        Assert.Equal(HttpStatusCode.OK, (await session.Client.GetAsync("/api/v1/auth/me")).StatusCode);
        // 证明本身不代替登录：没有新的认证就回跳，仍然要求登录
        var again = await ReauthenticationReturnUrlAsync(browser, returnUrl, cached: false);
        Assert.Equal(RequestUriOf(browser, returnUrl), RequestUriOf(browser, again));
        var otherReturnUrl = await ReauthenticationReturnUrlAsync(browser, AuthorizationUrl(id, parameter));

        using var relogin = Browser(oldCookie);
        using var failed = await relogin.PostAsJsonAsync("/api/v1/auth/session-login", new { usernameOrEmail = "admin", password = "incorrect" });
        Assert.False(failed.IsSuccessStatusCode);
        Assert.Equal(HttpStatusCode.OK, (await session.Client.GetAsync("/api/v1/auth/me")).StatusCode);
        using var success = await relogin.PostAsJsonAsync("/api/v1/auth/session-login", new
        { usernameOrEmail = "admin", password = ProjectWebApplicationFactory.TestAdminPassword });
        Assert.True(success.IsSuccessStatusCode, await success.Content.ReadAsStringAsync());
        var cookie = success.Headers.GetValues("Set-Cookie").Single(value => value.StartsWith(session.Cookie.Split('=')[0] + "=", StringComparison.Ordinal));
        Assert.True(long.Parse(ReadCookie(cookie).Principal.GetClaim(Claims.AuthenticationTime)!) > oldTime);
        using var authenticated = Browser(cookie.Split(';')[0]);

        // 证明绑定在签发它的请求上：挪给另一个缓存请求不算数
        Assert.NotEqual(RequestUriOf(browser, returnUrl), RequestUriOf(browser, otherReturnUrl));
        var transplanted = QueryHelpers.AddQueryString("/connect/authorize", new Dictionary<string, string?>
        {
            ["client_id"] = id, ["request_uri"] = RequestUriOf(browser, otherReturnUrl),
            ["reauthentication"] = QueryHelpers.ParseQuery(new Uri(authenticated.BaseAddress!, returnUrl).Query)["reauthentication"]
        });
        using (var moved = await authenticated.GetAsync(transplanted))
            Assert.StartsWith("/auth/login?returnUrl=", moved.Headers.Location!.OriginalString);

        // 新的认证兑现证明：签发授权码，不再循环回登录
        using var completed = await authenticated.GetAsync(returnUrl);
        Assert.Equal(HttpStatusCode.Found, completed.StatusCode);
        Assert.StartsWith(Callback, completed.Headers.Location!.AbsoluteUri);
        Assert.Contains("code=", completed.Headers.Location.Query);
        // 一次性：授权完成时 request token 已兑现，同一回跳地址不能再换出授权码
        using var replayed = await authenticated.GetAsync(returnUrl);
        Assert.Equal(HttpStatusCode.Found, replayed.StatusCode);
        Assert.Equal($"/auth/login-expired?client_id={id}", replayed.Headers.Location?.OriginalString);
        Assert.Equal(HttpStatusCode.OK, (await authenticated.GetAsync("/api/v1/auth/me")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await session.Client.GetAsync("/api/v1/auth/me")).StatusCode);
    }

    /// <summary>证明要求发生过新的认证（换了会话），不能只看认证时间。</summary>
    /// <remarks>auth_time 只到秒：旧会话与证明同秒、或副本之间时钟有偏差时，单凭"认证时间不早于签发时间"会让旧会话直接兑现。
    /// 这里把旧会话的认证时间拨到证明签发之后，确定性地复现这一情形（用 prompt=login：认证时间在未来时 max_age 本就判定为未过期；
    /// 两者兑现证明走同一段校验）。</remarks>
    [Fact]
    public async Task A_proof_cannot_be_redeemed_by_the_session_that_existed_when_it_was_issued()
    {
        const string parameter = "&prompt=login";
        using var session = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var id = await CreatePublicClientAsync(session.Client);
        var ticket = ReadCookie(session.Cookie);
        var identity = (ClaimsIdentity)ticket.Principal.Identity!;
        foreach (var claim in identity.FindAll(Claims.AuthenticationTime).ToArray()) identity.RemoveClaim(claim);
        identity.AddClaim(new Claim(Claims.AuthenticationTime, DateTimeOffset.UtcNow.AddMinutes(1).ToUnixTimeSeconds().ToString(), ClaimValueTypes.Integer64));
        using var browser = Browser(CookieOf(ticket));

        var returnUrl = await ReauthenticationReturnUrlAsync(browser, AuthorizationUrl(id, parameter));

        // 没有重新登录、同一个会话带着证明回跳：仍然要求登录
        var again = await ReauthenticationReturnUrlAsync(browser, returnUrl, cached: false);
        Assert.Equal(RequestUriOf(browser, returnUrl), RequestUriOf(browser, again));
    }

    // 签发前就已存在的另一个会话（同一用户在别处的登录）也兑现不了：秒级 auth_time 被拨到签发之后也不能让它冒充新认证
    // （这里只改了 Cookie 里的 auth_time；副本之间真实的时钟偏差不在本用例范围内，见部署文档的时钟要求）
    [Fact]
    public async Task A_proof_cannot_be_redeemed_by_another_session_that_existed_before_it()
    {
        using var first = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        using var other = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var id = await CreatePublicClientAsync(first.Client);
        using var browser = Browser(first.Cookie);
        var returnUrl = await ReauthenticationReturnUrlAsync(browser, AuthorizationUrl(id, "&prompt=login"));
        var ticket = ReadCookie(other.Cookie);
        var identity = (ClaimsIdentity)ticket.Principal.Identity!;
        foreach (var claim in identity.FindAll(Claims.AuthenticationTime).ToArray()) identity.RemoveClaim(claim);
        identity.AddClaim(new Claim(Claims.AuthenticationTime, DateTimeOffset.UtcNow.AddMinutes(1).ToUnixTimeSeconds().ToString(), ClaimValueTypes.Integer64));
        using var otherBrowser = Browser(CookieOf(ticket));

        var again = await ReauthenticationReturnUrlAsync(otherBrowser, returnUrl, cached: false);

        Assert.Equal(RequestUriOf(browser, returnUrl), RequestUriOf(browser, again));
    }

    // 正数 max_age 不因证明而放宽：兑现时认证年龄已超过限制，仍要求重新认证
    [Fact]
    public async Task A_proof_does_not_relax_a_positive_max_age_that_has_expired_again()
    {
        using var session = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var id = await CreatePublicClientAsync(session.Client);
        var stale = ReadCookie(session.Cookie);
        var staleIdentity = (ClaimsIdentity)stale.Principal.Identity!;
        foreach (var claim in staleIdentity.FindAll(Claims.AuthenticationTime).ToArray()) staleIdentity.RemoveClaim(claim);
        staleIdentity.AddClaim(new Claim(Claims.AuthenticationTime, DateTimeOffset.UtcNow.AddMinutes(-5).ToUnixTimeSeconds().ToString(), ClaimValueTypes.Integer64));
        using var browser = Browser(CookieOf(stale));
        var returnUrl = await ReauthenticationReturnUrlAsync(browser, AuthorizationUrl(id, "&max_age=60"));

        // 新登录兑现证明；随后把这次认证的时间推到 max_age 之前，模拟用户隔了很久才回跳
        using var relogin = Browser();
        using var success = await relogin.PostAsJsonAsync("/api/v1/auth/session-login", new
        { usernameOrEmail = "admin", password = ProjectWebApplicationFactory.TestAdminPassword });
        var cookie = success.Headers.GetValues("Set-Cookie").Single(value => value.StartsWith(session.Cookie.Split('=')[0] + "=", StringComparison.Ordinal));
        var renewed = ReadCookie(cookie);
        var renewedIdentity = (ClaimsIdentity)renewed.Principal.Identity!;
        foreach (var claim in renewedIdentity.FindAll(Claims.AuthenticationTime).ToArray()) renewedIdentity.RemoveClaim(claim);
        renewedIdentity.AddClaim(new Claim(Claims.AuthenticationTime, DateTimeOffset.UtcNow.AddMinutes(-2).ToUnixTimeSeconds().ToString(), ClaimValueTypes.Integer64));
        using var late = Browser(CookieOf(renewed));

        var again = await ReauthenticationReturnUrlAsync(late, returnUrl, cached: false);

        Assert.Equal(RequestUriOf(browser, returnUrl), RequestUriOf(browser, again));
    }

    // 授权端点要求重新登录时给出的回跳地址；cached 表示 url 是首个请求（需先跟随请求缓存的那一跳）
    private static async Task<string> ReauthenticationReturnUrlAsync(HttpClient browser, string url, bool cached = true)
    {
        using var response = cached ? await browser.GetCachedAsync(url) : await browser.GetAsync(url);
        Assert.Equal(HttpStatusCode.Found, response.StatusCode);
        var location = response.Headers.Location!.OriginalString;
        Assert.StartsWith("/auth/login?returnUrl=", location);
        Assert.EndsWith("&reauthenticate=true", location);
        Assert.False(response.Headers.Contains("Set-Cookie"));
        var returnUrl = QueryHelpers.ParseQuery(new Uri(browser.BaseAddress!, location).Query)["returnUrl"].ToString();
        Assert.DoesNotContain("prompt=", returnUrl);
        Assert.DoesNotContain("max_age=", returnUrl);
        return returnUrl;
    }

    private static string RequestUriOf(HttpClient browser, string url) =>
        QueryHelpers.ParseQuery(new Uri(browser.BaseAddress!, url).Query)["request_uri"].ToString();

    private AuthenticationTicket ReadCookie(string cookie) => SessionCookieTickets.Read(factory, cookie);

    private string CookieOf(AuthenticationTicket ticket) => SessionCookieTickets.Write(factory, ticket);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Max_age_uses_original_authentication_time_even_after_cookie_renewal(bool missingTime)
    {
        using var session = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var id = await CreatePublicClientAsync(session.Client);
        var ticket = ReadCookie(session.Cookie);
        var identity = (ClaimsIdentity)ticket.Principal.Identity!;
        foreach (var claim in identity.FindAll(Claims.AuthenticationTime).ToArray()) identity.RemoveClaim(claim);
        if (!missingTime)
            identity.AddClaim(new Claim(Claims.AuthenticationTime, DateTimeOffset.UtcNow.AddMinutes(-5).ToUnixTimeSeconds().ToString(), ClaimValueTypes.Integer64));
        ticket.Properties.IssuedUtc = DateTimeOffset.UtcNow;
        using var browser = Browser(CookieOf(ticket));
        var response = await browser.GetCachedAsync(AuthorizationUrl(id, "&prompt=none&max_age=30"));
        Assert.Equal(HttpStatusCode.Found, response.StatusCode);
        Assert.Contains("error=login_required", response.Headers.Location!.Query);
        Assert.StartsWith(Callback, response.Headers.Location.AbsoluteUri);
    }

    /// <summary>
    /// OIDC Core §3.1.2.1：经过时间大于 <c>max_age</c> 才要求重新认证，恰好等于仍签发授权码；<c>max_age=0</c> 同一秒也要求重新认证。
    /// </summary>
    /// <remarks>替换 <see cref="TimeProvider"/>（应用时钟随之），登录时刻落在整秒上，认证年龄因此按秒精确可控。</remarks>
    [Theory]
    [InlineData(60, 60, true)]
    [InlineData(60, 61, false)]
    [InlineData(0, 0, false)]
    public async Task Max_age_boundary_follows_the_specification(int maxAge, int elapsedSeconds, bool issuesCode)
    {
        var clock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
        using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(clock);
        }));
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var id = await CreatePublicClientAsync(session.Client);
        clock.Advance(TimeSpan.FromSeconds(elapsedSeconds));
        using var browser = Browser(host, session.Cookie);

        if (issuesCode)
        {
            using var response = await browser.GetCachedAsync(AuthorizationUrl(id, $"&max_age={maxAge}"));
            Assert.Equal(HttpStatusCode.Found, response.StatusCode);
            Assert.StartsWith(Callback, response.Headers.Location!.AbsoluteUri);
            Assert.Contains("code=", response.Headers.Location.Query);
        }
        else
        {
            await ReauthenticationReturnUrlAsync(browser, AuthorizationUrl(id, $"&max_age={maxAge}"));
        }
    }

    [Fact]
    public async Task Identity_token_auth_time_comes_from_cookie_and_is_a_numeric_date()
    {
        using var session = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var id = await CreatePublicClientAsync(session.Client);
        var ticket = ReadCookie(session.Cookie);
        var original = long.Parse(ticket.Principal.GetClaim(Claims.AuthenticationTime)!);
        ticket.Properties.IssuedUtc = DateTimeOffset.UtcNow.AddSeconds(10);
        using var browser = Browser(CookieOf(ticket));
        var response = await browser.GetCachedAsync(AuthorizationUrl(id, "&max_age=3600"));
        Assert.Equal(HttpStatusCode.Found, response.StatusCode);
        var code = response.Headers.Location!.Query.TrimStart('?').Split('&')
            .Single(part => part.StartsWith("code=", StringComparison.Ordinal))[5..];
        using var exchange = Browser();
        var token = await exchange.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code", ["client_id"] = id,
            ["code"] = Uri.UnescapeDataString(code), ["redirect_uri"] = Callback, ["code_verifier"] = new string('x', 64)
        }));
        Assert.True(token.IsSuccessStatusCode, await token.Content.ReadAsStringAsync());
        using var responseJson = JsonDocument.Parse(await token.Content.ReadAsStringAsync());
        var jwt = responseJson.RootElement.GetProperty("id_token").GetString()!.Split('.')[1];
        using var claims = JsonDocument.Parse(Base64Url.DecodeFromChars(jwt));
        Assert.Equal(original, claims.RootElement.GetProperty("auth_time").GetInt64());
    }

    [Fact]
    public async Task Pruning_uses_registered_cluster_job_and_keeps_young_or_valid_records()
    {
        // 走官方的批量清理（ExecuteDelete），与生产一致。批量删除不经过变更跟踪器，
        // 同一作用域里仍能读到已删的实体，因此清理后换一个作用域读库里的真实状态
        using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
            services.Configure<OpenIddictCoreOptions>(options => options.DisableEntityCaching = true)));
        using var scope = host.Services.CreateScope();
        var tokens = scope.ServiceProvider.GetRequiredService<IOpenIddictTokenManager>();
        var authorizations = scope.ServiceProvider.GetRequiredService<IOpenIddictAuthorizationManager>();
        var now = DateTimeOffset.UtcNow;
        async Task<object> TokenAsync(DateTimeOffset created, DateTimeOffset expiry) => await tokens.CreateAsync(new OpenIddictTokenDescriptor
        {
            Subject = Guid.NewGuid().ToString(), Type = TokenTypeHints.AccessToken, Status = Statuses.Valid,
            CreationDate = created, ExpirationDate = expiry
        });
        var oldExpired = await TokenAsync(now.AddDays(-15), now.AddDays(-1));
        var youngExpired = await TokenAsync(now.AddDays(-13), now.AddDays(-1));
        var oldValid = await TokenAsync(now.AddDays(-15), now.AddDays(1));
        async Task<object> AuthorizationAsync(DateTimeOffset created, string status, string type) => await authorizations.CreateAsync(new OpenIddictAuthorizationDescriptor
        {
            Subject = Guid.NewGuid().ToString(), Type = type, Status = status, CreationDate = created
        });
        var oldRevoked = await AuthorizationAsync(now.AddDays(-15), Statuses.Revoked, AuthorizationTypes.Permanent);
        var youngRevoked = await AuthorizationAsync(now.AddDays(-13), Statuses.Revoked, AuthorizationTypes.Permanent);
        var oldPermanent = await AuthorizationAsync(now.AddDays(-15), Statuses.Valid, AuthorizationTypes.Permanent);
        var oldAdHoc = await AuthorizationAsync(now.AddDays(-15), Statuses.Valid, AuthorizationTypes.AdHoc);
        var definition = scope.ServiceProvider.GetServices<RecurringJobDefinition>().Single(job => job.Name == OpenIddictPruningJob.Name);
        Assert.Equal(RecurringJobScope.Cluster, definition.Scope);
        // 真实 PostgreSQL 上走官方批量删除：存储没有关掉批量操作，也没有退回内存或其他提供程序
        Assert.Equal("Npgsql.EntityFrameworkCore.PostgreSQL", scope.ServiceProvider.GetRequiredService<OpenIddictDbContext>().Database.ProviderName);
        Assert.False(scope.ServiceProvider.GetRequiredService<IOptions<OpenIddictEntityFrameworkCoreOptions>>().Value.DisableBulkOperations);
        var job = (IRecurringJob)scope.ServiceProvider.GetRequiredService(definition.JobType);
        var oldExpiredId = (await tokens.GetIdAsync(oldExpired))!;
        var youngExpiredId = (await tokens.GetIdAsync(youngExpired))!;
        var oldValidId = (await tokens.GetIdAsync(oldValid))!;
        var oldRevokedId = (await authorizations.GetIdAsync(oldRevoked))!;
        var youngRevokedId = (await authorizations.GetIdAsync(youngRevoked))!;
        var oldPermanentId = (await authorizations.GetIdAsync(oldPermanent))!;
        var oldAdHocId = (await authorizations.GetIdAsync(oldAdHoc))!;
        await job.ExecuteAsync(new RecurringJobContext(definition.Name, now), default);

        using var verify = host.Services.CreateScope();
        var storedTokens = verify.ServiceProvider.GetRequiredService<IOpenIddictTokenManager>();
        var storedAuthorizations = verify.ServiceProvider.GetRequiredService<IOpenIddictAuthorizationManager>();
        Assert.Null(await storedTokens.FindByIdAsync(oldExpiredId));
        Assert.Null(await storedAuthorizations.FindByIdAsync(oldRevokedId));
        Assert.Null(await storedAuthorizations.FindByIdAsync(oldAdHocId));
        Assert.NotNull(await storedTokens.FindByIdAsync(youngExpiredId));
        Assert.NotNull(await storedTokens.FindByIdAsync(oldValidId));
        Assert.NotNull(await storedAuthorizations.FindByIdAsync(youngRevokedId));
        Assert.NotNull(await storedAuthorizations.FindByIdAsync(oldPermanentId));
    }
}
