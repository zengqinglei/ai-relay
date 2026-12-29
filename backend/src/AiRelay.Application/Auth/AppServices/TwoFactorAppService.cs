using AiRelay.Domain.Auth.Errors;
using AiRelay.Domain.Auth.Entities;
using AiRelay.Domain.Users.Errors;
using AiRelay.Application.Auth.Dtos;
using AiRelay.Application.Auth.Events;
using AiRelay.Application.Auth.Policies;
using AiRelay.Application.Auth.SecurityAlerts;
using AiRelay.Application.Auth.Sessions;
using AiRelay.Application.Auth.TwoFactor;
using AiRelay.Application.Auth.EmailVerification;
using Leistd.Redaction;
using AiRelay.Domain.Auth.DomainServices;
using AiRelay.Domain.Auth.Passkeys;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Users.DomainServices;
using Leistd.Security.OneTimeCodes;
using Leistd.Ddd.Application.AppServices;
using Leistd.ObjectMapping.Abstractions;
using Leistd.Ddd.Domain.Repositories;
using Leistd.EventBus.Abstractions;
using Leistd.ExceptionHandling;
using Leistd.MultiTenancy.Context;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using Leistd.Security.Users;
using Leistd.Timing;
using Leistd.Lock.Abstractions;
using Leistd.UnitOfWork;
using System.Text.Json;
using Microsoft.Extensions.Caching.Distributed;

namespace AiRelay.Application.Auth.AppServices;

