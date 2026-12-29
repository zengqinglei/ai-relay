using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AiRelay.Application.Auth.SignIn;
using AiRelay.Application.Settings.Provider;
using AiRelay.Domain.Users.Constants;
using AiRelay.Domain.Users.Entities;
using AiRelay.Infrastructure.Persistence;
using Leistd.Security.OneTimeCodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;

namespace AiRelay.IntegrationTests;

/// <summary>
/// 敏感操作二次验证：只认会话的多因素标记与认证时刻，窗口外经二次验证端点就地升级后重发；
/// 开关只管管理他人的操作，本人账户安全与这组设置本身始终要求。
/// </summary>
/// <remarks>时钟换成手动推进的：会话要开过有效期才会被要求验证，同一步的验证码只认一次。</remarks>
public sealed class RecentVerificationTests(ProjectWebApplicationFactory factory)
    : IClassFixture<ProjectWebApplicationFactory>
{
    private const string Password = "Recent!Passw0rd";
    private const string SettingsUrl = "/api/v1/settings/current-tenant";

    /// <summary>默认有效期（5 分钟）之外。</summary>
    private static readonly TimeSpan BeyondWindow = TimeSpan.FromMinutes(6);

    [Fact]
    public async Task The_settings_default_to_on_and_five_minutes_and_reject_out_of_range_windows()
    {
        var (host, _) = CreateHost();
        using var _host = host;
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);

        var settings = await admin.Client.GetFromJsonAsync<JsonElement>("/api/v1/settings");
        Assert.Equal("true", DefaultOf(settings, SettingConstant.Security.RecentVerificationEnabled));
        Assert.Equal("5", DefaultOf(settings, SettingConstant.Security.RecentVerificationWindowMinutes));
        foreach (var invalid in new[] { "0", "61" })
        {
            using var rejected = await admin.Client.PutAsJsonAsync(SettingsUrl,
                new { Name = SettingConstant.Security.RecentVerificationWindowMinutes, Value = invalid });
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        }
    }

    // 已启用身份验证器、会话却不是多因素（例如记住设备跳过了第二步）：删除角色被拦下，二次验证后重发成功，
    // 有效期内的下一个动作直接成功；超过有效期再次被拦
    [Fact]
    public async Task A_single_factor_session_steps_up_once_and_then_acts_within_the_window()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        var (username, _) = await CreateUserAsync(host, "rv_mfa", isAdmin: true);
        var (session, secret) = await SignInWithTwoFactorAsync(host, username, clock);
        using var _session = session;
        var cookie = SessionCookieTickets.Change(host, session.Cookie, identity =>
        {
            foreach (var claim in identity.FindAll(MultiFactorClaims.AuthenticationMethodsClaimType).ToArray())
                identity.RemoveClaim(claim);
        });
        using var client = ClientWith(host, cookie);
        var roleId = await CreateRoleAsync(host);

        using (var challenged = await client.DeleteAsync($"/api/v1/roles/{roleId}"))
            Assert.Equal("Auth:RecentVerificationRequired", await ErrorCodeAsync(challenged));
        using (var methods = await client.GetAsync("/api/v1/auth/step-up"))
        {
            var body = await methods.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Contains("authenticator", body.GetProperty("twoFactorMethods").EnumerateArray().Select(m => m.GetString()),
                StringComparer.OrdinalIgnoreCase);
        }

        Step(clock);
        using (var stepUp = await client.PostAsJsonAsync("/api/v1/auth/step-up", new { Code = Code(secret, clock) }))
            Assert.True(stepUp.IsSuccessStatusCode, await stepUp.Content.ReadAsStringAsync());
        using (var deleted = await client.DeleteAsync($"/api/v1/roles/{roleId}"))
            Assert.True(deleted.IsSuccessStatusCode, await deleted.Content.ReadAsStringAsync());

        var second = await CreateRoleAsync(host);
        using (var updated = await client.PutAsJsonAsync($"/api/v1/roles/{second}", new { DisplayName = "Renamed" }))
            Assert.True(updated.IsSuccessStatusCode, await updated.Content.ReadAsStringAsync());

        clock.Advance(BeyondWindow);
        using (var again = await client.DeleteAsync($"/api/v1/roles/{second}"))
            Assert.Equal("Auth:RecentVerificationRequired", await ErrorCodeAsync(again));
    }

    [Fact]
    public async Task Shortening_the_window_applies_to_the_next_check_without_a_restart()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        var (username, _) = await CreateUserAsync(host, "rv_window", isAdmin: true);
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var roleId = await CreateRoleAsync(host);
        clock.Advance(TimeSpan.FromMinutes(2));

        await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationWindowMinutes, "1");
        try
        {
            using var challenged = await session.Client.DeleteAsync($"/api/v1/roles/{roleId}");
            Assert.Equal("Auth:ReauthenticationRequired", await ErrorCodeAsync(challenged));
        }
        finally
        {
            await ResetPolicyAsync(host);
        }
    }

    // 没有第二因子的账号不强迫登记：有效期内照常操作，超出后用口令重新验证（错了计入登录失败），通过后刷新认证时刻
    [Fact]
    public async Task An_account_without_a_second_factor_confirms_with_its_password_after_the_window()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        var (username, userId) = await CreateUserAsync(host, "rv_nofactor", isAdmin: true);
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var first = await CreateRoleAsync(host);
        using (var recent = await session.Client.DeleteAsync($"/api/v1/roles/{first}"))
            Assert.True(recent.IsSuccessStatusCode, await recent.Content.ReadAsStringAsync());

        clock.Advance(BeyondWindow);
        var second = await CreateRoleAsync(host);
        using (var stale = await session.Client.DeleteAsync($"/api/v1/roles/{second}"))
            Assert.Equal("Auth:ReauthenticationRequired", await ErrorCodeAsync(stale));
        using (var wrong = await session.Client.PostAsJsonAsync(PasswordUrl, new { Password = Password + "x" }))
            Assert.Equal("Security:CurrentPasswordIncorrect", await ErrorCodeAsync(wrong));
        Assert.Equal(1, (await ReadUserAsync(host, userId)).Lockout.AccessFailedCount);

        using (var verified = await session.Client.PostAsJsonAsync(PasswordUrl, new { Password }))
            Assert.True(verified.IsSuccessStatusCode, await verified.Content.ReadAsStringAsync());
        using (var deleted = await session.Client.DeleteAsync($"/api/v1/roles/{second}"))
            Assert.True(deleted.IsSuccessStatusCode, await deleted.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task Password_reverification_is_not_offered_to_an_account_with_a_second_factor()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        var (username, _) = await CreateUserAsync(host, "rv_nopwd");
        var (session, _) = await SignInWithTwoFactorAsync(host, username, clock);
        using var _session = session;

        using var refused = await session.Client.PostAsJsonAsync(PasswordUrl, new { Password });

        Assert.Equal("Auth:ReauthenticationMethodUnavailable", await ErrorCodeAsync(refused));
    }

    // 开关只管管理他人：关掉后删角色、重置他人口令不再询问；改本人口令、写这组设置本身（含清除）仍然要求
    [Fact]
    public async Task Turning_the_switch_off_stops_asking_only_for_managing_others()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        var (username, _) = await CreateUserAsync(host, "rv_switch", isAdmin: true);
        var (targetName, targetId) = await CreateUserAsync(host, "rv_target");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var roleId = await CreateRoleAsync(host);
        await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationEnabled, "false");
        try
        {
            clock.Advance(BeyondWindow);

            using (var deleted = await session.Client.DeleteAsync($"/api/v1/roles/{roleId}"))
                Assert.True(deleted.IsSuccessStatusCode, await deleted.Content.ReadAsStringAsync());
            using (var reset = await session.Client.PostAsJsonAsync($"/api/v1/users/{targetId}/reset-password",
                       new { Password = "Recent!Passw0rd2" }))
                Assert.True(reset.IsSuccessStatusCode, await reset.Content.ReadAsStringAsync());
            Assert.NotNull(targetName);

            using (var own = await session.Client.PostAsJsonAsync("/api/v1/auth/change-password",
                       new { CurrentPassword = Password, NewPassword = "Recent!Passw0rd3", ConfirmPassword = "Recent!Passw0rd3" }))
                Assert.Equal("Auth:ReauthenticationRequired", await ErrorCodeAsync(own));
            using (var write = await session.Client.PutAsJsonAsync(SettingsUrl,
                       new { Name = SettingConstant.Security.RecentVerificationEnabled, Value = "true" }))
                Assert.Equal("Auth:ReauthenticationRequired", await ErrorCodeAsync(write));
            using (var clear = await session.Client.PutAsJsonAsync(SettingsUrl,
                       new { Name = SettingConstant.Security.RecentVerificationWindowMinutes, Value = (string?)null }))
                Assert.Equal("Auth:ReauthenticationRequired", await ErrorCodeAsync(clear));
        }
        finally
        {
            await ResetPolicyAsync(host);
        }
    }

    // 只有敏感设置（安全策略、外部连接、机密值）要求近期验证：有效期外改登录安全策略被拦下，改日常的显示设置照常写入
    [Fact]
    public async Task Only_sensitive_settings_ask_for_recent_verification()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        var (username, _) = await CreateUserAsync(host, "rv_sensitive", isAdmin: true);
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        clock.Advance(BeyondWindow);

        using (var sensitive = await session.Client.PutAsJsonAsync(SettingsUrl,
                   new { Name = SettingConstant.Security.RememberDeviceDays, Value = "1" }))
            Assert.Equal("Auth:ReauthenticationRequired", await ErrorCodeAsync(sensitive));
        using (var everyday = await session.Client.PutAsJsonAsync(SettingsUrl,
                   new { Name = SettingConstant.Display.TimeZone, Value = "Asia/Tokyo" }))
            Assert.True(everyday.IsSuccessStatusCode, await everyday.Content.ReadAsStringAsync());
    }

    // 清除机密覆盖值同样要求：清除后没有回落值时设置组件不调用值校验器，判定放在写入入口；被拦下时原值仍在
    [Fact]
    public async Task Clearing_a_stored_secret_also_asks_for_recent_verification_and_keeps_it()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        using (var saved = await admin.Client.PutAsJsonAsync(SettingsUrl,
                   new { Name = SettingConstant.Email.SmtpPassword, Value = "smtp-secret" }))
            Assert.True(saved.IsSuccessStatusCode, await saved.Content.ReadAsStringAsync());
        try
        {
            clock.Advance(BeyondWindow);

            using (var clear = await admin.Client.PutAsJsonAsync(SettingsUrl,
                       new { Name = SettingConstant.Email.SmtpPassword, Value = (string?)null }))
                Assert.Equal("Auth:ReauthenticationRequired", await ErrorCodeAsync(clear));
            var listed = await admin.Client.GetFromJsonAsync<JsonElement>("/api/v1/settings");
            Assert.True(listed.EnumerateArray()
                .Single(setting => setting.GetProperty("name").GetString() == SettingConstant.Email.SmtpPassword)
                .GetProperty("hasSecretValue").GetBoolean());
        }
        finally
        {
            using var fresh = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
            using var cleared = await fresh.Client.PutAsJsonAsync(SettingsUrl,
                new { Name = SettingConstant.Email.SmtpPassword, Value = (string?)null });
            Assert.True(cleared.IsSuccessStatusCode, await cleared.Content.ReadAsStringAsync());
        }
    }

    // 批量操作在任何一条写入之前判定一次：被拦下时一条都没改
    [Fact]
    public async Task A_challenged_batch_writes_nothing()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        var (username, _) = await CreateUserAsync(host, "rv_batch", isAdmin: true);
        var (_, targetId) = await CreateUserAsync(host, "rv_batch_target");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        clock.Advance(BeyondWindow);

        using var challenged = await session.Client.PostAsJsonAsync("/api/v1/users/batch/disable", new { Ids = new[] { targetId } });

        Assert.Equal("Auth:ReauthenticationRequired", await ErrorCodeAsync(challenged));
        Assert.True((await ReadUserAsync(host, targetId)).IsActive);
    }

    // 登记第一个因子只要求有效期内登录过；超出后要重新登录，而不是在没有因子时去做二次验证
    [Fact]
    public async Task Enrolling_a_first_factor_after_the_window_asks_to_sign_in_again()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        var (username, _) = await CreateUserAsync(host, "rv_enroll");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        clock.Advance(BeyondWindow);

        using var stale = await session.Client.PostAsJsonAsync(SetupUrl, new { });
        Assert.Equal("Auth:SignInAgainRequired", await ErrorCodeAsync(stale));

        using var again = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        using var begun = await again.Client.PostAsJsonAsync(SetupUrl, new { });
        Assert.Equal(HttpStatusCode.OK, begun.StatusCode);
    }

    // 扫码期间跨过了有效期：确认这一步同样要求重新登录；重新登录后重新开始，登记完成
    [Fact]
    public async Task Confirming_a_first_factor_after_the_window_asks_to_sign_in_again_then_completes()
    {
        var (host, clock) = CreateHost();
        using var _host = host;
        var (username, userId) = await CreateUserAsync(host, "rv_enroll_confirm");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var (setupId, secret) = await BeginSetupAsync(session.Client);
        clock.Advance(BeyondWindow);

        using (var stale = await session.Client.PostAsJsonAsync(EnableUrl, new { SetupId = setupId, Code = Code(secret, clock) }))
            Assert.Equal("Auth:SignInAgainRequired", await ErrorCodeAsync(stale));

        using var again = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var (freshId, freshSecret) = await BeginSetupAsync(again.Client);
        using var enabled = await again.Client.PostAsJsonAsync(EnableUrl, new { SetupId = freshId, Code = Code(freshSecret, clock) });
        Assert.Equal(HttpStatusCode.OK, enabled.StatusCode);
        Assert.True((await ReadUserAsync(host, userId)).TwoFactorEnabled);
    }

    private const string SetupUrl = "/api/v1/auth/me/two-factor/setup";
    private const string EnableUrl = "/api/v1/auth/me/two-factor/enable";
    private const string PasswordUrl = "/api/v1/auth/me/reauthentication/password";

    private (WebApplicationFactory<Program> Host, FakeTimeProvider Clock) CreateHost(Action<IServiceCollection>? configure = null)
    {
        // 从此刻起步：缓存条目按真实时钟回收，假时钟落在过去会让刚写入的挑战被缓存当成已过期
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(clock);
            configure?.Invoke(services);
        }));
        return (host, clock);
    }

    private static async Task<(Guid SetupId, string Secret)> BeginSetupAsync(HttpClient client)
    {
        using var begin = await client.PostAsJsonAsync(SetupUrl, new { });
        Assert.Equal(HttpStatusCode.OK, begin.StatusCode);
        using var setup = JsonDocument.Parse(await begin.Content.ReadAsStringAsync());
        return (setup.RootElement.GetProperty("setupId").GetGuid(), setup.RootElement.GetProperty("secret").GetString()!);
    }

    /// <summary>登录并启用两步验证；返回启用它的那个会话（已是多因素）与密钥。</summary>
    private static async Task<(AuthenticatedSession Session, string Secret)> SignInWithTwoFactorAsync(
        WebApplicationFactory<Program> host, string username, FakeTimeProvider clock)
    {
        var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        using var begin = await session.Client.PostAsJsonAsync(SetupUrl, new { });
        Assert.Equal(HttpStatusCode.OK, begin.StatusCode);
        using var setup = JsonDocument.Parse(await begin.Content.ReadAsStringAsync());
        var secret = setup.RootElement.GetProperty("secret").GetString()!;
        Step(clock);
        using var enable = await session.Client.PostAsJsonAsync("/api/v1/auth/me/two-factor/enable",
            new { SetupId = setup.RootElement.GetProperty("setupId").GetGuid(), Code = Code(secret, clock) });
        Assert.Equal(HttpStatusCode.OK, enable.StatusCode);
        return (session, secret);
    }

    // 同一个测试类共用一个库：改过的策略在用例结束时清回默认值，不影响其他用例
    private static async Task ResetPolicyAsync(WebApplicationFactory<Program> host)
    {
        await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationEnabled, null);
        await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationWindowMinutes, null);
    }

    private static HttpClient ClientWith(WebApplicationFactory<Program> host, string cookie)
    {
        var client = ProjectWebApplicationFactory.CreateProjectClient(host);
        client.DefaultRequestHeaders.Add("Cookie", cookie);
        return client;
    }

    /// <summary>由超级管理员（新登录、没有因子）建一个角色，不消耗被测会话的近期验证。</summary>
    private static async Task<Guid> CreateRoleAsync(WebApplicationFactory<Program> host)
    {
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var name = $"rv_role_{Guid.NewGuid():N}"[..24];
        using var created = await admin.Client.PostAsJsonAsync("/api/v1/roles", new { Name = name, DisplayName = name });
        Assert.True(created.IsSuccessStatusCode, await created.Content.ReadAsStringAsync());
        return (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
    }

    private static async Task<(string Username, Guid Id)> CreateUserAsync(
        WebApplicationFactory<Program> host, string prefix, bool isAdmin = false)
    {
        var username = $"{prefix}_{Guid.NewGuid():N}"[..30];
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        using var create = await admin.Client.PostAsJsonAsync("/api/v1/users", new
        {
            Username = username,
            Email = $"{username}@example.test",
            Password,
            IsActive = true
        });
        Assert.Equal(HttpStatusCode.OK, create.StatusCode);
        using var body = JsonDocument.Parse(await create.Content.ReadAsStringAsync());
        var id = body.RootElement.GetProperty("id").GetGuid();
        if (isAdmin)
        {
            Guid adminRoleId;
            await using (var scope = host.Services.CreateAsyncScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
                adminRoleId = await db.Roles.Where(role => role.Name == AdminConstant.RoleName).Select(role => role.Id).SingleAsync();
            }

            using var assign = await admin.Client.PutAsJsonAsync($"/api/v1/users/{id}/roles", new { RoleIds = new[] { adminRoleId } });
            Assert.True(assign.IsSuccessStatusCode, await assign.Content.ReadAsStringAsync());
        }

        return (username, id);
    }

    private static async Task<User> ReadUserAsync(WebApplicationFactory<Program> host, Guid userId)
    {
        await using var scope = host.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
        return await db.Set<User>().IgnoreQueryFilters().AsNoTracking().SingleAsync(user => user.Id == userId);
    }

    private static string? DefaultOf(JsonElement settings, string name) =>
        settings.EnumerateArray().Single(setting => setting.GetProperty("name").GetString() == name)
            .GetProperty("defaultValue").GetString();

    private static async Task<string?> ErrorCodeAsync(HttpResponseMessage response)
    {
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
    }

    private static string Code(string secret, FakeTimeProvider clock) =>
        Totp.ComputeCode(Totp.ParseSecret(secret)!, Totp.TimeStepAt(clock.GetUtcNow()));

    /// <summary>推进一个验证码步长。</summary>
    private static void Step(FakeTimeProvider clock) => clock.Advance(TimeSpan.FromSeconds(Totp.StepSeconds));
}
