using System.Text.Json;
using AiRelay.Application.Auth.Dtos;
using AiRelay.Application.Auth.Events;
using AiRelay.Application.Auth.Passkeys;
using AiRelay.Application.Auth.Policies;
using AiRelay.Application.Auth.SecurityAlerts;
using AiRelay.Application.Auth.Sessions;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Domain.Auth.DomainServices;
using AiRelay.Domain.Auth.Entities;
using AiRelay.Domain.Auth.Errors;
using AiRelay.Domain.Auth.Passkeys;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Users.Errors;
using Leistd.Ddd.Application.AppServices;
using Leistd.ObjectMapping.Abstractions;
using Leistd.Ddd.Domain.Repositories;
using Leistd.EventBus.Abstractions;
using Leistd.ExceptionHandling;
using Leistd.Lock.Abstractions;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using Leistd.Security.OneTimeCodes;
using Leistd.Security.Users;
using Leistd.Timing;
using Leistd.UnitOfWork;
using Microsoft.Extensions.Logging;

namespace AiRelay.Application.Auth.AppServices;

/// <inheritdoc cref="IPasskeyAppService" />
/// <remarks>
/// <para>登记分两步：先确认是本人、生成创建选项（仪式状态按"本人 + 会话"存在服务端，绑定此刻的安全版本），
/// 浏览器创建凭据后再交回校验并保存。两步之间凭据变过（改口令、增删因子）或换了会话，这次登记作废。</para>
/// <para>改写凭据的方法都在本人的凭据锁内重读用户、改写并在手动工作单元里提交；提醒在提交之后经本地事件发出。
/// 增删通行密钥都会换安全版本：在途的登录第二步与其他仪式随之作废。</para>
/// </remarks>
internal sealed class PasskeyAppService(
    IRepository<User, Guid> userRepository,
    IRepository<UserPasskey, Guid> passkeyRepository,
    IObjectMapper objectMapper,
    PasskeyDomainService passkeyDomainService,
    IPasskeyProtocol passkeyProtocol,
    PasskeyCeremonyStore ceremonies,
    UserSessionDomainService userSessionDomainService,
    ILoginSecurityPolicyProvider loginSecurityPolicy,
    IReauthenticationGuard reauthenticationGuard,
    IOperationRecorder operationRecorder,
    ILocalEventBus localEventBus,
    ICurrentUser currentUser,
    IDistributedLock distributedLock,
    IUnitOfWorkManager unitOfWorkManager,
    IClock clock,
    ILogger<PasskeyAppService> logger) : BaseAppService, IPasskeyAppService
{
    /// <inheritdoc />
    public async Task<IReadOnlyList<PasskeyOutputDto>> GetListAsync(CancellationToken cancellationToken = default) =>
        objectMapper.Map<List<UserPasskey>, List<PasskeyOutputDto>>(
            [.. (await passkeyRepository.GetListAsync(p => p.UserId == currentUser.Id!.Value, cancellationToken)).OrderBy(p => p.CreationTime)]);

    /// <inheritdoc />
    /// <remarks>
    /// 先判定近期验证：拿到会话的人不能给账号添一把自己手里的通行密钥。还没有独立因子时是登记第一个因子，
    /// 认证时刻在有效期内即可（组织要求两步验证的受限会话也能登记，登记完即解除限制）；已有独立因子时要求近期多因素。
    /// 部署没配依赖方时以 <see cref="AuthErrorCodes.PasskeyUnavailable"/> 拒绝。
    /// </remarks>
    public async Task<PasskeyOptionsOutputDto> BeginRegistrationAsync(CancellationToken cancellationToken = default)
    {
        EnsureAvailable();
        await EnsureRecentForEnrollmentAsync(cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;

        var user = await GetCurrentUserAsync(cancellationToken);
        var existing = await passkeyRepository.GetListAsync(p => p.UserId == user.Id, cancellationToken);
        var name = user.Username;
        var displayName = user.DisplayName ?? user.Username;
        var ceremony = passkeyProtocol.BeginRegistration(
            new PasskeyAccount(user.Id.ToByteArray(), name, displayName),
            existing.Select(p => new PasskeyDescriptor(p.CredentialId, p.GetTransports())));
        await ceremonies.SaveForSessionAsync(
            PasskeyCeremonyPurpose.Registration, user.Id, currentUser.GetSessionId(), ceremony.State, user.SecurityStamp, cancellationToken);
        return OptionsOutput(ceremony.Options);
    }

    /// <inheritdoc />
    /// <remarks>
    /// 同一认证器重复登记由浏览器按排除列表挡住；别处已登记同一凭据时以 <see cref="AuthErrorCodes.PasskeyAlreadyRegistered"/> 拒绝。
    /// 本人的其他会话随之退出：与启用身份验证器同理，它们是在没有这道门时建立的。
    /// </remarks>
    public async Task<PasskeyRegistrationOutputDto> CompleteRegistrationAsync(
        CompletePasskeyRegistrationInputDto input,
        CancellationToken cancellationToken = default)
    {
        EnsureAvailable();
        await EnsureRecentForEnrollmentAsync(cancellationToken);
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetCurrentUserAsync(cancellationToken);
        var state = await ceremonies.TakeForSessionAsync(
            PasskeyCeremonyPurpose.Registration, user.Id, currentUser.GetSessionId(), user.SecurityStamp, cancellationToken)
            ?? throw CeremonyExpired();

        PasskeyCredentialData credential;
        try
        {
            credential = await passkeyProtocol.CompleteRegistrationAsync(state, input.Credential!.Value.GetRawText(), cancellationToken);
        }
        catch (PasskeyVerificationException exception)
        {
            logger.LogWarning(exception, "Passkey registration for user {UserId} was rejected", user.Id);
            throw VerificationFailed();
        }

        IReadOnlyList<string> codes = user.NeedsRecoveryCodes ? RecoveryCodes.Generate() : [];
        var passkey = await passkeyDomainService.RegisterAsync(
            user, credential, input.Name, codes.Count > 0 ? codes.Select(RecoveryCodes.Hash) : null, cancellationToken);
        await userRepository.UpdateAsync(user, cancellationToken);
        await userSessionDomainService.RevokeAllAsync(user.Id, currentUser.GetSessionId(), cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthTwoFactorPasskeyAdded,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);
        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(user.Id, new SecurityAlert(SecurityAlertKind.PasskeyAdded), clock.Now),
            cancellationToken);

        await unit.CompleteAsync(cancellationToken);
        return new PasskeyRegistrationOutputDto { Passkey = objectMapper.Map<UserPasskey, PasskeyOutputDto>(passkey), RecoveryCodes = codes };
    }

    /// <inheritdoc />
    /// <remarks>只改显示用的名称，不增减方式：不要求确认身份、不换安全版本，照样留操作记录。</remarks>
    public async Task<PasskeyOutputDto> RenameAsync(Guid id, RenamePasskeyInputDto input, CancellationToken cancellationToken = default)
    {
        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetCurrentUserAsync(cancellationToken);
        var passkey = await passkeyDomainService.RenameAsync(user, id, input.Name, cancellationToken);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthTwoFactorPasskeyRenamed,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);
        await unit.CompleteAsync(cancellationToken);
        return objectMapper.Map<UserPasskey, PasskeyOutputDto>(passkey);
    }

    /// <inheritdoc />
    /// <remarks>
    /// <para>拆掉一道门要求近期多因素（不受开关影响）。组织要求两步验证、它又是最后一个独立因子时以
    /// <see cref="AuthErrorCodes.TwoFactorRequiredByPolicy"/> 拒绝。</para>
    /// <para>最后一个独立因子去掉时恢复码随之作废；本人的其他会话随之退出。</para>
    /// </remarks>
    public async Task RemoveAsync(Guid id, CancellationToken cancellationToken = default)
    {
        // 先于近期验证拒绝：不存在的、或组织要求下删不得的，不必先去验证
        var current = await GetCurrentUserAsync(cancellationToken);
        await passkeyDomainService.GetOwnAsync(current, id, cancellationToken);
        await EnsureRemovableAsync(current, cancellationToken);
        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);

        var userId = currentUser.Id!.Value;
        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(userId), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;

        using var unit = unitOfWorkManager.Begin(requiresNew: true);
        var user = await GetCurrentUserAsync(cancellationToken);
        var passkey = await passkeyDomainService.GetOwnAsync(user, id, cancellationToken);
        await EnsureRemovableAsync(user, cancellationToken);
        await passkeyDomainService.RemoveAsync(user, passkey, cancellationToken);
        await userRepository.UpdateAsync(user, cancellationToken);
        await userSessionDomainService.RevokeAllAsync(user.Id, currentUser.GetSessionId(), cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.AuthTwoFactorPasskeyRemoved,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            OperationRecordAuthorizations.AuthenticatedSelf,
            cancellationToken);
        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(user.Id, new SecurityAlert(SecurityAlertKind.PasskeyRemoved), clock.Now),
            cancellationToken);
        await unit.CompleteAsync(cancellationToken);
    }

    private async Task EnsureRemovableAsync(User user, CancellationToken cancellationToken)
    {
        if (!user.TwoFactorEnabled && user.PasskeyCount == 1 &&
            (await loginSecurityPolicy.GetAsync(cancellationToken)).RequireTwoFactor)
        {
            throw new BusinessException(
                AuthErrorCodes.TwoFactorRequiredByPolicy,
                "Two-factor authentication is required here and cannot be turned off.");
        }
    }

    private async Task EnsureRecentForEnrollmentAsync(CancellationToken cancellationToken) =>
        await TwoFactorAppService.EnsureRecentForEnrollmentAsync(
            reauthenticationGuard, (await GetCurrentUserAsync(cancellationToken)).HasIndependentFactor, cancellationToken);

    private void EnsureAvailable()
    {
        if (!passkeyProtocol.IsAvailable)
        {
            throw new BusinessException(
                AuthErrorCodes.PasskeyUnavailable,
                "Passkeys aren't available on this site right now. Contact your administrator.");
        }
    }

    private async Task<User> GetCurrentUserAsync(CancellationToken cancellationToken) =>
        await userRepository.GetByIdAsync(currentUser.Id!.Value, cancellationToken)
        ?? throw new BusinessException(UserErrorCodes.NotFound, "User does not exist.");

    internal static PasskeyOptionsOutputDto OptionsOutput(string options, string? ceremony = null)
    {
        using var document = JsonDocument.Parse(options);
        return new PasskeyOptionsOutputDto { Options = document.RootElement.Clone(), Ceremony = ceremony };
    }

    internal static BusinessException CeremonyExpired() =>
        new(AuthErrorCodes.PasskeyCeremonyExpired, "This passkey request has expired. Try again.");

    internal static BusinessException VerificationFailed() =>
        new(AuthErrorCodes.PasskeyVerificationFailed, "The passkey couldn't be verified. Try again.");

}
