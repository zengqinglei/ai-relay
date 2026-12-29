using System.Globalization;
using System.Security.Claims;
using AiRelay.Application.Auth.Policies;
using AiRelay.Application.Auth.SignIn;
using AiRelay.Application.Settings.Provider;
using AiRelay.Domain.Auth.Errors;
using Leistd.ExceptionHandling;
using Leistd.Security.Claims;
using Leistd.Security.Users;
using Leistd.Settings.Resolution;
using Leistd.Timing;

namespace AiRelay.UnitTests.Application;

/// <summary>近期验证里只看会话与策略的分支：多因素且在有效期内直接放行、开关关闭时管理他人放行、登记第一个因子只看认证时刻；策略读取的回退。</summary>
/// <remarks>
/// 需要读本人账号（是否有第二因子、有没有口令）的分支走真实数据库，由集成测试覆盖。这里用不到的依赖传空，
/// 走到它们即说明判定在不该读账号的地方读了账号。
/// </remarks>
public class ReauthenticationGuardTests
{
    private static readonly DateTime Now = new(2026, 10, 15, 12, 0, 0, DateTimeKind.Utc);
    private static readonly TimeSpan Window = TimeSpan.FromMinutes(5);

    [Fact]
    public async Task A_multi_factor_session_within_the_window_needs_nothing_more()
    {
        await Guard(authenticatedAt: Now - Window, multiFactor: true).EnsureRecentAsync();
    }

    [Fact]
    public async Task Turning_the_switch_off_lets_managing_others_through_without_reading_the_account()
    {
        await Guard(authenticatedAt: null, multiFactor: false, enabled: false).EnsureRecentForOthersAsync();
    }

    [Fact]
    public async Task Enrolling_a_first_factor_needs_only_a_recent_sign_in()
    {
        await Guard(authenticatedAt: Now - Window, multiFactor: false).EnsureRecentSignInAsync();
    }

    [Fact]
    public async Task Enrolling_a_first_factor_after_the_window_asks_to_sign_in_again()
    {
        var error = await Assert.ThrowsAsync<BusinessException>(() =>
            Guard(authenticatedAt: Now - Window - TimeSpan.FromSeconds(1), multiFactor: true).EnsureRecentSignInAsync());

        Assert.Equal(AuthErrorCodes.SignInAgainRequired, error.Code);
    }

    [Fact]
    public async Task The_window_follows_the_configured_policy()
    {
        var guard = Guard(authenticatedAt: Now - TimeSpan.FromMinutes(2), multiFactor: false, window: TimeSpan.FromMinutes(1));

        var error = await Assert.ThrowsAsync<BusinessException>(() => guard.EnsureRecentSignInAsync());

        Assert.Equal(AuthErrorCodes.SignInAgainRequired, error.Code);
    }

    [Fact]
    public async Task An_impersonated_session_enrolling_a_first_factor_is_asked_to_stop_impersonating()
    {
        var error = await Assert.ThrowsAsync<BusinessException>(() =>
            Guard(authenticatedAt: Now, multiFactor: false, impersonated: true).EnsureRecentSignInAsync());

        Assert.Equal(AuthErrorCodes.ImpersonationRequiresOwnSession, error.Code);
    }

    [Theory]
    [InlineData(null, "true", 5, true)]
    [InlineData("12", "false", 12, false)]
    [InlineData("0", "true", 5, true)]
    [InlineData("61", "true", 5, true)]
    public async Task The_policy_falls_back_to_the_default_window_when_the_stored_value_is_out_of_range(
        string? stored, string enabled, int expectedMinutes, bool expectedEnabled)
    {
        var settings = new DictionarySettingProvider(new Dictionary<string, string?>
        {
            [SettingConstant.Security.RecentVerificationEnabled] = enabled,
            [SettingConstant.Security.RecentVerificationWindowMinutes] =
                stored ?? SettingConstant.Security.DefaultRecentVerificationWindowMinutes.ToString(CultureInfo.InvariantCulture)
        });

        var policy = await new RecentVerificationPolicyProvider(settings).GetAsync();

        Assert.Equal(TimeSpan.FromMinutes(expectedMinutes), policy.Window);
        Assert.Equal(expectedEnabled, policy.Enabled);
    }

    private static ReauthenticationGuard Guard(
        DateTime? authenticatedAt,
        bool multiFactor,
        bool enabled = true,
        TimeSpan? window = null,
        bool impersonated = false)
    {
        var claims = new List<Claim>();
        if (authenticatedAt is { } at)
        {
            claims.Add(new Claim(SessionIssuer.AuthenticationTimeClaimType,
                new DateTimeOffset(at).ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture)));
        }

        if (multiFactor)
        {
            claims.Add(MultiFactorClaims.Create());
        }

        if (impersonated)
        {
            claims.Add(new Claim(CustomClaimTypes.ImpersonatorUserId, Guid.NewGuid().ToString()));
        }

        return new ReauthenticationGuard(
            recentVerificationPolicy: new FixedPolicy(new RecentVerificationPolicy(enabled, window ?? Window)),
            loginSecurityPolicy: null!,
            twoFactorMethods: null!,
            accessFailureCounter: null!,
            operationRecorder: null!,
            userDomainService: null!,
            userRepository: null!,
            unitOfWorkManager: null!,
            currentUser: new ClaimsCurrentUser(Guid.NewGuid(), claims),
            clock: new FixedClock(Now));
    }

    private sealed class FixedPolicy(RecentVerificationPolicy policy) : IRecentVerificationPolicyProvider
    {
        public Task<RecentVerificationPolicy> GetAsync(CancellationToken cancellationToken = default) => Task.FromResult(policy);
    }

    private sealed class DictionarySettingProvider(IReadOnlyDictionary<string, string?> values) : ISettingProvider
    {
        public Task<string?> GetOrNullAsync(string name, CancellationToken cancellationToken = default) =>
            Task.FromResult(values.GetValueOrDefault(name));

        public Task<string?> GetOrNullForUserAsync(string name, string userId, CancellationToken cancellationToken = default) =>
            GetOrNullAsync(name, cancellationToken);

        public Task<T?> GetAsync<T>(string name, CancellationToken cancellationToken = default) =>
            Task.FromResult(values.GetValueOrDefault(name) is { } value
                ? (T?)Convert.ChangeType(value, typeof(T), CultureInfo.InvariantCulture)
                : default);

        public Task<IReadOnlyDictionary<string, string?>> GetAllAsync(
            bool visibleToClientsOnly = false,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(values);
    }

    private sealed class ClaimsCurrentUser(Guid id, IReadOnlyList<Claim> claims) : ICurrentUser
    {
        public bool IsAuthenticated => true;
        public string? SubjectId => Id.ToString();
        public Guid? Id { get; } = id;
        public Guid? TenantId => null;
        public string? Username => null;
        public string? Name => null;
        public string? Email => null;
        public Claim? FindClaim(string claimType) => claims.FirstOrDefault(claim => claim.Type == claimType);
        public IReadOnlyList<Claim> FindClaims(string claimType) => claims.Where(claim => claim.Type == claimType).ToList();
        public bool IsInRole(string role) => false;
    }

    private sealed class FixedClock(DateTime now) : IClock
    {
        public DateTime Now { get; } = now;
        public DateTime Normalize(DateTime dateTime) => dateTime;
    }
}
