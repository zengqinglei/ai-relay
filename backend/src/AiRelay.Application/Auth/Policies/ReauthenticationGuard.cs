using AiRelay.Application.Auth.SignIn;
using AiRelay.Application.Auth.TwoFactor;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Domain.Auth.Errors;
using AiRelay.Domain.Users.DomainServices;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Users.Errors;
using AiRelay.Domain.Users.ValueObjects;
using Leistd.Ddd.Domain.Repositories;
using Leistd.ExceptionHandling;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using Leistd.Security.Claims;
using Leistd.Security.Users;
using Leistd.Timing;
using Leistd.UnitOfWork;

namespace AiRelay.Application.Auth.Policies;

/// <summary>敏感操作前的近期验证：看会话本身是否刚完成过多因素认证，不再随请求出示凭证。</summary>
/// <remarks>
/// <para><b>判定只看会话。</b>会话 Cookie 带多因素标记（<c>amr=mfa</c>，见 <see cref="MultiFactorClaims"/>）且认证时刻
/// （<c>auth_time</c>）在 <see cref="RecentVerificationPolicy.Window"/> 内即放行。不满足时由界面经二次验证端点
/// （<c>POST /api/v1/auth/step-up</c>）把当前会话就地升为多因素、认证时刻改为此刻，再重发原请求。</para>
/// <para><b>没有第二因子的本人</b>（组织也没要求两步验证）只看认证时刻：不强迫为了一次操作去登记因子；
/// 超出有效期时有本地口令的用口令重新验证（<see cref="VerifyPasswordAsync"/>），只有外部登录的重新登录。</para>
/// <para><b>凭据按本人查。</b>工作区会话的主体是成员投影，判定第二因子与口令时按 <c>home_sub</c> 查宿主账号；
/// 用哪个租户的策略仍按当前工作区。模拟登录签发的会话不算近期验证过：那是发起人认证的时刻。</para>
/// <para>只判定 HTTP 请求里的登录主体：没有登录主体的进程内调用直接放行。</para>
/// <para><b>失败计数与锁定</b>只发生在真正比对凭证的地方：口令重新验证与二次验证端点，与登录共用
/// <see cref="IAccessFailureCounter"/>。会话判定本身没有可猜的东西，不计数。</para>
/// </remarks>
internal interface IReauthenticationGuard
{
    /// <summary>锁定期内直接拒绝，不进入校验。必须在比对口令或验证码<b>之前</b>调用。</summary>
    Task EnsureAllowedAsync(User user, CancellationToken cancellationToken = default);

    /// <summary>始终要求近期验证，不受开关影响：本人账户安全、机器客户端与服务 API、敏感操作二次验证设置本身。</summary>
    /// <exception cref="BusinessException">
    /// 有第二因子而会话不满足：<see cref="AuthErrorCodes.RecentVerificationRequired"/>；组织要求两步验证而本人没有因子：
    /// <see cref="AuthErrorCodes.TwoFactorSetupRequired"/>；没有因子且超出有效期：有本地口令为
    /// <see cref="AuthErrorCodes.ReauthenticationRequired"/>，否则 <see cref="AuthErrorCodes.SignInAgainRequired"/>。
    /// </exception>
    Task EnsureRecentAsync(CancellationToken cancellationToken = default);

    /// <summary>管理他人的敏感操作：开关（<c>Security.RecentVerification.Enabled</c>）关闭时放行，否则同 <see cref="EnsureRecentAsync"/>。</summary>
    Task EnsureRecentForOthersAsync(CancellationToken cancellationToken = default);

    /// <summary>登记第一个因子：认证时刻在有效期内即可，不要求多因素（此时还没有因子）；超出时以
    /// <see cref="AuthErrorCodes.SignInAgainRequired"/> 要求重新登录。</summary>
    Task EnsureRecentSignInAsync(CancellationToken cancellationToken = default);

    /// <summary>没有第二因子的本人用口令重新验证：错误计入登录锁定，通过后由调用方刷新会话的认证时刻。</summary>
    /// <remarks>有第二因子（应走二次验证）或没有本地口令时以 <see cref="AuthErrorCodes.ReauthenticationMethodUnavailable"/> 拒绝且不计数。</remarks>
    Task VerifyPasswordAsync(string password, CancellationToken cancellationToken = default);

