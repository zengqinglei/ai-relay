using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AiRelay.Application.Auth.Policies;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Settings.Provider;
using Leistd.Security.OneTimeCodes;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;

namespace AiRelay.IntegrationTests;

/// <summary>两步验证：设置与启用、登录第二步、恢复码、强制启用与管理员重置。</summary>
/// <remarks>
/// 时钟换成手动推进的：同一步的验证码只认一次（防重放），用例要在不同的步上各取一个码，
/// 靠真实时钟就得等 30 秒或碰运气。
/// </remarks>
public sealed class TwoFactorTests(ProjectWebApplicationFactory factory) : IClassFixture<ProjectWebApplicationFactory>
{
    private const string Password = "TwoFactorTests!Passw0rd";

    // 待完成登录的期限：开启邮箱能力时是邮箱验证码有效期（默认 5 分钟）的两倍，否则 5 分钟
    private static readonly TimeSpan ChallengeLifetime = TimeSpan.FromMinutes(10);

    [Fact]
    public async Task Enabling_requires_a_code_and_signs_out_other_devices()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_enable");
        using var other = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        using var mine = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);

        var setup = await BeginSetupAsync(mine.Client);
        var secret = setup.Secret;
        using (var wrong = await mine.Client.PostAsJsonAsync("/api/v1/auth/me/two-factor/enable", new { setup.SetupId, Code = "000000" }))
        {
            Assert.Equal(HttpStatusCode.BadRequest, wrong.StatusCode);
        }

        var codes = await EnableAsync(mine.Client, setup, clock);

        Assert.Equal(RecoveryCodes.Count, codes.Count);
        Assert.Equal(HttpStatusCode.Unauthorized, (await other.Client.GetAsync("/api/v1/auth/me")).StatusCode);
        var status = await mine.Client.GetFromJsonAsync<JsonElement>("/api/v1/auth/me/two-factor");
        Assert.True(status.GetProperty("enabled").GetBoolean());
        Assert.Equal(RecoveryCodes.Count, status.GetProperty("recoveryCodesLeft").GetInt32());
    }

    [Fact]
    public async Task Sign_in_requires_the_second_step_and_rejects_a_reused_code()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_login");
        var secret = await EnableForAsync(host, username, clock);

        Step(clock);
        var (first, token) = await PasswordStepAsync(host, username);
        // 第一步只写待完成登录的临时 Cookie，不写会话 Cookie
        Assert.Equal(PendingSignIn.SetCookies(host, first).Count, first.Headers.GetValues("Set-Cookie").Count());

        var code = Code(secret, clock);
        using var client = await SecondStepAsync(host, token, new { Code = code });
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/v1/auth/me")).StatusCode);

        // 同一步的码重放：换一个新挑战也不认
        var (_, replayToken) = await PasswordStepAsync(host, username);
        Assert.Equal("Auth:TwoFactorCodeInvalid",
            await SecondStepErrorAsync(host, replayToken, new { Code = code }));
    }

    /// <summary>登录成功的操作人是本人、带名字：只有口令一步与带第二步两条路都一样。</summary>
    /// <remarks>
    /// 第二步的请求不能以待完成登录的临时 Cookie 作为当前用户：那个主体只有标识、没有名字，
    /// 记录器会把它当成已认证的操作人，记录里只剩标识（列表上显示成一串 GUID）。
    /// </remarks>
    [Fact]
    public async Task Login_success_records_the_person_by_name_with_or_without_the_second_step()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_actor");
        Guid userId;
        using (var passwordOnly = await ProjectWebApplicationFactory.LoginAsync(host, username, Password))
        {
            userId = await CurrentUserIdAsync(passwordOnly.Client);
        }

        var secret = await EnableForAsync(host, username, clock);
        Step(clock);
        var (_, token) = await PasswordStepAsync(host, username);
        using var secondStep = await SecondStepAsync(host, token, new { Code = Code(secret, clock) });
        Assert.Equal(HttpStatusCode.OK, (await secondStep.GetAsync("/api/v1/auth/me")).StatusCode);

        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var named = await OperationRecordQueries.CountSucceededAsync(
            host, admin.Client, OperationRecordActions.AuthLoginSucceeded, userId.ToString(), actorName: username);
        var total = await OperationRecordQueries.CountSucceededAsync(
            host, admin.Client, OperationRecordActions.AuthLoginSucceeded, userId.ToString());
        // 三次登录：只有口令一步的两次（取标识、开启两步验证前），带第二步的一次；每一条都写着本人的名字
        Assert.Equal(3, total);
        Assert.Equal(total, named);
    }

    /// <summary>同一浏览器换人登录：请求还带着另一个人的会话，「登录成功」的操作人仍是刚登录的本人。</summary>
    [Fact]
    public async Task Login_success_over_another_persons_session_records_the_new_person()
    {
        var (host, _) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_switch");
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        using (var switched = await admin.Client.PostAsJsonAsync(
            "/api/v1/auth/session-login", new { UsernameOrEmail = username, Password, KeepSignedIn = false }))
        {
            Assert.Equal(HttpStatusCode.OK, switched.StatusCode);
        }

        Guid userId;
        using (var own = await ProjectWebApplicationFactory.LoginAsync(host, username, Password))
        {
            userId = await CurrentUserIdAsync(own.Client);
        }

        // 两次登录（带着管理员会话的一次、单独的一次）都写本人的名字，没有一条记成管理员。
        // 带着会话再登录会接管原会话，查询另开一个管理员会话
        using var reader = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var total = await OperationRecordQueries.CountSucceededAsync(
            host, reader.Client, OperationRecordActions.AuthLoginSucceeded, userId.ToString());
        Assert.Equal(2, total);
        Assert.Equal(total, await OperationRecordQueries.CountSucceededAsync(
            host, reader.Client, OperationRecordActions.AuthLoginSucceeded, userId.ToString(), actorName: username));
    }

    /// <summary>第一步通过之后凭据变了，未完成的挑战随之作废。</summary>
    /// <remarks>
    /// 挑战绑定账号安全版本；重置口令时必须作废，撤销已有会话无法替代这一检查。
    /// </remarks>
    [Fact]
    public async Task A_password_reset_after_the_first_step_voids_the_pending_challenge()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_stamp");
        var secret = await EnableForAsync(host, username, clock);

        Step(clock);
        var (_, token) = await PasswordStepAsync(host, username);

        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var users = await admin.Client.GetFromJsonAsync<JsonElement>($"/api/v1/users?offset=0&limit=10&keyword={username}");
        var userId = users.GetProperty("items").EnumerateArray()
            .Single(u => u.GetProperty("username").GetString() == username).GetProperty("id").GetGuid();
        using var reset = await admin.Client.PostAsJsonAsync($"/api/v1/users/{userId}/reset-password", new { Password = Password + "2" });
        Assert.True(reset.IsSuccessStatusCode);

        Assert.Equal("Auth:TwoFactorChallengeExpired",
            await SecondStepErrorAsync(host, token, new { Code = Code(secret, clock) }));
    }

    /// <summary>验证码与恢复码都没给是入参校验失败：400 字段错误、不带业务码，也不消耗这次挑战。</summary>
    [Fact]
    public async Task Submitting_neither_code_is_a_field_error_and_keeps_the_challenge()
    {
        var (host, clock) = CreateHost();
        using var ownedHost = host;
        var username = await CreateUserAsync(host, "tfa_empty");
        var secret = await EnableForAsync(host, username, clock);

        Step(clock);
        var (_, token) = await PasswordStepAsync(host, username);

        using (var client = PendingSignIn.Client(host, token))
        using (var empty = await client.PostAsJsonAsync("/api/v1/auth/two-factor", new { RecoveryCode = "  " }))
        {
            Assert.Equal(HttpStatusCode.BadRequest, empty.StatusCode);
            using var body = JsonDocument.Parse(await empty.Content.ReadAsStringAsync());
            Assert.False(body.RootElement.TryGetProperty("code", out _));
            Assert.Contains(body.RootElement.GetProperty("errors").EnumerateArray(),
                error => error.GetProperty("field").GetString() == "code");
        }

        using var signedIn = await SecondStepAsync(host, token, new { Code = Code(secret, clock) });
        Assert.Equal(HttpStatusCode.OK, (await signedIn.GetAsync("/api/v1/auth/me")).StatusCode);
    }

    /// <summary>输错不延长挑战的有效期。</summary>
    /// <remarks>
    /// 到期前 1 分钟输错后，到期后 1 分钟的正确验证码仍按原到期时刻拒绝，避免重试延长挑战。
    /// 临时 Cookie 的票据与挑战同时到期，拒绝时一并删掉它。
    /// </remarks>
    [Fact]
    public async Task A_wrong_code_does_not_extend_the_challenge()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_expiry");
        var secret = await EnableForAsync(host, username, clock);

        Step(clock);
        var (_, token) = await PasswordStepAsync(host, username);

        clock.Advance(ChallengeLifetime - TimeSpan.FromMinutes(1));
        var valid = Code(secret, clock);
        var wrong = valid[..^1] + (valid[^1] == '0' ? '1' : '0');
        Assert.Equal("Auth:TwoFactorCodeInvalid", await SecondStepErrorAsync(host, token, new { Code = wrong }));

        clock.Advance(TimeSpan.FromMinutes(2));   // 签发后过了到期时刻 1 分钟
        using var client = PendingSignIn.Client(host, token);
        using var expired = await client.PostAsJsonAsync("/api/v1/auth/two-factor", new { Code = Code(secret, clock) });
        Assert.Equal("Auth:TwoFactorChallengeExpired", await ErrorCodeAsync(expired));
        Assert.True(PendingSignIn.Deletes(host, expired));
    }

    [Fact]
    public async Task Recovery_code_replaces_a_code_only_once()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_recovery");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var setup = await BeginSetupAsync(session.Client);
        var secret = setup.Secret;
        var recovery = (await EnableAsync(session.Client, setup, clock))[0];

        var (_, token) = await PasswordStepAsync(host, username);
        using var client = await SecondStepAsync(host, token, new { RecoveryCode = recovery.ToUpperInvariant() });
        var status = await client.GetFromJsonAsync<JsonElement>("/api/v1/auth/me/two-factor");
        Assert.Equal(RecoveryCodes.Count - 1, status.GetProperty("recoveryCodesLeft").GetInt32());

        var (_, again) = await PasswordStepAsync(host, username);
        Assert.Equal("Auth:TwoFactorCodeInvalid",
            await SecondStepErrorAsync(host, again, new { RecoveryCode = recovery }));
    }

    [Fact]
    public async Task Failed_second_step_counts_toward_lockout_across_challenges()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_lockout");
        await EnableForAsync(host, username, clock);

        string? last = null;
        for (var i = 0; i < SettingConstant.Security.DefaultLockoutMaxFailedAttempts; i++)
        {
            // 每次都换一个新挑战：单个挑战的尝试上限挡不住这种试法，得靠账号级的失败计数
            var (_, token) = await PasswordStepAsync(host, username);
            last = await SecondStepErrorAsync(host, token, new { Code = "000000" });
        }

        Assert.Equal("Auth:UserTemporarilyLockedOut", last);
    }

    // 停用要求近期多因素：开久了先被拦下，二次验证后重发即可停用
    [Fact]
    public async Task Disabling_requires_a_recent_multi_factor_session()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_disable");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var setup = await BeginSetupAsync(session.Client);
        var secret = setup.Secret;
        await EnableAsync(session.Client, setup, clock);
        clock.Advance(StaleSessionAge);

        using (var stale = await session.Client.PostAsJsonAsync("/api/v1/auth/me/two-factor/disable", new { }))
            Assert.Equal("Auth:RecentVerificationRequired", await ErrorCodeAsync(stale));
        await StepUpAsync(session.Client, new { Code = Code(secret, clock) });

        using var disable = await session.Client.PostAsJsonAsync("/api/v1/auth/me/two-factor/disable", new { });
        Assert.Equal(HttpStatusCode.NoContent, disable.StatusCode);

        using var direct = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        Assert.Equal(HttpStatusCode.OK, (await direct.Client.GetAsync("/api/v1/auth/me")).StatusCode);
    }

    /// <summary>
    /// 前置状态由用户实体守卫：未启用时不能重发恢复码，已启用时不能再设置或再启用；
    /// 拒绝码与状态码不变，被拒的请求不改两步验证状态。
    /// </summary>
    [Fact]
    public async Task Two_factor_state_preconditions_are_rejected_with_conflict()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_state");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);

        using (var regenerate = await session.Client.PostAsJsonAsync(
                   "/api/v1/auth/me/two-factor/recovery-codes", new { }))
        {
            Assert.Equal(HttpStatusCode.Conflict, regenerate.StatusCode);
            Assert.Equal("Auth:TwoFactorNotEnabled", await ErrorCodeAsync(regenerate));
        }

        var setup = await BeginSetupAsync(session.Client);
        var secret = setup.Secret;
        await EnableAsync(session.Client, setup, clock);
        Step(clock);

        // 用过的那一次设置不能再确认：启用时安全版本已换过
        using (var enableAgain = await session.Client.PostAsJsonAsync(
                   "/api/v1/auth/me/two-factor/enable", new { setup.SetupId, Code = Code(secret, clock) }))
        {
            Assert.Equal(HttpStatusCode.BadRequest, enableAgain.StatusCode);
            Assert.Equal("Auth:TwoFactorSetupExpired", await ErrorCodeAsync(enableAgain));
        }

        // 原密钥仍在用：恢复码数没变，启用它的会话是近期多因素，照样能重发恢复码
        var status = await session.Client.GetFromJsonAsync<JsonElement>("/api/v1/auth/me/two-factor");
        Assert.True(status.GetProperty("enabled").GetBoolean());
        Assert.Equal(RecoveryCodes.Count, status.GetProperty("recoveryCodesLeft").GetInt32());
        using var regenerated = await session.Client.PostAsJsonAsync("/api/v1/auth/me/two-factor/recovery-codes", new { });
        Assert.Equal(HttpStatusCode.OK, regenerated.StatusCode);
    }

    [Fact]
    public async Task Tenant_requirement_grants_a_restricted_session_until_enabled()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_required");
        await RequireTwoFactorAsync(host, true);
        try
        {
            using var restricted = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);

            var me = await restricted.Client.GetFromJsonAsync<JsonElement>("/api/v1/auth/me");
            Assert.True(me.GetProperty("twoFactorSetupRequired").GetBoolean());
            using (var blocked = await restricted.Client.GetAsync("/api/v1/auth/me/sessions"))
            {
                Assert.Equal(HttpStatusCode.Forbidden, blocked.StatusCode);
                Assert.Equal("Auth:TwoFactorSetupRequired", await ErrorCodeAsync(blocked));
            }

            // 页面不拦：整页刷新任何地址都要能拿到前端壳，再由路由守卫带去设置页
            using (var page = await restricted.Client.GetAsync("/workspace"))
            {
                Assert.NotEqual(HttpStatusCode.Forbidden, page.StatusCode);
            }

            var setup = await BeginSetupAsync(restricted.Client);
            var secret = setup.Secret;
            using var enable = await restricted.Client.PostAsJsonAsync(
                "/api/v1/auth/me/two-factor/enable", new { setup.SetupId, Code = Code(secret, clock) });
            Assert.Equal(HttpStatusCode.OK, enable.StatusCode);

            // 同一个 Cookie 下一个请求即不再受限：不换发 Cookie，也就没有"旧的受限 Cookie"要作废
            Assert.False(enable.Headers.TryGetValues("Set-Cookie", out var setCookies) &&
                setCookies.Any(value => value.StartsWith(ProjectWebApplicationFactory.SessionCookieName + "=", StringComparison.Ordinal)));
            Assert.Equal(HttpStatusCode.OK, (await restricted.Client.GetAsync("/api/v1/auth/me/sessions")).StatusCode);
            me = await restricted.Client.GetFromJsonAsync<JsonElement>("/api/v1/auth/me");
            Assert.False(me.GetProperty("twoFactorSetupRequired").GetBoolean());

            Step(clock);
            using var disable = await restricted.Client.PostAsJsonAsync("/api/v1/auth/me/two-factor/disable",
                new { Password, Code = Code(secret, clock) });
            Assert.Equal("Auth:TwoFactorRequiredByPolicy", await ErrorCodeAsync(disable));
        }
        finally
        {
            await RequireTwoFactorAsync(host, false);
        }
    }

    /// <summary>两步验证限制在授权之前拒绝，不能被记成"授权通过之后的业务拒绝"。</summary>
    /// <remarks>
    /// 限制中间件在 <c>UseAuthorization()</c> 之前抛业务异常。补记业务拒绝的中间件紧接授权之后，
    /// 这类请求到不了它；若改放到全局异常处理器里，会把端点的权限策略当成已通过的依据写进记录。
    /// </remarks>
    [Fact]
    public async Task A_restricted_session_rejected_before_authorization_leaves_no_business_failure_record()
    {
        var (host, _) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_noaudit");
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        await RequireTwoFactorAsync(host, true);
        try
        {
            using var restricted = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
            var roleId = Guid.NewGuid();

            using var blocked = await restricted.Client.PutAsJsonAsync(
                $"/api/v1/permissions/grants/roles/{roleId}",
                new { expectedVersion = 0, permissionNames = Array.Empty<string>() });
            Assert.Equal("Auth:TwoFactorSetupRequired", await ErrorCodeAsync(blocked));

            // 管理员自己也没启用两步验证：要求开着时它的会话同样受限，先撤掉要求再查记录
            await RequireTwoFactorAsync(host, false);
            Assert.Empty(await OperationRecordQueries.GetFailuresAsync(
                host, admin.Client, OperationRecordActions.PermissionGrantsReplaced, $"Role/{roleId}"));
        }
        finally
        {
            await RequireTwoFactorAsync(host, false);
        }
    }

    [Fact]
    public async Task Admin_reset_removes_the_second_step()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_reset");
        await EnableForAsync(host, username, clock);

        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var users = await admin.Client.GetFromJsonAsync<JsonElement>($"/api/v1/users?offset=0&limit=10&keyword={username}");
        var user = users.GetProperty("items").EnumerateArray().Single(u => u.GetProperty("username").GetString() == username);
        Assert.True(user.GetProperty("isTwoFactorEnabled").GetBoolean());

        using var reset = await admin.Client.PostAsJsonAsync($"/api/v1/users/{user.GetProperty("id").GetGuid()}/reset-two-factor", new { });
        Assert.Equal(HttpStatusCode.NoContent, reset.StatusCode);

        using var direct = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        Assert.Equal(HttpStatusCode.OK, (await direct.Client.GetAsync("/api/v1/auth/me")).StatusCode);
    }

    // 会话超过有效期：登记第一个因子不做二次验证（还没有因子），要求重新登录
    [Fact]
    public async Task Binding_a_first_factor_from_an_older_session_asks_to_sign_in_again()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_stale_bind");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        clock.Advance(StaleSessionAge);

        using (var bare = await session.Client.PostAsJsonAsync(SetupUrl, new { }))
        {
            Assert.Equal("Auth:SignInAgainRequired", await ErrorCodeAsync(bare));
        }

        using var again = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var setup = await BeginSetupAsync(again.Client);
        await EnableAsync(again.Client, setup, clock);
    }

    // 受限会话（组织要求而本人未启用）只是"受限"，不等于"刚认证过"：开久了同样要重新登录
    [Fact]
    public async Task A_restricted_setup_session_still_needs_a_recent_sign_in()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_stale_required");
        await RequireTwoFactorAsync(host, true);
        try
        {
            using var restricted = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
            clock.Advance(StaleSessionAge);

            using (var bare = await restricted.Client.PostAsJsonAsync(SetupUrl, new { }))
            {
                Assert.Equal("Auth:SignInAgainRequired", await ErrorCodeAsync(bare));
            }

            using var again = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
            var setup = await BeginSetupAsync(again.Client);
            using var enable = await again.Client.PostAsJsonAsync(
                "/api/v1/auth/me/two-factor/enable", new { setup.SetupId, Code = Code(setup.Secret, clock) });
            Assert.Equal(HttpStatusCode.OK, enable.StatusCode);
        }
        finally
        {
            await RequireTwoFactorAsync(host, false);
        }
    }

    // 两个标签页各开始一次设置：只有最近那一次能确认，先开的那一页按"已失效"重来，而不是报"验证码不对"
    [Fact]
    public async Task Only_the_latest_setup_can_be_confirmed()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_two_tabs");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var first = await BeginSetupAsync(session.Client);
        var second = await BeginSetupAsync(session.Client);

        using (var stale = await session.Client.PostAsJsonAsync(
                   "/api/v1/auth/me/two-factor/enable", new { first.SetupId, Code = Code(first.Secret, clock) }))
        {
            Assert.Equal("Auth:TwoFactorSetupExpired", await ErrorCodeAsync(stale));
        }

        await EnableAsync(session.Client, second, clock);
    }

    // 开始设置之后改过口令：凭据变了，之前开始的设置作废
    [Fact]
    public async Task A_setup_started_before_a_password_change_cannot_be_confirmed()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_stamp_bound");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var setup = await BeginSetupAsync(session.Client);

        using (var changed = await session.Client.PostAsJsonAsync("/api/v1/auth/change-password", new
               {
                   CurrentPassword = Password,
                   NewPassword = Password + "2",
                   ConfirmPassword = Password + "2"
               }))
        {
            Assert.Equal(HttpStatusCode.NoContent, changed.StatusCode);
        }

        using var enable = await session.Client.PostAsJsonAsync(
            "/api/v1/auth/me/two-factor/enable", new { setup.SetupId, Code = Code(setup.Secret, clock) });
        Assert.Equal("Auth:TwoFactorSetupExpired", await ErrorCodeAsync(enable));
    }

    // 换绑：出示现有验证器上的码，确认新验证器后旧验证器与旧恢复码一并作废，其他设备退出
    [Fact]
    public async Task Replacing_the_authenticator_retires_the_old_one_and_its_recovery_codes()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_replace");
        using var other = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var original = await BeginSetupAsync(session.Client);
        var oldCodes = await EnableAsync(session.Client, original, clock);
        using var second = await SignInWithCodeAsync(host, username, original.Secret, clock);
        Step(clock);

        var replacement = await BeginSetupAsync(session.Client);
        Step(clock);
        var newCodes = await EnableAsync(session.Client, replacement, clock);

        Assert.Equal(HttpStatusCode.Unauthorized, (await second.GetAsync("/api/v1/auth/me")).StatusCode);
        Step(clock);
        var (_, token) = await PasswordStepAsync(host, username);
        Assert.Equal("Auth:TwoFactorCodeInvalid", await SecondStepErrorAsync(host, token, new { Code = Code(original.Secret, clock) }));
        Assert.Equal("Auth:TwoFactorCodeInvalid", await SecondStepErrorAsync(host, token, new { RecoveryCode = oldCodes[0] }));
        using var signedIn = await SecondStepAsync(host, token, new { RecoveryCode = newCodes[0] });
    }

    // 验证器丢了、组织又强制两步验证：用恢复码登录，再用另一个恢复码换绑，全程不经过"未启用"
    [Fact]
    public async Task A_lost_authenticator_is_replaced_with_recovery_codes_even_when_two_factor_is_required()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_lost_required");
        var oldCodes = await EnableWithCodesAsync(host, username, clock);
        await RequireTwoFactorAsync(host, true);
        try
        {
            var (_, token) = await PasswordStepAsync(host, username);
            using var recovered = await SecondStepAsync(host, token, new { RecoveryCode = oldCodes[0] });

            // 恢复码完成的第二步使会话成为近期多因素：直接换绑
            var replacement = await BeginSetupAsync(recovered);
            var newCodes = await EnableAsync(recovered, replacement, clock);

            var status = await recovered.GetFromJsonAsync<JsonElement>("/api/v1/auth/me/two-factor");
            Assert.True(status.GetProperty("enabled").GetBoolean());
            Assert.Equal(RecoveryCodes.Count, status.GetProperty("recoveryCodesLeft").GetInt32());
            var (_, next) = await PasswordStepAsync(host, username);
            Assert.Equal("Auth:TwoFactorCodeInvalid", await SecondStepErrorAsync(host, next, new { RecoveryCode = oldCodes[2] }));
            Step(clock);
            using var signedIn = await SecondStepAsync(host, next, new { Code = Code(replacement.Secret, clock) });
            Assert.Equal(RecoveryCodes.Count, newCodes.Count);
        }
        finally
        {
            await RequireTwoFactorAsync(host, false);
        }
    }

    // 管理员不能经用户管理重置自己的两步验证：那会绕过停用要的口令与验证码，也绕过组织的强制策略
    [Fact]
    public async Task An_administrator_cannot_reset_their_own_two_factor()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var adminId = await UserIdAsync(admin.Client, "admin");

        using var reset = await admin.Client.PostAsJsonAsync($"/api/v1/users/{adminId}/reset-two-factor", new { });

        Assert.Equal("User:SelfTwoFactorResetForbidden", await ErrorCodeAsync(reset));
    }

    // 管理员会话开久了，重置别人的两步验证要先用自己的口令重新验证：被盗的管理员会话不能直接拆掉别人的第二道门
    [Fact]
    public async Task Resetting_someone_else_from_an_older_admin_session_requires_reverification()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_reset_stale");
        await EnableForAsync(host, username, clock);
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var userId = await UserIdAsync(admin.Client, username);
        clock.Advance(StaleSessionAge);

        using (var bare = await admin.Client.PostAsJsonAsync($"/api/v1/users/{userId}/reset-two-factor", new { }))
        {
            Assert.Equal("Auth:ReauthenticationRequired", await ErrorCodeAsync(bare));
        }

        Assert.True(await IsTwoFactorEnabledAsync(admin.Client, username));
        using (var verified = await admin.Client.PostAsJsonAsync(
                   "/api/v1/auth/me/reauthentication/password", new { Password = ProjectWebApplicationFactory.TestAdminPassword }))
            Assert.True(verified.IsSuccessStatusCode);
        using var reset = await admin.Client.PostAsJsonAsync($"/api/v1/users/{userId}/reset-two-factor", new { });
        Assert.Equal(HttpStatusCode.NoContent, reset.StatusCode);
        Assert.False(await IsTwoFactorEnabledAsync(admin.Client, username));
    }

    // 重发停在提交之前、仍持着锁：登录第二步拿旧恢复码只能等它提交后再读，读到的已是新的一组
    [Fact]
    public async Task Recovery_code_sign_in_waits_for_an_in_flight_regeneration()
    {
        var gate = new RecorderGate(OperationRecordActions.AuthTwoFactorRecoveryCodesRegenerated);
        var waits = new LockWaitProbe();
        var (host, clock) = CreateHost(services => Install(services, gate, waits));
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_consume_regen");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var userId = await CurrentUserIdAsync(session.Client);
        var setup = await BeginSetupAsync(session.Client);
        var secret = setup.Secret;
        var old = await EnableAsync(session.Client, setup, clock);
        Step(clock);
        var (_, token) = await PasswordStepAsync(host, username);
        using var login = PendingSignIn.Client(host, token);

        var regenerate = session.Client.PostAsJsonAsync(RecoveryCodesUrl, new { });
        await gate.Entered;
        waits.Arm(UserCredentialLock.Key(userId));
        var consume = login.PostAsJsonAsync("/api/v1/auth/two-factor", new { RecoveryCode = old[0] });
        await waits.AssertWaitingAsync(consume);
        gate.Release();

        using var regenerated = await regenerate;
        using var consumed = await consume;
        Assert.Equal(HttpStatusCode.OK, regenerated.StatusCode);
        Assert.Equal("Auth:TwoFactorCodeInvalid", await ErrorCodeAsync(consumed));
        var newCode = (await RecoveryCodesOfAsync(regenerated))[0];
        var (_, fresh) = await PasswordStepAsync(host, username);
        using var completed = await SecondStepAsync(host, fresh, new { RecoveryCode = newCode });
        var status = await completed.GetFromJsonAsync<JsonElement>("/api/v1/auth/me/two-factor");
        Assert.Equal(RecoveryCodes.Count - 1, status.GetProperty("recoveryCodesLeft").GetInt32());
    }

    // 受限会话完成设置后沿用原会话：不换发 Cookie、不登记新会话，认证时间仍是登录的那一刻
    [Fact]
    public async Task Completing_setup_from_a_restricted_session_keeps_the_session_and_its_sign_in_time()
    {
        var (host, clock) = CreateHost();
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_same_sid");
        await RequireTwoFactorAsync(host, true);
        try
        {
            var signedInAt = clock.GetUtcNow().UtcDateTime;
            using var restricted = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
            clock.Advance(TimeSpan.FromMinutes(4));

            var setup = await BeginSetupAsync(restricted.Client);
            using var enable = await restricted.Client.PostAsJsonAsync(
                "/api/v1/auth/me/two-factor/enable", new { setup.SetupId, Code = Code(setup.Secret, clock) });
            Assert.Equal(HttpStatusCode.OK, enable.StatusCode);

            var sessions = (await restricted.Client.GetFromJsonAsync<JsonElement>("/api/v1/auth/me/sessions")).EnumerateArray().ToList();
            var current = Assert.Single(sessions);
            Assert.True(current.GetProperty("isCurrent").GetBoolean());
            Assert.True(current.GetProperty("creationTime").GetDateTime() <= signedInAt.AddSeconds(1),
                "completing setup must keep the session created at sign-in, not register a new one");

            // 离登录已超过有效期、离完成设置还没有：换邮箱要二次验证，说明认证时间没有被设置推后
            clock.Advance(TimeSpan.FromMinutes(11));
            using var change = await restricted.Client.PutAsJsonAsync("/api/v1/auth/me",
                new { Username = username, Email = $"later-{username}@example.test" });
            Assert.Equal("Auth:RecentVerificationRequired", await ErrorCodeAsync(change));
        }
        finally
        {
            await RequireTwoFactorAsync(host, false);
        }
    }

    // 受限会话只放行完成设置所需的接口：改资料（含换邮箱）不在其中
    [Fact]
    public async Task A_restricted_session_cannot_change_the_profile()
    {
        var (host, _) = CreateHost();
        using var _host = host;
        var username = await CreateUserAsync(host, "tfa_no_profile");
        await RequireTwoFactorAsync(host, true);
        try
        {
            using var restricted = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
            using var change = await restricted.Client.PutAsJsonAsync("/api/v1/auth/me",
                new { Username = username, Email = $"attacker-{username}@example.test" });
            Assert.Equal(HttpStatusCode.Forbidden, change.StatusCode);
            Assert.Equal("Auth:TwoFactorSetupRequired", await ErrorCodeAsync(change));
        }
        finally
        {
            await RequireTwoFactorAsync(host, false);
        }
    }

    // 第二步停在登记会话之前、持着凭据锁：同时改口令要等它登记完再撤销，第二步得到的会话随改口令失效
    [Fact]
    public async Task A_password_change_waits_for_an_in_flight_second_step_and_revokes_its_session()
    {
        var gate = new RecorderGate(OperationRecordActions.AuthLoginSucceeded) { Armed = false };
        var waits = new LockWaitProbe();
        var (host, clock) = CreateHost(services => Install(services, gate, waits));
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_pwd_race");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var userId = await CurrentUserIdAsync(session.Client);
        var setup = await BeginSetupAsync(session.Client);
        await EnableAsync(session.Client, setup, clock);
        Step(clock);
        var (_, token) = await PasswordStepAsync(host, username);
        var login = PendingSignIn.Client(host, token);

        gate.Armed = true;
        var secondStep = login.PostAsJsonAsync("/api/v1/auth/two-factor", new { Code = Code(setup.Secret, clock) });
        await gate.Entered;
        waits.Arm(UserCredentialLock.Key(userId));
        var change = session.Client.PostAsJsonAsync(
            "/api/v1/auth/change-password", new { CurrentPassword = Password, NewPassword = Password + "1", ConfirmPassword = Password + "1" });
        await waits.AssertWaitingAsync(change);
        gate.Release();

        using (var signedIn = await secondStep)
        {
            Assert.Equal(HttpStatusCode.NoContent, signedIn.StatusCode);
            login.DefaultRequestHeaders.Remove("Cookie");
            login.DefaultRequestHeaders.Add("Cookie", CookieOf(signedIn));
        }
        using (var changed = await change)
            Assert.Equal(HttpStatusCode.NoContent, changed.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await login.GetAsync("/api/v1/auth/me")).StatusCode);
        login.Dispose();
    }

    // 管理员重置与本人重发改的是同一份凭据：重置要等重发提交后再读，最终一定是停用状态，
    // 不能被重发晚到的写入改回"已启用"
    [Fact]
    public async Task Admin_reset_waits_for_an_in_flight_regeneration_and_leaves_two_factor_off()
    {
        var gate = new RecorderGate(OperationRecordActions.AuthTwoFactorRecoveryCodesRegenerated);
        var waits = new LockWaitProbe();
        var (host, clock) = CreateHost(services => Install(services, gate, waits));
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_reset_race");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var setup = await BeginSetupAsync(session.Client);
        var secret = setup.Secret;
        await EnableAsync(session.Client, setup, clock);
        Step(clock);
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var userId = await UserIdAsync(admin.Client, username);

        var regenerate = session.Client.PostAsJsonAsync(RecoveryCodesUrl, new { });
        await gate.Entered;
        waits.Arm(UserCredentialLock.Key(userId));
        var reset = admin.Client.PostAsJsonAsync($"/api/v1/users/{userId}/reset-two-factor", new { });
        await waits.AssertWaitingAsync(reset);
        gate.Release();

        using var regenerated = await regenerate;
        using var resetResponse = await reset;
        Assert.Equal(HttpStatusCode.OK, regenerated.StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, resetResponse.StatusCode);
        Assert.False(await IsTwoFactorEnabledAsync(admin.Client, username));
        using var direct = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        Assert.Equal(HttpStatusCode.OK, (await direct.Client.GetAsync("/api/v1/auth/me")).StatusCode);
    }

    // 调用期失败：成功记录在提交之前就抛出，整个工作单元回滚——新恢复码没有落库、旧的一组仍然可用，
    // 也没有留下成功记录。
    // 这与"提交之后才写出"的失败不同：数据库存储的成功记录随业务同一事务提交，日志存储在提交后写出、
    // 写不出只报告不回滚（见框架 operation-records 文档），那一类由组件自己的测试覆盖
    [Fact]
    public async Task Regeneration_rolls_back_codes_when_the_success_record_fails()
    {
        var gate = new RecorderGate(OperationRecordActions.AuthTwoFactorRecoveryCodesRegenerated) { Fail = true };
        var (host, clock) = CreateHost(services => gate.Install(services));
        using var _ = host;
        var username = await CreateUserAsync(host, "tfa_regen_rollback");
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var setup = await BeginSetupAsync(session.Client);
        var secret = setup.Secret;
        var old = await EnableAsync(session.Client, setup, clock);
        Step(clock);
        gate.Release();

        using (var failed = await session.Client.PostAsJsonAsync(RecoveryCodesUrl, new { }))
        {
            Assert.Equal(HttpStatusCode.InternalServerError, failed.StatusCode);
        }

        // 旧的一组还在：用其中一个完成登录第二步
        var (_, token) = await PasswordStepAsync(host, username);
        using var signedInWithOldCode = await SecondStepAsync(host, token, new { RecoveryCode = old[0] });

        gate.Fail = false;
        using var retried = await session.Client.PostAsJsonAsync(RecoveryCodesUrl, new { });
        Assert.Equal(HttpStatusCode.OK, retried.StatusCode);
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var userId = await UserIdAsync(admin.Client, username);
        Assert.Equal(1, await OperationRecordQueries.CountSucceededAsync(
            host, admin.Client, OperationRecordActions.AuthTwoFactorRecoveryCodesRegenerated, userId.ToString()));
    }

    private const string RecoveryCodesUrl = "/api/v1/auth/me/two-factor/recovery-codes";
    private const string SetupUrl = "/api/v1/auth/me/two-factor/setup";

    /// <summary>超出"刚认证过"的窗口。</summary>
    private static readonly TimeSpan StaleSessionAge = TimeSpan.FromMinutes(16);

    private sealed record Setup(Guid SetupId, string Secret);

    /// <summary>
    /// 包住真实记录器：指定动作的成功记录停在调用处等放行（或直接抛出）。成功记录在工作单元提交之前调用，
    /// 停在这里等于让业务持着锁、尚未提交，用来把并发交错固定下来，而不是碰运气。
    /// </summary>
    private sealed class RecorderGate(string action)
    {
        private readonly TaskCompletionSource _entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public bool Fail { get; set; }

        /// <summary>为 false 时不拦：准备阶段也会经过同一个动作（登录成功）时先关掉，到要拦的那一步再打开。</summary>
        public bool Armed { get; set; } = true;

        public Task Entered => _entered.Task.WaitAsync(TimeSpan.FromSeconds(30));

        public void Release() => _release.TrySetResult();

        public void Install(IServiceCollection services)
        {
            var descriptor = services.Last(x => x.ServiceType == typeof(IOperationRecorder));
            services.Remove(descriptor);
            services.AddTransient<IOperationRecorder>(sp => new Recorder(this, (IOperationRecorder)(
                descriptor.ImplementationFactory?.Invoke(sp)
                ?? ActivatorUtilities.CreateInstance(sp, descriptor.ImplementationType!))));
        }

        private async Task PassAsync(string recorded)
        {
            if (recorded != action || !Armed)
            {
                return;
            }

            Armed = false;

            _entered.TrySetResult();
            // 用例在放行之前失败时不能把请求永远挂着（它持着凭据锁）：等待有上限，到时照常往下走
            try
            {
                await _release.Task.WaitAsync(TimeSpan.FromSeconds(30));
            }
            catch (TimeoutException)
            {
            }
            if (Fail)
            {
                throw new InvalidOperationException("Injected success record failure.");
            }
        }

        private sealed class Recorder(RecorderGate gate, IOperationRecorder inner) : IOperationRecorder
        {
            public async Task RecordSucceededAsync(
                string action, OperationTarget target, string authorizationBasis, CancellationToken cancellationToken = default)
            {
                await gate.PassAsync(action);
                await inner.RecordSucceededAsync(action, target, authorizationBasis, cancellationToken);
            }

            public async Task RecordSucceededAsync(
                string action, OperationTarget target, OperationActor actor, string authorizationBasis,
                CancellationToken cancellationToken = default)
            {
                await gate.PassAsync(action);
                await inner.RecordSucceededAsync(action, target, actor, authorizationBasis, cancellationToken);
            }

            public Task RecordFailedAsync(
                string action, OperationTarget target, string authorizationBasis, OperationFailure failure = default)
                => inner.RecordFailedAsync(action, target, authorizationBasis, failure);
        }
    }

    // 交错门停在提交之前、持着凭据锁；另一个请求在同一把锁上开始等待时由探针发出信号
    private static void Install(IServiceCollection services, RecorderGate gate, LockWaitProbe waits)
    {
        gate.Install(services);
        waits.Install(services);
    }

    private static async Task<Guid> CurrentUserIdAsync(HttpClient client) =>
        (await client.GetFromJsonAsync<JsonElement>("/api/v1/auth/me")).GetProperty("id").GetGuid();

    private static async Task<List<string>> RecoveryCodesOfAsync(HttpResponseMessage response)
    {
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.GetProperty("recoveryCodes").EnumerateArray().Select(c => c.GetString()!).ToList();
    }

    private static async Task<JsonElement> ManagedUserAsync(HttpClient admin, string username)
    {
        var users = await admin.GetFromJsonAsync<JsonElement>($"/api/v1/users?offset=0&limit=10&keyword={username}");
        return users.GetProperty("items").EnumerateArray().Single(u => u.GetProperty("username").GetString() == username);
    }

    private static async Task<Guid> UserIdAsync(HttpClient admin, string username) =>
        (await ManagedUserAsync(admin, username)).GetProperty("id").GetGuid();

    private static async Task<bool> IsTwoFactorEnabledAsync(HttpClient admin, string username) =>
        (await ManagedUserAsync(admin, username)).GetProperty("isTwoFactorEnabled").GetBoolean();

    private (WebApplicationFactory<Program> Host, FakeTimeProvider Clock) CreateHost(Action<IServiceCollection>? configure = null)
    {
        // 从此刻起步：缓存条目按真实时钟回收，假时钟落在过去会让刚写入的挑战被缓存当成已过期。
        // 替换的是 TimeProvider，应用时钟（IClock）与 Cookie、OpenIddict 一并跟随
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(clock);
            configure?.Invoke(services);
        }));
        return (host, clock);
    }

    private async Task<List<string>> EnableWithCodesAsync(WebApplicationFactory<Program> host, string username, FakeTimeProvider clock)
    {
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var setup = await BeginSetupAsync(session.Client);
        return await EnableAsync(session.Client, setup, clock);
    }

    private static async Task<HttpClient> SignInWithCodeAsync(
        WebApplicationFactory<Program> host, string username, string secret, FakeTimeProvider clock)
    {
        Step(clock);
        var (_, token) = await PasswordStepAsync(host, username);
        return await SecondStepAsync(host, token, new { Code = Code(secret, clock) });
    }

    private async Task<string> EnableForAsync(WebApplicationFactory<Program> host, string username, FakeTimeProvider clock)
    {
        using var session = await ProjectWebApplicationFactory.LoginAsync(host, username, Password);
        var setup = await BeginSetupAsync(session.Client);
        var secret = setup.Secret;
        await EnableAsync(session.Client, setup, clock);
        return secret;
    }

    /// <summary>开始一次设置（首次启用，或在近期多因素会话里换绑）。</summary>
    private static async Task<Setup> BeginSetupAsync(HttpClient client)
    {
        using var response = await client.PostAsJsonAsync("/api/v1/auth/me/two-factor/setup", new { });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.StartsWith("otpauth://totp/", body.RootElement.GetProperty("otpAuthUri").GetString());
        return new Setup(body.RootElement.GetProperty("setupId").GetGuid(), body.RootElement.GetProperty("secret").GetString()!);
    }

    /// <summary>经二次验证端点把会话升为多因素（先取方式，建立本会话的挑战）。</summary>
    private static async Task StepUpAsync(HttpClient client, object input)
    {
        using (var begin = await client.GetAsync("/api/v1/auth/step-up"))
            Assert.Equal(HttpStatusCode.OK, begin.StatusCode);
        using var completed = await client.PostAsJsonAsync("/api/v1/auth/step-up", input);
        Assert.True(completed.IsSuccessStatusCode, await completed.Content.ReadAsStringAsync());
    }

    private static async Task<List<string>> EnableAsync(HttpClient client, Setup setup, FakeTimeProvider clock)
    {
        using var response = await client.PostAsJsonAsync(
            "/api/v1/auth/me/two-factor/enable", new { setup.SetupId, Code = Code(setup.Secret, clock) });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.GetProperty("recoveryCodes").EnumerateArray().Select(c => c.GetString()!).ToList();
    }

    private static async Task<(HttpResponseMessage Response, string Token)> PasswordStepAsync(
        WebApplicationFactory<Program> host, string username)
    {
        using var client = ProjectWebApplicationFactory.CreateProjectClient(host);
        var response = await client.PostAsJsonAsync(
            "/api/v1/auth/session-login", new { UsernameOrEmail = username, Password });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.True(body.RootElement.GetProperty("requiresTwoFactor").GetBoolean());
        return (response, PendingSignIn.Read(host, response) ?? throw new InvalidOperationException("The first step wrote no pending sign-in cookie."));
    }

    /// <summary>带着待完成登录的临时 Cookie 提交第二步；返回只带会话 Cookie 的客户端。</summary>
    private static async Task<HttpClient> SecondStepAsync(WebApplicationFactory<Program> host, string pending, object input)
    {
        var client = PendingSignIn.Client(host, pending);
        using var response = await client.PostAsJsonAsync("/api/v1/auth/two-factor", input);
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        client.DefaultRequestHeaders.Remove("Cookie");
        client.DefaultRequestHeaders.Add("Cookie", CookieOf(response));
        return client;
    }

    private static async Task<string?> SecondStepErrorAsync(WebApplicationFactory<Program> host, string pending, object input)
    {
        using var client = PendingSignIn.Client(host, pending);
        using var response = await client.PostAsJsonAsync("/api/v1/auth/two-factor", input);
        Assert.False(response.IsSuccessStatusCode);
        return await ErrorCodeAsync(response);
    }

    private static async Task<string?> ErrorCodeAsync(HttpResponseMessage response)
    {
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
    }

    // 只取写入值的 Cookie：第二步通过的响应同时删掉临时 Cookie
    private static string CookieOf(HttpResponseMessage response) =>
        string.Join("; ", response.Headers.GetValues("Set-Cookie").Select(value => value.Split(';', 2)[0]).Where(pair => !pair.EndsWith('=')));

    private static string Code(string secret, FakeTimeProvider clock) =>
        Totp.ComputeCode(Totp.ParseSecret(secret)!, Totp.TimeStepAt(clock.GetUtcNow()));

    private static async Task<string> CreateUserAsync(WebApplicationFactory<Program> host, string prefix)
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
        return username;
    }

    // 直接写宿主的"要求两步验证"：它对已有会话即时生效，没启用两步验证的管理员会话写入后就受限了
    private static Task RequireTwoFactorAsync(WebApplicationFactory<Program> host, bool required) =>
        ProjectWebApplicationFactory.SetTenantSettingAsync(
            host, SettingConstant.Security.RequireTwoFactor, required ? "true" : null);

    /// <summary>推进一个验证码步长。</summary>
    private static void Step(FakeTimeProvider clock) => clock.Advance(TimeSpan.FromSeconds(Totp.StepSeconds));
}