/// <inheritdoc cref="ITwoFactorAppService" />
/// <remarks>
/// <para>待确认的设置放在缓存里而不是用户行上：没确认的设置不该改变账号状态，半途放弃也不留痕。
/// 缓存里存的同样是加密后的密钥，并带着设置 Id 与开始时的安全版本：别处重新开始过（Id 对不上）、
/// 之后凭据变过（安全版本对不上），这一次设置都作废。</para>
/// <para>改写凭据的方法都先取 <see cref="UserCredentialLock"/>，再读用户、改写，并在锁内用手动工作单元提交；
/// 提醒与设置密钥的清理经本地事件在提交之后执行，回滚的变更不发提醒、也不丢掉还能再确认的设置。
/// 再认证失败的计数与审计各自独立提交，不随本类方法的回滚丢失。</para>
/// </remarks>
internal sealed class TwoFactorAppService(
    IRepository<User, Guid> userRepository,
    IRepository<UserPasskey, Guid> passkeyRepository,
    IObjectMapper objectMapper,
    ICurrentUser currentUser,
    ICurrentTenant currentTenant,
    TwoFactorDomainService twoFactorDomainService,
    TwoFactorMethodResolver twoFactorMethods,
    EmailChallengeStore emailChallengeStore,
    UserSessionDomainService userSessionDomainService,
    IPasskeyProtocol passkeyProtocol,
    ILoginSecurityPolicyProvider loginSecurityPolicy,
    IReauthenticationGuard reauthenticationGuard,
    IOperationRecorder operationRecorder,
    ILocalEventBus localEventBus,
    IDistributedCache cache,
    IClock clock,
    IDistributedLock distributedLock,
    IUnitOfWorkManager unitOfWorkManager) : BaseAppService, ITwoFactorAppService
{
    // 身份验证器应用里条目的发行方，生成项目后即项目名
    private const string Issuer = "AiRelay";
    private const string SetupKeyPrefix = "auth:2fa-setup:";
    private static readonly TimeSpan SetupLifetime = TimeSpan.FromMinutes(10);

    /// <inheritdoc />
    public async Task<TwoFactorStatusOutputDto> GetStatusAsync(CancellationToken cancellationToken = default)
    {
        var user = await GetCurrentUserEntityAsync(cancellationToken);
        var policy = await loginSecurityPolicy.GetAsync(cancellationToken);
        var methods = await twoFactorMethods.ResolveAsync(user, cancellationToken);
        return new TwoFactorStatusOutputDto
        {
            Enabled = user.TwoFactorEnabled,
            Passkeys = objectMapper.Map<List<UserPasskey>, List<PasskeyOutputDto>>(
                [.. (await passkeyRepository.GetListAsync(p => p.UserId == user.Id, cancellationToken)).OrderBy(p => p.CreationTime)]),
            PasskeysAvailable = passkeyProtocol.IsAvailable,
            RecoveryCodesLeft = user.RecoveryCodesLeft,
            RequiredByPolicy = policy.RequireTwoFactor,
            PreferredMethod = user.PreferredTwoFactorMethod,
            DefaultMethod = methods.DefaultMethod,
            EmailEnabled = user.EmailTwoFactorEnabled,
            EmailUnavailableReason = await twoFactorMethods.GetEmailUnavailableReasonAsync(user, cancellationToken),
            MaskedEmail = TextRedactor.RedactEmail(user.Email)
        };
    }

    /// <inheritdoc />
    /// <remarks>
    /// <para>先判定近期验证：拿到会话就能把自己的验证器绑上去的话，被盗会话能把本人挡在第二步之外。
    /// 还没有独立因子时是登记第一个因子，认证时刻在有效期内即可（组织要求两步验证的受限会话照常能完成）；
    /// 换绑或已有通行密钥时要求会话近期完成过多因素认证（验证器丢了可以在二次验证里用恢复码）。</para>
    /// </remarks>
    public async Task<TwoFactorSetupOutputDto> BeginSetupAsync(CancellationToken cancellationToken = default)
    {
        await EnsureRecentForEnrollmentAsync(await GetCurrentUserEntityAsync(cancellationToken), cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;

        using var unit = unitOfWorkManager.Begin(requiresNew: true);
        var user = await GetCurrentUserEntityAsync(cancellationToken);
        var replacing = user.TwoFactorEnabled;
        var secret = Totp.GenerateSecret();
        var setup = new PendingSetup(
            Guid.NewGuid(),
            twoFactorDomainService.ProtectSecret(secret),
            user.SecurityStamp,
            replacing);

        await unit.CompleteAsync(cancellationToken);
        await cache.SetStringAsync(
            SetupKey(user.Id),
            JsonSerializer.Serialize(setup),
            new DistributedCacheEntryOptions { AbsoluteExpirationRelativeToNow = SetupLifetime },
            cancellationToken);

        var base32 = Totp.FormatSecret(secret);
        // 同名账号在不同租户各有一个，账号名带上租户，应用里才分得清
        var account = currentTenant.Name is { Length: > 0 } tenantName
            ? $"{user.Username}@{tenantName}"
            : user.Username;
        return new TwoFactorSetupOutputDto
        {
            SetupId = setup.Id,
            Secret = base32,
            OtpAuthUri = Totp.BuildUri(Issuer, account, secret)
        };
    }

    /// <inheritdoc />
    public async Task<TwoFactorRecoveryCodesOutputDto> EnableAsync(
        EnableTwoFactorInputDto input,
        CancellationToken cancellationToken = default)
    {
        await EnsureRecentForEnrollmentAsync(await GetCurrentUserEntityAsync(cancellationToken), cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetCurrentUserEntityAsync(cancellationToken);
        var setup = await GetPendingSetupAsync(user.Id, cancellationToken);
        // 先于"过期"拒绝：首次设置时账号已启用，说明在别处启用过，告诉本人"已经启用"而不是让他重来
        if (setup is { Replacing: false })
        {
            user.EnsureTwoFactorDisabled();
        }

        if (setup is null || setup.Id != input.SetupId!.Value || !user.HasSecurityStamp(setup.SecurityStamp)
            || setup.Replacing != user.TwoFactorEnabled)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorSetupExpired, "The setup is no longer valid. Start again.");
        }

        if (twoFactorDomainService.VerifySetupCode(setup.ProtectedSecret, input.Code, clock.Now) is not { } step)
        {
            throw CodeInvalid();
        }

        // 恢复码是账号级的：换绑时一并换新；首次启用且它是第一个独立因子时发放，已有通行密钥的人沿用原来的
        IReadOnlyList<string> codes = setup.Replacing || user.NeedsRecoveryCodes ? RecoveryCodes.Generate() : [];
        if (setup.Replacing)
        {
            user.ReplaceTwoFactor(setup.ProtectedSecret, codes.Select(RecoveryCodes.Hash), step);
        }
        else
        {
            user.EnableTwoFactor(setup.ProtectedSecret, codes.Count > 0 ? codes.Select(RecoveryCodes.Hash) : null, step);
        }

        await userRepository.UpdateAsync(user, cancellationToken);

        // 登录方式变了：此前的其他会话是在旧的（或没有）第二道门时建立的
        await userSessionDomainService.RevokeAllAsync(user.Id, currentUser.GetSessionId(), cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            setup.Replacing
                ? OperationRecordActions.AuthTwoFactorAuthenticatorReplaced
                : OperationRecordActions.AuthTwoFactorEnabled,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);
        await localEventBus.PublishAsync(new TwoFactorSetupCompletedEvent(user.Id, clock.Now), cancellationToken);
        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(
                user.Id,
                new SecurityAlert(setup.Replacing ? SecurityAlertKind.TwoFactorAuthenticatorReplaced : SecurityAlertKind.TwoFactorEnabled),
                clock.Now),
            cancellationToken);

        await unit.CompleteAsync(cancellationToken);
        return new TwoFactorRecoveryCodesOutputDto { RecoveryCodes = codes };
    }

    /// <inheritdoc />
    /// <remarks>拆掉第二道门要求会话近期完成过多因素认证（不受开关影响）。</remarks>
    public async Task DisableAsync(CancellationToken cancellationToken = default)
    {
        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetCurrentUserEntityAsync(cancellationToken);
        if (!user.TwoFactorEnabled)
            return;

        // 组织要求两步验证时不能拆掉最后一个独立因子；还有通行密钥就照常停用
        if (user.PasskeyCount == 0 && (await loginSecurityPolicy.GetAsync(cancellationToken)).RequireTwoFactor)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorRequiredByPolicy, "Two-factor authentication is required here and cannot be turned off.");
        }

        user.DisableTwoFactor();
        await userRepository.UpdateAsync(user, cancellationToken);
        await userSessionDomainService.RevokeAllAsync(user.Id, currentUser.GetSessionId(), cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthTwoFactorDisabled,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);
        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(user.Id, new SecurityAlert(SecurityAlertKind.TwoFactorDisabled), clock.Now),
            cancellationToken);

        await unit.CompleteAsync(cancellationToken);
    }

    /// <inheritdoc />
    /// <remarks>拿到恢复码等于拿到一组可绕过两步验证的凭据：要求会话近期完成过多因素认证（不受开关影响）。</remarks>
    public async Task<TwoFactorRecoveryCodesOutputDto> RegenerateRecoveryCodesAsync(CancellationToken cancellationToken = default)
    {
        // 先于近期验证拒绝：没有独立因子就没有恢复码
        if (!(await GetCurrentUserEntityAsync(cancellationToken)).HasIndependentFactor)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorNotEnabled, "Two-factor authentication is not turned on.");
        }

        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetCurrentUserEntityAsync(cancellationToken);
        if (!user.HasIndependentFactor)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorNotEnabled, "Two-factor authentication is not turned on.");
        }

        var codes = RecoveryCodes.Generate();
        user.ReplaceRecoveryCodes(codes.Select(RecoveryCodes.Hash));
        await userRepository.UpdateAsync(user, cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthTwoFactorRecoveryCodesRegenerated,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);

        await unit.CompleteAsync(cancellationToken);
        return new TwoFactorRecoveryCodesOutputDto { RecoveryCodes = codes };
    }

    /// <inheritdoc />
    /// <remarks>
    /// <para>开启前先判定近期验证，再把确认码发到当前邮箱：拿到会话的人不能悄悄给账号加一种自己收得到的第二步方式，
    /// 也不能开在一个本人收不到信的地址上。已开启或此刻不能用时先于近期验证拒绝。</para>
    /// <para>还没有任何因子时是登记第一个因子，认证时刻在有效期内即可；已有独立因子时要求会话近期完成过多因素认证。</para>
    /// </remarks>
    public async Task<EmailVerificationChallengeOutputDto> BeginEmailSetupAsync(CancellationToken cancellationToken = default)
    {
        var current = await GetCurrentUserEntityAsync(cancellationToken);
        await EnsureEmailCanBeEnabledAsync(current, cancellationToken);
        await EnsureRecentForEnrollmentAsync(current, cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;

        var user = await GetCurrentUserEntityAsync(cancellationToken);
        await EnsureEmailCanBeEnabledAsync(user, cancellationToken);
        return await emailChallengeStore.IssueTwoFactorEmailSetupAsync(
            new EmailCodeRecipient(user.Id, user.Email, user.SecurityStamp), cancellationToken);
    }

    /// <inheritdoc />
    public async Task EnableEmailAsync(EmailVerificationInputDto input, CancellationToken cancellationToken = default)
    {
        await EnsureRecentForEnrollmentAsync(await GetCurrentUserEntityAsync(cancellationToken), cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetCurrentUserEntityAsync(cancellationToken);
        await EnsureEmailCanBeEnabledAsync(user, cancellationToken);
        // 确认码绑定发码时的账号、地址与安全版本：之后换过邮箱或凭据变过，这个码就不再算数
        var proof = await emailChallengeStore.ValidateTwoFactorEmailSetupAsync(
            user.Email,
            input with { Code = input.Code.Trim() },
            cancellationToken);
        if (proof is null || proof.UserId != user.Id || !user.HasSecurityStamp(proof.SecurityStamp))
        {
            throw new BusinessException(AuthErrorCodes.EmailCodeInvalid, "The email verification code is incorrect or has expired.");
        }

        user.EnableEmailTwoFactor();
        await userRepository.UpdateAsync(user, cancellationToken);
        // 登录方式变了：与启用身份验证器同理，其他会话是在没有这道门时建立的
        await userSessionDomainService.RevokeAllAsync(user.Id, currentUser.GetSessionId(), cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthTwoFactorEmailEnabled,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);
        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(user.Id, new SecurityAlert(SecurityAlertKind.TwoFactorEmailEnabled), clock.Now),
            cancellationToken);

        await unit.CompleteAsync(cancellationToken);
    }

    /// <inheritdoc />
    /// <remarks>关闭等于少一种第二步方式，要求近期验证；本人的其他会话随之退出。组织要求两步验证时也能关：邮箱验证码本就不算满足要求。</remarks>
    public async Task DisableEmailAsync(CancellationToken cancellationToken = default)
    {
        if (!(await GetCurrentUserEntityAsync(cancellationToken)).EmailTwoFactorEnabled)
            return;

        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;

        using var unit = unitOfWorkManager.Begin(requiresNew: true);
        var user = await GetCurrentUserEntityAsync(cancellationToken);
        user.DisableEmailTwoFactor();
        await userRepository.UpdateAsync(user, cancellationToken);
        await userSessionDomainService.RevokeAllAsync(user.Id, currentUser.GetSessionId(), cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthTwoFactorEmailDisabled,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);
        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(user.Id, new SecurityAlert(SecurityAlertKind.TwoFactorEmailDisabled), clock.Now),
            cancellationToken);

        await unit.CompleteAsync(cancellationToken);
    }

    // 能开启的前提与登录时能用的前提相同：组织允许、能发码、邮箱已验证；已开启时告诉本人"已经开着"
    private async Task EnsureEmailCanBeEnabledAsync(User user, CancellationToken cancellationToken)
    {
        if (user.EmailTwoFactorEnabled)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorAlreadyEnabled, "Email verification codes are already turned on.");
        }

        switch (await twoFactorMethods.GetEmailUnavailableReasonAsync(user, cancellationToken))
        {
            case TwoFactorEmailUnavailableReason.NotAllowed:
                throw new BusinessException(AuthErrorCodes.TwoFactorMethodUnavailable, "Your organization doesn't allow email verification codes for signing in.");
            case TwoFactorEmailUnavailableReason.DeliveryUnavailable:
                throw new BusinessException(AuthErrorCodes.EmailVerificationUnavailable, "Email verification is temporarily unavailable. Please contact your administrator.");
            case TwoFactorEmailUnavailableReason.EmailNotVerified:
                user.EnsureEmailUsableForTwoFactor();
                break;
        }
    }

    /// <inheritdoc />
    /// <remarks>只换登录时先给出哪一种，不增减方式，所以不要求确认身份，也不换安全版本；照样留操作记录，本人能查到自己改过。</remarks>
    public async Task SetPreferredMethodAsync(
        SetPreferredTwoFactorMethodInputDto input,
        CancellationToken cancellationToken = default)
    {
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetCurrentUserEntityAsync(cancellationToken);
        user.SetPreferredTwoFactorMethod(input.Method!.Value);
        await userRepository.UpdateAsync(user, cancellationToken);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthTwoFactorPreferredMethodChanged,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);
        await unit.CompleteAsync(cancellationToken);
    }

    private const string CodeInvalidMessage = "The verification code is incorrect.";

    private static BusinessException CodeInvalid() =>
        new(AuthErrorCodes.TwoFactorCodeInvalid, CodeInvalidMessage);

    /// <summary>待确认设置密钥的缓存键。</summary>
    internal static string SetupKey(Guid userId) => SetupKeyPrefix + userId.ToString("N");

    /// <summary>登记因子前的近期验证：还没有独立因子（含只开了邮箱验证码）的身份验证器与通行密钥登记、
    /// 还没有任何因子的邮箱验证码登记，是登记第一个因子，认证时刻在有效期内即可；其余（换绑、添加第二个因子）要求近期多因素。</summary>
    internal static Task EnsureRecentForEnrollmentAsync(
        IReauthenticationGuard guard, bool hasFactor, CancellationToken cancellationToken) =>
        hasFactor ? guard.EnsureRecentAsync(cancellationToken) : guard.EnsureRecentSignInAsync(cancellationToken);

    private Task EnsureRecentForEnrollmentAsync(User user, CancellationToken cancellationToken) =>
        EnsureRecentForEnrollmentAsync(reauthenticationGuard, user.HasIndependentFactor, cancellationToken);

    private async Task<PendingSetup?> GetPendingSetupAsync(Guid userId, CancellationToken cancellationToken)
    {
        var json = await cache.GetStringAsync(SetupKey(userId), cancellationToken);
        if (json is null)
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<PendingSetup>(json);
        }
        catch (JsonException)
        {
            // 读不懂的条目（例如升级前写下的旧格式）按已失效处理，本人重新开始即可
            return null;
        }
    }

    private async Task<User> GetCurrentUserEntityAsync(CancellationToken cancellationToken)
    {
        var userId = currentUser.Id!.Value;
        return await userRepository.GetByIdAsync(userId, cancellationToken)
            ?? throw new BusinessException(UserErrorCodes.NotFound, $"User {userId} not found.")
                .WithData("Id", userId);
    }

    /// <summary>一次待确认的设置。</summary>
    /// <param name="Id">设置 Id，确认时要对得上。</param>
    /// <param name="ProtectedSecret">加密后的新密钥。</param>
    /// <param name="SecurityStamp">开始设置时用户的安全版本。</param>
    /// <param name="Replacing">是否为换绑（开始时已启用）。</param>
    private sealed record PendingSetup(Guid Id, string ProtectedSecret, string SecurityStamp, bool Replacing);
}
