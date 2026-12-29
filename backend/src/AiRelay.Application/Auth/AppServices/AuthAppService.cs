using Leistd.MultiTenancy.Extensions;
using AiRelay.Application.Auth.Captcha;
using AiRelay.Application.Auth.SignIn;
using AiRelay.Domain.Auth.Errors;
using AiRelay.Application.Auth.EmailVerification;
using Leistd.Security.OneTimeCodes.VerificationCodes;
using Microsoft.Extensions.Options;
using AiRelay.Domain.Auth.Entities;
using Leistd.Ddd.Domain.Repositories;
using AiRelay.Domain.Users.Errors;
using AiRelay.Application.Auth.TwoFactor;
using AiRelay.Application.Auth.Passkeys;
using AiRelay.Domain.Auth.Passkeys;
using Leistd.UnitOfWork;
using Leistd.UnitOfWork.Attributes;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Users.Mappings;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Caching.Distributed;
using Leistd.ObjectMapping.Abstractions;
using AiRelay.Application.Auth.Dtos;
using AiRelay.Application.Auth.Events;
using AiRelay.Application.Auth.Policies;
using AiRelay.Domain.Users.Repositories;
using AiRelay.Domain.Users.DomainServices;
using AiRelay.Domain.Users.Entities;
using Leistd.Ddd.Application.AppServices;
using Leistd.EventBus.Abstractions;
using Leistd.Security.Users;
using Leistd.Security.RequestContext;
using Microsoft.Extensions.Logging;

using AiRelay.Domain.Users.ValueObjects;
using AiRelay.Domain.Users.Policies;
using AiRelay.Application.Auth.SecurityAlerts;
using AiRelay.Application.Auth.Sessions;
using AiRelay.Application.Settings.Preferences;
using AiRelay.Domain.Auth.DomainServices;
using Leistd.MultiTenancy.Context;
using Leistd.Timing;
using Leistd.Lock.Abstractions;
using System.Security.Claims;
using Leistd.ExceptionHandling;
using System.Globalization;

namespace AiRelay.Application.Auth.AppServices;