    /// <summary>登记一次再认证失败（计数、必要时锁定、留下审计），并<b>返回该抛给调用方的异常</b>。</summary>
    /// <remarks>
    /// 这一次恰好触发锁定时，答案不再是"口令不正确"而是"已锁定"——与登录页一致。用法固定是 <c>throw await guard.RejectAsync(...)</c>。
    /// </remarks>
    /// <param name="user">当前用户。</param>
    /// <param name="action">业务动作码，与该操作成功路径使用的值逐字一致。</param>
    /// <param name="failureCode">失败原因码。</param>
    /// <param name="failureMessage">未触发锁定时向调用方公开的安全文案。</param>
    /// <param name="cancellationToken">取消令牌。</param>
    Task<BusinessException> RejectAsync(
        User user,
        string action,
        string failureCode,
        string failureMessage,
        CancellationToken cancellationToken = default);
}

/// <inheritdoc cref="IReauthenticationGuard" />
internal sealed class ReauthenticationGuard(
    IRecentVerificationPolicyProvider recentVerificationPolicy,
    ILoginSecurityPolicyProvider loginSecurityPolicy,
    TwoFactorMethodResolver twoFactorMethods,
    IAccessFailureCounter accessFailureCounter,
    IOperationRecorder operationRecorder,
    UserDomainService userDomainService,
    IRepository<User, Guid> userRepository,
    IUnitOfWorkManager unitOfWorkManager,
    ICurrentUser currentUser,
    IClock clock) : IReauthenticationGuard
{
    /// <inheritdoc />
    public Task EnsureAllowedAsync(User user, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(user);
        var now = clock.Now;
        if (user.GetAccessStatus(now) == UserAccessStatus.LockedOut)
        {
            throw SessionIssuer.LockedOut(user, now);
        }

        return Task.CompletedTask;
    }

    /// <inheritdoc />
    public async Task EnsureRecentAsync(CancellationToken cancellationToken = default) =>
        await EnsureRecentCoreAsync(await recentVerificationPolicy.GetAsync(cancellationToken), cancellationToken);

    /// <inheritdoc />
    public async Task EnsureRecentForOthersAsync(CancellationToken cancellationToken = default)
    {
        var policy = await recentVerificationPolicy.GetAsync(cancellationToken);
        if (policy.Enabled)
        {
            await EnsureRecentCoreAsync(policy, cancellationToken);
        }
    }

    /// <inheritdoc />
    public async Task EnsureRecentSignInAsync(CancellationToken cancellationToken = default)
    {
        // 模拟会话登记首个因子同样要结束模拟：「重新登录」会走退出流程，绕过能恢复原会话的结束模拟入口
        ThrowIfImpersonated();
        if (!IsWithin((await recentVerificationPolicy.GetAsync(cancellationToken)).Window))
        {
            throw SignInAgain();
        }
    }

    /// <inheritdoc />
    public async Task VerifyPasswordAsync(string password, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrEmpty(password);
        var owner = await ReadCredentialOwnerAsync(cancellationToken);
        // 有第二因子的人要走二次验证：口令验证只刷新认证时刻、不带多因素，放行不了他，也不该算一次猜错
        if (owner.HasSecondFactor || !owner.User.HasLocalPassword)
        {
            throw new BusinessException(
                AuthErrorCodes.ReauthenticationMethodUnavailable, "This verification method isn't available for your account.");
        }

        await EnsureAllowedAsync(owner.User, cancellationToken);
        if (userDomainService.VerifyCurrentPassword(owner.User, password))
        {
            return;
        }

        // 口令重新验证与登录同性质，失败按登录失败留痕
        throw await RejectAsync(
            owner.User,
            OperationRecordActions.AuthLoginFailed,
            SecurityErrorCodes.CurrentPasswordIncorrect,
            "The current password is incorrect.",
            cancellationToken);
    }

    /// <inheritdoc />
    public async Task<BusinessException> RejectAsync(
        User user,
        string action,
        string failureCode,
        string failureMessage,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(user);
        var outcome = await accessFailureCounter.CountAsync(user.Id, cancellationToken);
        if (outcome.User is not { } counted)
        {
            // 行在本次请求中途被删了：没有计数，也没有可留审计的目标。按原样拒绝即可
            return new BusinessException(failureCode, failureMessage);
        }

        await operationRecorder.RecordFailedAsync(
            action,
            OperationTarget.For(counted.Id, counted.DisplayName ?? counted.Username),
            // 与登录侧不同：此刻主体已建立，是本人在对自己做这件事
            OperationRecordAuthorizations.AuthenticatedSelf,
            OperationFailure.FromCode(failureCode));

        if (!outcome.LockoutTriggered)
        {
            return new BusinessException(failureCode, failureMessage);
        }

        await accessFailureCounter.RecordLockoutAsync(
            counted, OperationRecordAuthorizations.AuthenticatedSelf, cancellationToken);

        // 取刚提交的那一行，不是调用方手里的陈旧实例
        return SessionIssuer.LockedOut(counted, clock.Now);
    }

    private async Task EnsureRecentCoreAsync(RecentVerificationPolicy policy, CancellationToken cancellationToken)
    {
        // 没有登录主体的进程内调用（初始化、后台任务、测试夹具）不是"拿到会话的人"，不判定
        if (currentUser.Id is null)
        {
            return;
        }

        ThrowIfImpersonated();
        var recent = IsWithin(policy.Window);
        if (recent && currentUser.FindClaims(MultiFactorClaims.AuthenticationMethodsClaimType)
                .Any(claim => claim.Value == MultiFactorClaims.MultiFactorMethod))
        {
            return;
        }

        var owner = await ReadCredentialOwnerAsync(cancellationToken);
        if (owner.HasSecondFactor)
        {
            throw new BusinessException(AuthErrorCodes.RecentVerificationRequired, "Verify it's you to continue.");
        }

        if (owner.RequireTwoFactor)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorSetupRequired, "Set up two-factor authentication before continuing.");
        }

        if (recent)
        {
            return;
        }

        throw owner.User.HasLocalPassword
            ? new BusinessException(AuthErrorCodes.ReauthenticationRequired, "Confirm it's you to continue.")
            : SignInAgain();
    }

    /// <summary>当前会话背后的本人账号，以及他此刻能否完成二次验证、组织是否要求两步验证。</summary>
    /// <remarks>
    /// 第二因子按二次验证端点同一个解析器判定：开着第二步却暂时一种都用不了（<see cref="TwoFactorMethodOptions.Refusal"/>）
    /// 也算有因子，由二次验证端点给出具体原因；组织关掉的邮箱验证码不算。工作区会话在宿主上下文里读本人账号与其所在组织的策略。
    /// </remarks>
    private async Task<CredentialOwner> ReadCredentialOwnerAsync(CancellationToken cancellationToken)
    {
        var userId = currentUser.Id
            ?? throw new InvalidOperationException("Recent verification is checked for a signed-in user only.");
        const bool isHome = false;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);
        var user = await userRepository.GetByIdAsync(userId, cancellationToken)
            ?? throw new BusinessException(UserErrorCodes.NotFound, $"User {userId} not found.").WithData("Id", userId);
        var methods = await twoFactorMethods.ResolveForSignInAsync(user, false, cancellationToken);
        var requireTwoFactor = (await loginSecurityPolicy.GetAsync(cancellationToken)).RequireTwoFactor;
        await unit.CompleteAsync(cancellationToken);
        return new CredentialOwner(user, isHome, methods.RequiresSecondStep || methods.Refusal is not null, requireTwoFactor);
    }

    private bool IsWithin(TimeSpan window)
    {
        if (currentUser.FindClaim(CustomClaimTypes.ImpersonatorUserId) is not null ||
            SessionIssuer.ReadAuthenticationTime(currentUser.FindClaim(SessionIssuer.AuthenticationTimeClaimType)) is not { } authenticatedAt)
        {
            return false;
        }

        var now = new DateTimeOffset(DateTime.SpecifyKind(clock.Now, DateTimeKind.Utc));
        return now - authenticatedAt <= window;
    }

    // 模拟会话的二次验证永远不算数：直接说明要用本人会话，不弹一个过不去的确认身份框
    private void ThrowIfImpersonated()
    {
        if (currentUser.FindClaim(CustomClaimTypes.ImpersonatorUserId) is not null)
        {
            throw new BusinessException(AuthErrorCodes.ImpersonationRequiresOwnSession, "This action needs your own session.");
        }
    }

    private static BusinessException SignInAgain() =>
        new(AuthErrorCodes.SignInAgainRequired, "Sign in again to continue.");

    private sealed record CredentialOwner(User User, bool IsHome, bool HasSecondFactor, bool RequireTwoFactor);
}