internal sealed class AuthAppService(
    IUserRepository userRepository,
    UserDomainService userDomainService,
    IRoleRepository roleRepository,
    ICurrentUser currentUser,
    ICurrentSessionState currentSession,
    ICaptchaVerifier captchaVerifier,
    EmailChallengeStore emailChallengeStore,
    TwoFactorMethodResolver twoFactorMethods,
    PasskeyAssertionVerifier passkeyVerifier,
    PasskeyCeremonyStore passkeyCeremonies,
    IRepository<UserPasskey, Guid> passkeyRepository,
    IPasskeyProtocol passkeyProtocol,
    IRepository<ExternalLoginConnection, Guid> externalLoginConnectionRepository,
    SessionIssuer sessionIssuer,
    UserSessionDomainService userSessionDomainService,
    TwoFactorChallengeStore twoFactorChallengeStore,
    TwoFactorDomainService twoFactorDomainService,
    IOperationRecorder operationRecorder,
    IDistributedCache distributedCache,
    IObjectMapper objectMapper,
    IUserRegistrationPolicyProvider registrationPolicy,
    ILoginSecurityPolicyProvider loginSecurityPolicy,
    IOptions<VerificationCodeOptions> verificationCodeOptions,
    IReauthenticationGuard reauthenticationGuard,
    IAccessFailureCounter accessFailureCounter,
    ILocalEventBus localEventBus,
    ICurrentTenant currentTenant,
    IClock clock,
    IDistributedLock distributedLock,
    IUnitOfWorkManager unitOfWorkManager,
    IAccountPreferenceStore preferenceStore,
    ILogger<AuthAppService> logger,
    IRequestClientInfo clientInfo) : BaseAppService(), IAuthAppService
{
    public async Task<SessionLoginResult> AuthenticateSessionAsync(
        LoginInputDto input,
        CancellationToken cancellationToken = default,
        RememberedDevice? rememberedDevice = null)
    {
        var now = clock.Now;
        var result = await userDomainService.ValidateCredentialsAsync(
            input.UsernameOrEmail,
            input.Password,
            now,
            cancellationToken);

        if (result.Status == CredentialValidationStatus.LockedOut)
        {
            // 已在锁定中：不计数也不再记一条，否则锁定期内的每次尝试都是一个匿名刷表的面
            throw SessionIssuer.LockedOut(result.User!, now);
        }

        if (result.Countable)
        {
            // 计数走与再认证同一份实现：独立工作单元提交，不随下面的抛出回滚
            var counted = await accessFailureCounter.CountAsync(result.User!.Id, cancellationToken);
            if (counted is { LockoutTriggered: true, User: { } lockedUser })
            {
                await RecordLockedOutAsync(lockedUser, cancellationToken);
                throw SessionIssuer.LockedOut(lockedUser, now);
            }
        }

        if (result.Status == CredentialValidationStatus.InvalidCredentials)
        {
            // 目标取被尝试的标识，而不是操作人——此刻没有主体。"谁在被试"正是这条记录的价值，
            // 也是"有人在爆破"唯一能被看出来的地方。用户输入受 MaxTargetIdLength 截断保护。
            //
            // 这是一个**匿名写入面**：框架在 RecordDeniedOperationAsync 里把"匿名一律不记"
            // 写成了安全属性，理由是那会让审计表变成不需要凭据的写入面。此处之所以可以记，
            // 是因为攻击面从"整个 API"收敛到了这一个端点，**并且下面按阈值节流**——
            // 全仓没有任何限流（无 AddRateLimiter），不节流就是一个无需凭据即可刷爆审计表的洞。
            var attempts = await TrackFailedLoginAsync(input.UsernameOrEmail, cancellationToken);
            if (ShouldRecordFailedLogin(attempts))
            {
                await operationRecorder.RecordFailedAsync(
                    OperationRecordActions.AuthLoginFailed,
                    OperationTarget.For(input.UsernameOrEmail),
                    OperationRecordAuthorizations.CredentialsPresented,
                    OperationFailure.FromCode(AuthErrorCodes.InvalidCredentials, new Dictionary<string, object?>
                    {
                        ["attempts"] = attempts,
                        ["windowMinutes"] = FailedLoginWindowMinutes
                    }));
            }

            throw new BusinessException(AuthErrorCodes.InvalidCredentials, "The username or password is incorrect.");
        }

        // 口令对了之后，在凭据锁内按最新的用户行决定去向并提交：改口令、重置口令与之串行，
        // 撤销会话之后不会再冒出一个凭旧口令登记的会话。口令校验本身在锁外，持锁时不做昂贵的哈希
        var validatedStamp = result.User!.SecurityStamp;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(result.User.Id), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        // 校验之后、取到锁之前安全版本变了：口令可能已被改掉或重置，按最新的口令再比一次。
        // 只是启用或停用了两步验证（口令没变）时照常往下走，由 StartAsync 按最新状态决定要不要第二步
        var user = await userRepository.GetByIdAsync(result.User.Id, cancellationToken);
        if (user is null || (!user.HasSecurityStamp(validatedStamp) && !userDomainService.VerifyCurrentPassword(user, input.Password)))
        {
            throw new BusinessException(AuthErrorCodes.InvalidCredentials, "The username or password is incorrect.");
        }

        var outcome = await sessionIssuer.StartAsync(user, SignInFirstStep.Password(user),
            cancellationToken: cancellationToken, keepSignedIn: input.KeepSignedIn, rememberedDevice: rememberedDevice);
        if (result.PasswordRehashNeeded)
        {
            userDomainService.RehashPassword(user, input.Password);
            await userRepository.UpdateAsync(user, cancellationToken);
        }

        // 还要第二步时先不记成功：密码对了不等于登录成功，第二步通过时再记（见 CompleteTwoFactorLoginAsync）
        if (outcome.Principal is not null)
        {
            await RecordLoginSucceededAsync(user, cancellationToken);
        }

        await unit.CompleteAsync(cancellationToken);
        return outcome;
    }

    /// <summary>登录第二步：校验验证码或恢复码，通过后签发多因素会话。</summary>
    public Task<(ClaimsPrincipal Principal, RememberedDevice? Device, int RememberDeviceDays)> CompleteTwoFactorLoginAsync(
        string? challengeToken,
        TwoFactorLoginInputDto input,
        CancellationToken cancellationToken = default) =>
        CompleteSecondStepAsync(challengeToken, input, async (user, challenge, usedMethod, token) =>
        {
            await RecordLoginSucceededAsync(user, token);
            var principal = await sessionIssuer.SignInAsync(user, additionalClaims: [MultiFactorClaims.Create()],
                cancellationToken: token, keepSignedIn: challenge.KeepSignedIn);
            var days = input.RememberDevice && usedMethod is (TwoFactorMethod.Authenticator or TwoFactorMethod.Passkey)
                ? (await loginSecurityPolicy.GetAsync(token)).RememberDeviceDays
                : 0;
            var device = days > 0 ? new RememberedDevice(user.Id, user.TenantId, user.SecurityStamp, clock.Now) : null;
            return (principal, device, days);
        }, cancellationToken);

    /// <summary>校验第二步的一种凭证，通过后在凭据锁内执行 <paramref name="completed"/>：登录第二步与二次验证共用。</summary>
    /// <remarks>
    /// <para>锁定中的账号不校验验证码，与第一步同理：否则锁定期间照样能一个个试。</para>
    /// <para>输错计入账号的登录失败次数：第二步的 10⁶ 空间只靠单个挑战的尝试上限挡不住——
    /// 知道密码的人可以反复走第一步领新挑战。</para>
    /// </remarks>
    private async Task<T> CompleteSecondStepAsync<T>(
        string? challengeToken,
        TwoFactorLoginInputDto input,
        Func<User, TwoFactorChallenge, TwoFactorMethod, CancellationToken, Task<T>> completed,
        CancellationToken cancellationToken)
    {
        var token = challengeToken ?? throw TwoFactorChallengeExpired();
        var challenge = await twoFactorChallengeStore.GetAsync(token, cancellationToken);
        if (challenge is null || challenge.TenantId != currentTenant.Id)
        {
            throw TwoFactorChallengeExpired();
        }

        // 同一用户的第二步串行执行，与验证码挑战同一做法：输错次数记在缓存里，
        // 并发请求会读到同一个次数，不加锁就能在一个挑战上试出远超上限的次数。
        // 用的是凭据锁：用掉的步与恢复码要写回凭据，不能与重发、停用、重置交错。
        // 本方法没有工作单元，仓储写入立即落库，都发生在锁释放之前。锁内重读挑战
        await using var userLock = await distributedLock.LockAsync(
            UserCredentialLock.Key(challenge.UserId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, userLock.LockLost);
        cancellationToken = lockScope.Token;
        challenge = await twoFactorChallengeStore.GetAsync(token, cancellationToken);
        var user = challenge is not null
            ? await userRepository.GetByIdAsync(challenge.UserId, cancellationToken)
            : null;
        if (challenge is null || user is null)
        {
            throw TwoFactorChallengeExpired();
        }

        // 第一步之后凭据变了（改口令、管理员重置、启用或停用两步验证、解绑外部登录）：
        // 这个挑战凭的是旧凭据，作废。撤销会话挡不住它——挑战不是会话
        if (!user.HasSecurityStamp(challenge.SecurityStamp))
        {
            await twoFactorChallengeStore.RemoveAsync(token, cancellationToken);
            throw TwoFactorChallengeExpired();
        }

        var now = clock.Now;
        try
        {
            SessionIssuer.EnsureAllowed(user, now);
        }
        catch
        {
            await twoFactorChallengeStore.RemoveAsync(token, cancellationToken);
            throw;
        }

        bool verified;
        TwoFactorMethod usedMethod;
        // 入参 DTO 已保证恰好一种
        if (!string.IsNullOrWhiteSpace(input.RecoveryCode))
        {
            usedMethod = TwoFactorMethod.RecoveryCode;
            verified = twoFactorDomainService.UseRecoveryCode(user, input.RecoveryCode);
        }
        else if (input.Passkey is { } assertion)
        {
            usedMethod = TwoFactorMethod.Passkey;
            verified = await VerifyPasskeyStepAsync(user, challenge, assertion.GetRawText(), cancellationToken);
        }
        else if (!string.IsNullOrWhiteSpace(input.EmailCode))
        {
            usedMethod = TwoFactorMethod.Email;
            verified = await VerifyEmailCodeAsync(user, challenge, input.EmailCode, cancellationToken);
        }
        else
        {
            usedMethod = TwoFactorMethod.Authenticator;
            verified = twoFactorDomainService.VerifyCode(user, input.Code!, now);
        }

        if (!verified)
        {
            if (usedMethod == TwoFactorMethod.Passkey)
            {
                await RecordPasskeyLoginFailedAsync(user);
            }
            else
            {
                // 与口令登录、再认证同一份计数实现：独立工作单元提交，不随下面的抛出回滚
                var counted = await accessFailureCounter.CountAsync(user.Id, cancellationToken);
                if (counted is { LockoutTriggered: true, User: { } lockedUser })
                {
                    await twoFactorChallengeStore.RemoveAsync(token, cancellationToken);
                    await RecordLockedOutAsync(lockedUser, cancellationToken);
                    throw SessionIssuer.LockedOut(lockedUser, now);
                }
            }

            if (!await twoFactorChallengeStore.RecordFailureAsync(token, challenge, cancellationToken))
            {
                throw TwoFactorChallengeExpired();
            }

            throw usedMethod == TwoFactorMethod.Passkey
                ? PasskeyAppService.VerificationFailed()
                : new BusinessException(AuthErrorCodes.TwoFactorCodeInvalid, "The verification code is incorrect.");
        }

        await twoFactorChallengeStore.RemoveAsync(token, cancellationToken);
        if (usedMethod.IsIndependent())
        {
            await ConfirmFirstStepAsync(user, challenge, cancellationToken);
        }

        // 用掉的步与恢复码必须落库，否则同一个码还能再用一次
        await userRepository.UpdateAsync(user, cancellationToken);

        if (usedMethod == TwoFactorMethod.RecoveryCode)
        {
            await operationRecorder.RecordSucceededAsync(
                OperationRecordActions.AuthTwoFactorRecoveryCodeUsed,
                OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
                OperationRecordAuthorizations.CredentialsPresented,
                cancellationToken);
        }

        return await completed(user, challenge, usedMethod, cancellationToken);
    }

    /// <summary>二次验证：本人此刻能用的方式；同一会话没有仍有效的挑战时新建一个。</summary>
    /// <remarks>
    /// 方式与登录第二步一致（同一个解析器，不带"第一步经邮箱"的来路）；开着第二步却一种都用不了时按登录的原因拒绝，
    /// 一种都没设置时以 <see cref="AuthErrorCodes.TwoFactorMethodUnavailable"/> 拒绝（授权端点会先送去登记）。
    /// 已有挑战不重建：重新读取不清零输错次数。工作区会话验证的是宿主上的本人账号（<c>home_sub</c>）。
    /// </remarks>
    public async Task<TwoFactorLoginOutputDto> BeginStepUpAsync(CancellationToken cancellationToken = default)
    {
        var sessionId = currentUser.GetSessionId() ?? throw TwoFactorChallengeExpired();
        using var ownerScope = EnterCredentialOwnerScope(out var ownerId);
        var user = await GetUserEntityAsync(ownerId, cancellationToken);
        SessionIssuer.EnsureAllowed(user, clock.Now);
        var methods = await twoFactorMethods.ResolveForSignInAsync(user, false, cancellationToken);
        sessionIssuer.ThrowIfRefused(user, methods);
        if (methods.DefaultMethod is not { } defaultMethod)
        {
            throw TwoFactorMethodUnavailable();
        }

        var challenge = await twoFactorChallengeStore.GetAsync(TwoFactorChallengeStore.StepUpToken(sessionId), cancellationToken);
        if (challenge is null || challenge.UserId != user.Id || !user.HasSecurityStamp(challenge.SecurityStamp))
        {
            await twoFactorChallengeStore.CreateStepUpAsync(sessionId, user.Id, user.TenantId, user.SecurityStamp, cancellationToken);
        }

        return new TwoFactorLoginOutputDto
        {
            TwoFactorMethods = methods.Methods,
            DefaultTwoFactorMethod = defaultMethod,
            MaskedEmail = methods.MaskedEmail
        };
    }

    /// <summary>二次验证：取通行密钥断言选项。</summary>
    public async Task<PasskeyOptionsOutputDto> BeginStepUpPasskeyAsync(CancellationToken cancellationToken = default)
    {
        using var ownerScope = EnterCredentialOwnerScope(out _);
        return await BeginTwoFactorPasskeyAsync(CurrentStepUpToken(), cancellationToken);
    }

    /// <summary>二次验证：把验证码发到本人的邮箱。</summary>
    public async Task<TwoFactorEmailCodeOutputDto> SendStepUpEmailCodeAsync(CancellationToken cancellationToken = default)
    {
        using var ownerScope = EnterCredentialOwnerScope(out _);
        return await SendTwoFactorEmailCodeAsync(CurrentStepUpToken(), cancellationToken);
    }

    /// <summary>二次验证：校验一种第二因子；失败与登录第二步一样计入锁定，通过与登录成功一样清零失败次数并记下这次认证。
    /// 会话升为多因素由调用方负责。</summary>
    public async Task CompleteStepUpAsync(TwoFactorLoginInputDto input, CancellationToken cancellationToken = default)
    {
        using var ownerScope = EnterCredentialOwnerScope(out _);
        await CompleteSecondStepAsync(CurrentStepUpToken(), input, async (user, _, _, token) =>
        {
            user.RecordLoginSuccess(clock.Now, clientInfo.IpAddress);
            await userRepository.UpdateAsync(user, token);
            return true;
        }, cancellationToken);
    }

    /// <inheritdoc />
    public Task ReauthenticateWithPasswordAsync(ReauthenticatePasswordInputDto input, CancellationToken cancellationToken = default) =>
        reauthenticationGuard.VerifyPasswordAsync(input.Password, cancellationToken);

    /// <inheritdoc />
    public Task EnsureRecentVerificationForOthersAsync(CancellationToken cancellationToken = default) =>
        reauthenticationGuard.EnsureRecentForOthersAsync(cancellationToken);

    /// <inheritdoc />
    public Task EnsureRecentVerificationAsync(CancellationToken cancellationToken = default) =>
        reauthenticationGuard.EnsureRecentAsync(cancellationToken);

    private string? CurrentStepUpToken() =>
        currentUser.GetSessionId() is { } sessionId ? TwoFactorChallengeStore.StepUpToken(sessionId) : null;

    // 二次验证校验的是会话背后的本人账号：工作区会话的主体是成员投影，本人是宿主上的 home_sub。
    // 返回的作用域在调用方 using 内有效（同步方法里切换的租户上下文会留在调用方）
    private IDisposable? EnterCredentialOwnerScope(out Guid ownerId)
    {
        ownerId = currentUser.Id!.Value;
        return null;
    }

    /// <summary>登录第二步：把验证码发到本人的已验证邮箱。</summary>
    /// <remarks>
    /// <para>第一步本身不发信：只在本人用邮箱方式时才发（默认方式是它，或本人切换过来）。新码发出后，之前发的码不再被认。</para>
    /// <para>与第二步的校验同在本人的凭据锁内：挑战里记下的邮件挑战与输错次数，不能被并发的校验覆盖。
    /// 锁定中的账号、凭据已变的挑战都不发；这种方式此刻不能用时以 <see cref="AuthErrorCodes.TwoFactorMethodUnavailable"/> 拒绝。</para>
    /// </remarks>
    public async Task<TwoFactorEmailCodeOutputDto> SendTwoFactorEmailCodeAsync(
        string? challengeToken,
        CancellationToken cancellationToken = default)
    {
        var token = challengeToken ?? throw TwoFactorChallengeExpired();
        var challenge = await twoFactorChallengeStore.GetAsync(token, cancellationToken);
        if (challenge is null || challenge.TenantId != currentTenant.Id)
        {
            throw TwoFactorChallengeExpired();
        }

        await using var userLock = await distributedLock.LockAsync(
            UserCredentialLock.Key(challenge.UserId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, userLock.LockLost);
        cancellationToken = lockScope.Token;
        challenge = await twoFactorChallengeStore.GetAsync(token, cancellationToken);
        var user = challenge is not null
            ? await userRepository.GetByIdAsync(challenge.UserId, cancellationToken)
            : null;
        if (challenge is null || user is null || !user.HasSecurityStamp(challenge.SecurityStamp))
        {
            throw TwoFactorChallengeExpired();
        }

        var now = clock.Now;
        SessionIssuer.EnsureAllowed(user, now);
        if (!(await twoFactorMethods.ResolveForSignInAsync(user, challenge.FirstFactorViaEmail, cancellationToken)).Allows(TwoFactorMethod.Email))
        {
            throw TwoFactorMethodUnavailable();
        }

        // 邮件写明"N 分钟内有效"：只有待完成的登录还剩至少 N 时才真正新发——发码存储在发送间隔锁内先判复用，
        // 真要新发才看这一条；不足时以 Auth:EmailCodeResendTooLate 拒绝，不计数、不结束这次登录，已发的码与其他方式照常可用
        var issued = await emailChallengeStore.IssueTwoFactorSignInAsync(
            new EmailCodeRecipient(user.Id, user.Email, user.SecurityStamp), challenge.ExpiresAt, cancellationToken);
        await twoFactorChallengeStore.AttachEmailChallengeAsync(token, challenge, issued.ChallengeId, cancellationToken);
        return new TwoFactorEmailCodeOutputDto
        {
            ExpiresInSeconds = issued.ExpiresInSeconds,
            RetryAfterSeconds = issued.RetryAfterSeconds
        };
    }

    // 方式此刻不能用（组织关了、邮箱改为未验证、这次来路只认独立因子）不算猜错，不计入失败次数。
    // 码只认本次第二步最近发出的那一个；没有仍有效的邮件挑战（没发过、已过期、次数用完）时也不计数，提示重新获取
    private async Task<bool> VerifyEmailCodeAsync(
        User user,
        TwoFactorChallenge challenge,
        string code,
        CancellationToken cancellationToken)
    {
        if (!(await twoFactorMethods.ResolveForSignInAsync(user, challenge.FirstFactorViaEmail, cancellationToken)).Allows(TwoFactorMethod.Email))
        {
            throw TwoFactorMethodUnavailable();
        }

        var result = challenge.EmailChallengeId is { } emailChallengeId
            ? await emailChallengeStore.ValidateTwoFactorSignInAsync(
                user.Email,
                new EmailVerificationInputDto { ChallengeId = emailChallengeId, Code = code.Trim() },
                cancellationToken)
            : EmailCodeCheck.Expired;
        if (result.Outcome == EmailCodeOutcome.Expired)
        {
            throw new BusinessException(AuthErrorCodes.EmailCodeExpired, "The email verification code has expired. Send a new one.");
        }

        return result.Proof is { } proof && proof.UserId == user.Id && user.HasSecurityStamp(proof.SecurityStamp);
    }

    // 用独立因子完成了第二步：第一步经邮箱得来的那一项（邮件找回的口令、按邮箱关联的外部连接）不再只凭邮箱
    private async Task ConfirmFirstStepAsync(User user, TwoFactorChallenge challenge, CancellationToken cancellationToken)
    {
        if (!challenge.FirstFactorViaEmail)
            return;

        if (challenge.ExternalConnectionId is { } connectionId)
        {
            if (await externalLoginConnectionRepository.GetByIdAsync(connectionId, cancellationToken) is { } connection)
            {
                connection.ConfirmByIndependentFactor();
                await externalLoginConnectionRepository.UpdateAsync(connection, cancellationToken);
            }

            return;
        }

        user.ConfirmPasswordByIndependentFactor();
    }

    /// <summary>登录第二步：给出用通行密钥验证的断言选项，只列本人登记的那几把。</summary>
    /// <remarks>
    /// 与发邮箱验证码同在本人的凭据锁内：挑战里记下的仪式状态与输错次数不能被并发的校验覆盖。
    /// 再取一次即换一份选项，之前给的随之不再被认；这种方式此刻不能用时以 <see cref="AuthErrorCodes.TwoFactorMethodUnavailable"/> 拒绝。
    /// </remarks>
    public async Task<PasskeyOptionsOutputDto> BeginTwoFactorPasskeyAsync(
        string? challengeToken,
        CancellationToken cancellationToken = default)
    {
        var token = challengeToken ?? throw TwoFactorChallengeExpired();
        var challenge = await twoFactorChallengeStore.GetAsync(token, cancellationToken);
        if (challenge is null || challenge.TenantId != currentTenant.Id)
        {
            throw TwoFactorChallengeExpired();
        }

        await using var userLock = await distributedLock.LockAsync(
            UserCredentialLock.Key(challenge.UserId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, userLock.LockLost);
        cancellationToken = lockScope.Token;
        challenge = await twoFactorChallengeStore.GetAsync(token, cancellationToken);
        var user = challenge is not null
            ? await userRepository.GetByIdAsync(challenge.UserId, cancellationToken)
            : null;
        if (challenge is null || user is null || !user.HasSecurityStamp(challenge.SecurityStamp))
        {
            throw TwoFactorChallengeExpired();
        }

        SessionIssuer.EnsureAllowed(user, clock.Now);
        if (!(await twoFactorMethods.ResolveForSignInAsync(user, challenge.FirstFactorViaEmail, cancellationToken)).Allows(TwoFactorMethod.Passkey))
        {
            throw TwoFactorMethodUnavailable();
        }

        var ceremony = passkeyVerifier.Begin(await passkeyRepository.GetListAsync(p => p.UserId == user.Id, cancellationToken));
        await twoFactorChallengeStore.AttachPasskeyStateAsync(token, challenge, ceremony.State, cancellationToken);
        return PasskeyAppService.OptionsOutput(ceremony.Options);
    }

    /// <summary>读出一次待完成的登录，在它自己的租户里核对；挑战已过期、不存在或已失效时返回 null。</summary>
    /// <remarks>
    /// 失效指凭据已变（安全版本不同）、账号已删除或此刻一种第二步方式都用不了，此时一并作废挑战。
    /// 授权端点的整页导航不带前端的租户上下文，所以按挑战记录的租户读用户，而不是按请求解析出的租户。
    /// </remarks>
    public async Task<TwoFactorPrompt?> FindTwoFactorLoginAsync(
        string? challengeToken,
        CancellationToken cancellationToken = default)
    {
        if (challengeToken is null ||
            await twoFactorChallengeStore.GetAsync(challengeToken, cancellationToken) is not { } challenge)
        {
            return null;
        }

        using var tenantScope = currentTenant.Change(challenge.TenantId);
        var user = await userRepository.GetByIdAsync(challenge.UserId, cancellationToken);
        var methods = user is not null && user.HasSecurityStamp(challenge.SecurityStamp)
            ? await twoFactorMethods.ResolveForSignInAsync(user, challenge.FirstFactorViaEmail, cancellationToken)
            : null;
        if (methods?.DefaultMethod is not { } defaultMethod)
        {
            await twoFactorChallengeStore.RemoveAsync(challengeToken, cancellationToken);
            return null;
        }

        return new TwoFactorPrompt(
            challengeToken, methods.Methods, defaultMethod, methods.MaskedEmail,
            challenge.TenantId, challenge.IssuedAt, challenge.ExpiresAt);
    }

    /// <summary>登录第二步的上下文：本人此刻能用的方式与打码邮箱；没有当前租户下有效的待完成登录时以 <c>Auth:TwoFactorChallengeExpired</c> 拒绝。</summary>
    public async Task<TwoFactorLoginOutputDto> GetTwoFactorLoginAsync(
        string? challengeToken,
        CancellationToken cancellationToken = default)
    {
        // 与提交第二步同一租户判定：别的租户下的待完成登录在这里完成不了
        if (await FindTwoFactorLoginAsync(challengeToken, cancellationToken) is not { } prompt ||
            prompt.TenantId != currentTenant.Id)
        {
            throw TwoFactorChallengeExpired();
        }

        return new TwoFactorLoginOutputDto
        {
            RememberDeviceDays = (await loginSecurityPolicy.GetAsync(cancellationToken)).RememberDeviceDays,
            TwoFactorMethods = prompt.Methods,
            DefaultTwoFactorMethod = prompt.DefaultMethod,
            MaskedEmail = prompt.MaskedEmail
        };
    }

    /// <summary>放弃待完成的登录（换账号、返回登录页）：作废挑战。幂等。</summary>
    public async Task CancelTwoFactorLoginAsync(string? challengeToken, CancellationToken cancellationToken = default)
    {
        if (challengeToken is not null)
        {
            await twoFactorChallengeStore.RemoveAsync(challengeToken, cancellationToken);
        }
    }

    /// <summary>免口令登录：给出让浏览器列出本站可发现凭据的断言选项，与一个仪式凭据。</summary>
    /// <remarks>租户在这一刻定案：仪式绑定当前租户，完成时换了租户就不认。部署没配依赖方时以 <see cref="AuthErrorCodes.PasskeyUnavailable"/> 拒绝。</remarks>
    public async Task<PasskeyOptionsOutputDto> BeginPasskeySignInAsync(CancellationToken cancellationToken = default)
    {
        if (!passkeyProtocol.IsAvailable)
        {
            throw new BusinessException(
                AuthErrorCodes.PasskeyUnavailable,
                "Passkeys aren't available on this site right now. Contact your administrator.");
        }

        var ceremony = passkeyVerifier.Begin([]);
        var token = await passkeyCeremonies.SaveSignInAsync(ceremony.State, currentTenant.Id, cancellationToken);
        return PasskeyAppService.OptionsOutput(ceremony.Options, token);
    }

    /// <summary>免口令登录：校验浏览器交回的断言，通过即签发会话，不再要求第二步。</summary>
    /// <remarks>
    /// <para>通行密钥要求用户验证（生物识别或 PIN），一次就具备"持有 + 本人"：满足组织"要求两步验证"，也不看口令是不是经邮件找回的。</para>
    /// <para>断言失败不计入账号失败与锁定，认出账号时保留失败记录与日志。
    /// 在本人的凭据锁内判定账号状态、校验并登记会话。</para>
    /// </remarks>
    public async Task<ClaimsPrincipal> CompletePasskeySignInAsync(
        PasskeySignInInputDto input,
        CancellationToken cancellationToken = default)
    {
        var state = await passkeyCeremonies.TakeSignInAsync(input.Ceremony, currentTenant.Id, cancellationToken)
            ?? throw PasskeyAppService.CeremonyExpired();
        var response = input.Credential!.Value.GetRawText();
        var located = await passkeyVerifier.FindAsync(response, cancellationToken)
            ?? throw PasskeyAppService.VerificationFailed();

        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(located.UserId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await userRepository.GetByIdAsync(located.UserId, cancellationToken);
        var passkey = await passkeyVerifier.FindAsync(response, cancellationToken);
        if (user is null || passkey is null || passkey.UserId != user.Id)
        {
            throw PasskeyAppService.VerificationFailed();
        }

        var now = clock.Now;
        SessionIssuer.EnsureAllowed(user, now);
        if (!await passkeyVerifier.VerifyAsync(passkey, state, response, cancellationToken))
        {
            await RecordPasskeyLoginFailedAsync(user);
            throw PasskeyAppService.VerificationFailed();
        }

        // 用独立因子证明了是本人：此前经邮件找回的口令不再只凭邮箱
        user.ConfirmPasswordByIndependentFactor();
        await userRepository.UpdateAsync(user, cancellationToken);
        await RecordLoginSucceededAsync(user, cancellationToken);
        // 通行密钥带用户验证，一次即是多因素
        var principal = await sessionIssuer.SignInAsync(user, additionalClaims: [MultiFactorClaims.Create()],
            cancellationToken: cancellationToken, keepSignedIn: input.KeepSignedIn);
        await unit.CompleteAsync(cancellationToken);
        return principal;
    }

    // 方式不可用或还没取选项直接拒绝；校验失败只占用第二步挑战次数。
    private async Task<bool> VerifyPasskeyStepAsync(
        User user,
        TwoFactorChallenge challenge,
        string response,
        CancellationToken cancellationToken)
    {
        if (!(await twoFactorMethods.ResolveForSignInAsync(user, challenge.FirstFactorViaEmail, cancellationToken)).Allows(TwoFactorMethod.Passkey))
        {
            throw TwoFactorMethodUnavailable();
        }

        if (challenge.PasskeyState is not { } state)
        {
            throw PasskeyAppService.CeremonyExpired();
        }

        var passkey = await passkeyVerifier.FindAsync(response, cancellationToken);
        return passkey is not null && passkey.UserId == user.Id &&
            await passkeyVerifier.VerifyAsync(passkey, state, response, cancellationToken);
    }

    private static BusinessException TwoFactorMethodUnavailable() =>
        new(AuthErrorCodes.TwoFactorMethodUnavailable, "This verification method isn't available for your account.");

    private Task RecordPasskeyLoginFailedAsync(User user) =>
        operationRecorder.RecordFailedAsync(
            OperationRecordActions.AuthLoginFailed,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.CredentialsPresented,
            OperationFailure.FromCode(AuthErrorCodes.PasskeyVerificationFailed));

    // 登录成功的"什么人"由目标承载：SignInAsync 只往响应里种 Cookie，
    // 本次请求的主体仍是匿名，操作人字段为空是诚实的。
    private Task RecordLoginSucceededAsync(User user, CancellationToken cancellationToken) =>
        operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthLoginSucceeded,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.CredentialsPresented,
            cancellationToken);

    // 登录侧的授权依据是"出示了凭据"：此刻还没有主体，与再认证侧的"本人"不同。
    // 提醒与审计的其余部分两侧一致，收在 IAccessFailureCounter 里。
    private Task RecordLockedOutAsync(User user, CancellationToken cancellationToken)
        => accessFailureCounter.RecordLockoutAsync(
            user, OperationRecordAuthorizations.CredentialsPresented, cancellationToken);

    private static BusinessException TwoFactorChallengeExpired() =>
        new BusinessException(AuthErrorCodes.TwoFactorChallengeExpired, "The sign-in attempt has expired. Sign in again.");

    /// <summary>失败登录的计数窗口（分钟）。</summary>
    private const int FailedLoginWindowMinutes = 5;

    /// <summary>在这些累计次数上落一条记录；之后每 100 次再落一条。</summary>
    /// <remarks>
    /// <b>这是节流，不是"先记后合并"。</b><c>IOperationRecordWriter</c> 刻意没有更新能力
    /// （append-only 是它写在契约里的设计），所以做不到逐次记录再归并。
    /// 阈值写入让首次失败立刻可见、升级过程可见，同时把单个标识的写入量从 O(n) 降到 O(log n)。
    /// <para><b>代价</b>：窗口内非阈值的那些失败不各自成行，精确时刻会丢。
    /// 它能回答"某标识在某窗口内失败了 N 次"，不能回答"第 7 次发生在几点"。
    /// 对"谁在爆破"够用，对逐次取证不够——需要后者时按 CorrelationId 去请求日志里查。</para>
    /// <para>平台统计的"失败登录告警"数的就是这些记录，仪表盘的指标说明写出了这组阈值；改阈值时一并改。</para>
    /// </remarks>
    private static readonly int[] FailedLoginRecordThresholds = [1, 5, 25, 100];

    private static bool ShouldRecordFailedLogin(int attempts)
        => Array.IndexOf(FailedLoginRecordThresholds, attempts) >= 0
           || (attempts > 100 && attempts % 100 == 0);

    /// <summary>累计同一标识在窗口内的失败次数，返回本次之后的累计值。</summary>
    /// <remarks>
    /// <b>刻意不加分布式锁。</b><c>CaptchaAppService</c> 为"读取-消费-比较"的原子性用了锁，
    /// 那里丢一次就是一次可被重放的验证码；这里丢一次递增只会让某个阈值记录晚一点出现，
    /// 不影响"有人在爆破"这个信号。为一个节流计数器去抢分布式锁，代价大于收益。
    /// <para>缓存键对标识做哈希：它是<b>用户输入</b>，直接拼进键会把任意内容带进缓存键空间。</para>
    /// </remarks>
    private async Task<int> TrackFailedLoginAsync(string identifier, CancellationToken cancellationToken)
    {
        var key = FailedLoginCacheKey(identifier);
        var current = await distributedCache.GetStringAsync(key, cancellationToken);
        var attempts = int.TryParse(current, out var parsed) ? parsed + 1 : 1;

        await distributedCache.SetStringAsync(
            key,
            attempts.ToString(CultureInfo.InvariantCulture),
            new DistributedCacheEntryOptions
            {
                AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(FailedLoginWindowMinutes)
            },
            cancellationToken);

        return attempts;
    }

    // 按租户隔离：登录名只在租户内唯一，共用一个计数会让一个租户里的爆破把另一个租户的同名用户挡在门外
    private string FailedLoginCacheKey(string identifier)
    {
        var normalized = identifier.Trim().ToLowerInvariant();
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(normalized));
        return currentTenant.ScopeKey($"auth:login-failures:{Convert.ToHexString(hash)}");
    }

    public async Task<SecurityConfigOutputDto> GetSecurityConfigAsync(CancellationToken cancellationToken = default)
    {
        // 按租户解析：同一套部署下，不同租户的注册门槛可以不同，
        // 而登录页拿到的必须是它所在那个租户的那一份
        var policy = await registrationPolicy.GetAsync(cancellationToken);

        return new SecurityConfigOutputDto
        {
            AllowKeepSignedIn = (await loginSecurityPolicy.GetAsync(cancellationToken)).Sessions.AllowKeepSignedIn,
            RegistrationEnabled = policy.Enabled,
            PasskeysAvailable = passkeyProtocol.IsAvailable,
            EnableEmailVerification = policy.EnableEmailVerification,
            EmailVerificationAvailable = verificationCodeOptions.Value.IsKeyUsable
        };
    }

    /// <remarks>建用户与分配默认角色必须同生共死：拆开后注册失败会留下没有任何角色的用户。</remarks>
    [UnitOfWork]
    public async Task<UserOutputDto> RegisterAsync(RegisterInputDto input, CancellationToken cancellationToken = default)
    {
        // 关闭自助注册只挡住自己建号；管理员建号与外部登录首次登录不受影响
        var policy = await registrationPolicy.GetAsync(cancellationToken);
        if (!policy.Enabled)
        {
            throw new BusinessException(AuthErrorCodes.RegistrationDisabled, "Self sign-up is not open.");
        }

        // 不与用户名同行记邮箱（哪怕已脱敏）：用户名常常就是邮箱本地部
        // （本地注册时用户自己这么取，外部登录更是按本地部生成），
        // 同一行给出本地部与域名等于把脱敏拼回去。要查地址用操作记录或按用户查库。
        logger.LogInformation("Registering user {Username}", input.Username);

        // 本次注册当场验证过这个地址才算已确认；关闭邮箱验证时只有图形验证码，地址仍是未验证
        var emailVerified = false;

        if (policy.EnableEmailVerification)
        {
            if (input.EmailVerification?.ChallengeId is null || input.EmailVerification.ChallengeId == Guid.Empty)
            {
                throw new BusinessException(AuthErrorCodes.EmailCodeRequired, "Please enter the email verification code.");
            }

            var isValidEmailCode = await emailChallengeStore.ValidateRegistrationAsync(
                input.Email,
                input.EmailVerification,
                cancellationToken);
            if (!isValidEmailCode)
            {
                throw new BusinessException(AuthErrorCodes.EmailCodeInvalid, "The email verification code is incorrect or has expired.");
            }

            emailVerified = true;
        }
        else
        {
            var isValidCaptcha = await captchaVerifier.VerifyAsync(input.CaptchaToken ?? string.Empty, input.CaptchaCode ?? string.Empty, cancellationToken);
            if (!isValidCaptcha)
            {
                throw new BusinessException(AuthErrorCodes.CaptchaInvalid, "The image captcha is incorrect or has expired.");
            }
        }

        var user = await userDomainService.CreateUserAsync(
            input.Username, input.Email, input.Password, input.DisplayName,
            cancellationToken: cancellationToken);
        // 验证码发到的正是这个地址：与本人确认邮箱同一结论，同邮箱的外部登录与安全邮件据此生效
        if (emailVerified)
        {
            user.ConfirmEmail();
        }

        var defaultRoles = await roleRepository.GetDefaultRolesAsync(cancellationToken);
        user.AssignRoles(defaultRoles.Select(role => role.Id));
        await userRepository.UpdateAsync(user, cancellationToken);
        // 用刚分配的角色名，不回查：成员关系在本工作单元内尚未落库
        var roleNames = defaultRoles.Select(role => role.Name).ToList();

        logger.LogInformation("User registered (ID: {Id})", user.Id);

        // 跟随本方法的 [UnitOfWork]：注册回滚则记录一并回滚，不留"记了但没发生"的假账。
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthRegistered,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.SelfRegistration,
            cancellationToken);

        return ToOutput(user, roleNames);
    }

    /// <summary>获取当前用户信息。</summary>
    public async Task<UserOutputDto> GetCurrentUserAsync(CancellationToken cancellationToken = default)
    {
        var output = await ToOutputAsync(await GetCurrentUserEntityAsync(cancellationToken), cancellationToken);
        var preferences = await preferenceStore.GetForCurrentUserAsync(cancellationToken);
        return output with
        {
            // 与服务端拦截读同一份判定（本请求的会话校验结果），界面与接口对受限与否不会各说各的
            TwoFactorSetupRequired = currentSession.TwoFactorSetupRequired,
            Preferences = preferences?.Preferences,
            PreferenceOverrides = preferences?.PreferenceOverrides,
        };
    }

    /// <summary>更新个人信息。</summary>
    /// <remarks>
    /// <para>换邮箱要近期验证（<see cref="IReauthenticationGuard.EnsureRecentAsync"/>，不受开关影响）。
    /// 邮箱是安全提醒的去处，确认之后还是按邮箱关联外部登录的依据。拿到一个旧会话的人换成自己的地址、验证、
    /// 再用同一邮箱的外部账号登录，就得到一个不依赖这个会话、改口令也撤不掉的登录方式。用户名、显示名与电话不受此限。</para>
    /// <para>在本人的凭据锁内先判定近期验证，再另开工作单元重读、改并提交：
    /// 与邮箱确认串行，确认的只能是此刻账号上的那个地址。</para>
    /// <para>换了邮箱时提交之后提醒本人（<see cref="EmailChangedEvent"/>）：旧地址取自这次重读的行。</para>
    /// </remarks>
    public async Task<UserOutputDto> UpdateCurrentUserAsync(UpdateCurrentUserInputDto input, CancellationToken cancellationToken = default)
    {
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;

        // 锁内读到的地址在释放前不会再变；只为决定要不要近期验证，业务阶段另行重读
        var current = await GetCurrentUserEntityAsync(cancellationToken);
        // 与领域判定"换了邮箱"同一口径：只差大小写或首尾空格不算换
        var emailChanged = current.Email != EmailPolicy.Normalize(input.Email);
        if (emailChanged)
        {
            await reauthenticationGuard.EnsureRecentAsync(cancellationToken);
        }

        using var unit = unitOfWorkManager.Begin(requiresNew: true);
        var user = await GetCurrentUserEntityAsync(cancellationToken);
        logger.LogInformation("Updating current user profile (ID: {UserId})", user.Id);
        // 换掉之前的地址与验证状态取自库里的这一行：提醒发给被换掉的地址，不取请求里的任何值
        var previousEmail = user.Email;
        var previousEmailConfirmed = user.EmailConfirmed;
        var hadEmailFactor = user.EmailTwoFactorEnabled;

        await userDomainService.UpdateProfileAsync(
            user,
            input.Username,
            input.Email,
            input.DisplayName,
            input.PhoneNumber,
            cancellationToken);

        await userRepository.UpdateAsync(user, cancellationToken);
        if (hadEmailFactor && !user.EmailTwoFactorEnabled)
        {
            // 换地址关掉了邮箱验证码（见 User.UpdateProfile）：少了一种第二步，其他会话是在旧地址收码的前提下建立的
            await userSessionDomainService.RevokeAllAsync(user.Id, currentUser.GetSessionId(), cancellationToken);
        }

        if (emailChanged)
        {
            await localEventBus.PublishAsync(
                new EmailChangedEvent(user.Id, previousEmail, previousEmailConfirmed, user.Id, clock.Now),
                cancellationToken);
            await operationRecorder.RecordSucceededAsync(
                OperationRecordActions.AuthEmailChanged,
                OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
                OperationRecordAuthorizations.AuthenticatedSelf,
                cancellationToken);
        }

        await unit.CompleteAsync(cancellationToken);
        logger.LogInformation("Current user profile updated (ID: {UserId})", user.Id);

        return await ToOutputAsync(user, cancellationToken);
    }

    /// <summary>修改密码，并撤销除当前以外的全部会话。</summary>
    /// <remarks>
    /// 口令与会话撤销同生共死：撤不掉就整体失败，不留"口令换了、旧会话还在"的状态。
    /// 在本人的凭据锁内读、改并提交：同时进行的口令登录、登录第二步要么先登记完会话、被这里一并撤掉，
    /// 要么等这里提交后再按新口令判定，撤销之后不会再冒出凭旧口令登记的会话。
    /// 再认证失败的计数与审计各自独立提交，不随本方法的回滚丢失；提醒在提交之后发出。
    /// </remarks>
    public async Task ChangePasswordAsync(ChangePasswordInputDto input, CancellationToken cancellationToken = default)
    {
        // 本人账户安全始终要求近期验证；当前口令仍是改口令这个动作本身的输入
        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetCurrentUserEntityAsync(cancellationToken);

        logger.LogInformation("Changing current user password (ID: {UserId})", user.Id);

        // 改口令要再证明一次自己知道当前口令，这就是一次再认证：锁定期内不给试，失败按登录的同一套计数。
        // 少了这一道，持有被盗会话的人能在这个接口上无限次猜当前口令，把登录页的锁定整个绕过去。
        await reauthenticationGuard.EnsureAllowedAsync(user, cancellationToken);

        switch (userDomainService.ChangePassword(user, input.CurrentPassword, input.NewPassword))
        {
            case ChangePasswordStatus.NoLocalPassword:
                // 没有本地口令就没什么可猜的，不计入失败次数
                throw new BusinessException(
                    SecurityErrorCodes.LocalPasswordNotSet,
                    "The current account has no local password set and cannot change the password.");

            case ChangePasswordStatus.CurrentPasswordIncorrect:
                // 这一次恰好把次数用完时，守卫返回的是"已锁定"而不是"口令不正确"
                throw await reauthenticationGuard.RejectAsync(
                    user,
                    OperationRecordActions.AuthPasswordChanged,
                    SecurityErrorCodes.CurrentPasswordIncorrect,
                    "The current password is incorrect.",
                    cancellationToken);
        }

        await userRepository.UpdateAsync(user, cancellationToken);

        // 凭据换了，以旧密码建立的其他会话随之失效；发起修改的这台保留，免得改完密码自己也被踢出去
        await userSessionDomainService.RevokeAllAsync(user.Id, currentUser.GetSessionId(), cancellationToken);
        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(user.Id, new SecurityAlert(SecurityAlertKind.PasswordChanged), clock.Now),
            cancellationToken);

        logger.LogInformation("Current user password changed (ID: {UserId})", user.Id);

        // 改自己的密码：此刻主体已建立，操作人字段有值，目标即本人。
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthPasswordChanged,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);
        await unit.CompleteAsync(cancellationToken);
    }

    /// <summary>给没有本地口令的账号设置第一个口令，并撤销除当前以外的全部会话。</summary>
    /// <remarks>
    /// <para>与改口令同样的会话去留：发起设置的这台保留，其他会话随之失效；安全版本轮换，待完成的登录挑战作废。</para>
    /// <para>已有口令时先于近期验证拒绝。近期验证在本人的凭据锁内判定，
    /// 之后另开工作单元重读用户、设置并提交；提醒在提交之后发出，复用"口令已修改"。</para>
    /// </remarks>
    public async Task SetPasswordAsync(SetPasswordInputDto input, CancellationToken cancellationToken = default)
    {
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;

        (await GetCurrentUserEntityAsync(cancellationToken)).EnsureLocalPasswordNotSet();

        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);

        using var unit = unitOfWorkManager.Begin(requiresNew: true);
        var user = await GetCurrentUserEntityAsync(cancellationToken);
        userDomainService.SetInitialPassword(user, input.NewPassword);
        await userRepository.UpdateAsync(user, cancellationToken);

        await userSessionDomainService.RevokeAllAsync(user.Id, currentUser.GetSessionId(), cancellationToken);
        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(user.Id, new SecurityAlert(SecurityAlertKind.PasswordChanged), clock.Now),
            cancellationToken);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthPasswordSet,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);

        await unit.CompleteAsync(cancellationToken);
        logger.LogInformation("Current user password set (ID: {UserId})", user.Id);
    }

    /// <summary>设置或清除自己的头像。</summary>
    /// <remarks>
    /// 本人只能上传图片，入参 DTO 已挡掉外部地址（它来自外部登录提供方，不由本人随手填）；
    /// 浏览器端已裁剪缩放，实体按 <see cref="AvatarPolicy"/> 校验体积与真实类型。
    /// </remarks>
    public async Task<UserOutputDto> SetCurrentUserAvatarAsync(SetAvatarInputDto input, CancellationToken cancellationToken = default)
    {
        var user = await GetCurrentUserEntityAsync(cancellationToken);
        user.SetAvatar(input.Avatar);
        await userRepository.UpdateAsync(user, cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthAvatarChanged,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);

        return await ToOutputAsync(user, cancellationToken);
    }

    /// <summary>给自己当前的邮箱发验证码。</summary>
    public async Task<EmailVerificationChallengeOutputDto> SendCurrentUserEmailCodeAsync(CancellationToken cancellationToken = default)
    {
        var user = await GetCurrentUserEntityAsync(cancellationToken);
        user.EnsureEmailUnconfirmed();

        return await emailChallengeStore.IssueAccountEmailAsync(user.Email, cancellationToken);
    }

    /// <summary>用验证码确认自己当前的邮箱。</summary>
    /// <remarks>
    /// 校验针对的是<b>此刻</b>账号上的邮箱：发码之后改过邮箱的话，旧验证码对新地址无效，
    /// 不能用它把一个没验证过的新地址标成已验证。为此读、校验与确认都在本人的凭据锁内完成，
    /// 与改邮箱串行——锁外读出旧地址、校验通过后再写"已确认"，会把期间换上的新地址一并标成已验证。
    /// </remarks>
    public async Task<UserOutputDto> ConfirmCurrentUserEmailAsync(EmailVerificationInputDto input, CancellationToken cancellationToken = default)
    {
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetCurrentUserEntityAsync(cancellationToken);
        if (!await emailChallengeStore.ValidateAccountEmailAsync(user.Email, input, cancellationToken))
        {
            throw new BusinessException(AuthErrorCodes.EmailCodeInvalid, "The email verification code is incorrect or has expired.");
        }

        user.ConfirmEmail();
        await userRepository.UpdateAsync(user, cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthEmailVerified,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);

        await unit.CompleteAsync(cancellationToken);
        return await ToOutputAsync(user, cancellationToken);
    }

    private Task<User> GetCurrentUserEntityAsync(CancellationToken cancellationToken) =>
        GetUserEntityAsync(currentUser.Id!.Value, cancellationToken);

    private async Task<User> GetUserEntityAsync(Guid userId, CancellationToken cancellationToken)
    {
        return await userRepository.GetByIdAsync(userId, cancellationToken)
            ?? throw new BusinessException(UserErrorCodes.NotFound, $"User {userId} not found.")
                .WithData("Id", userId);
    }

    /// <remarks>
    /// 写路径直接用手里刚改过的实体，不回查用户行；角色不随这些写入变化，按已落库的关联读取。
    /// </remarks>
    private async Task<UserOutputDto> ToOutputAsync(User user, CancellationToken cancellationToken)
    {
        var roleNames = await userRepository.GetRoleNamesAsync(user.Id, cancellationToken);
        return ToOutput(user, roleNames);
    }

    /// <remarks>
    /// 角色名由调用方给出：写路径刚分配完角色、关联行尚未落库，映射配置里的实体连接查不到。
    /// 经 <see cref="UserMappings.RoleNamesKey"/> 传入，仍走已注册的 <c>User → UserOutputDto</c> 映射。
    /// </remarks>
    private UserOutputDto ToOutput(User user, List<string> roleNames)
    {
        return objectMapper.Map<User, UserOutputDto>(
            user,
            new Dictionary<string, object> { [UserMappings.RoleNamesKey] = roleNames });
    }
}
