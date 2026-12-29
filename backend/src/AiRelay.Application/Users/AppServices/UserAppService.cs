using Leistd.Data.Querying;
using Leistd.UnitOfWork.Attributes;
using AiRelay.Domain.Users.Errors;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Domain.Users.DomainServices;
using Leistd.UnitOfWork;
using AiRelay.Domain.Auth.DomainServices;
using AiRelay.Application.Auth.Events;
using AiRelay.Application.Auth.Policies;
using AiRelay.Application.Auth.Sessions;
using AiRelay.Application.Auth.SecurityAlerts;
using Leistd.EventBus.Abstractions;
using Leistd.Lock.Abstractions;
using AiRelay.Application.Permissions.Provider;
using AiRelay.Application.Roles.Dtos;
using AiRelay.Application.Users.Avatars;
using AiRelay.Application.Users.Validators;
using AiRelay.Application.Users.Dtos;
using AiRelay.Application.Users.Mappings;
using AiRelay.Domain.Users.Policies;
using AiRelay.Application.Shared.Paging;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Users.Repositories;
using Leistd.Ddd.Application.AppServices;
using Microsoft.Extensions.Logging;

using Leistd.Security.Users;
using Leistd.ExceptionHandling;
using Leistd.Authorization.Checking;
using Leistd.ObjectMapping.Abstractions;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using Leistd.Data.Paging;
using Leistd.Timing;
using Microsoft.Extensions.Localization;

namespace AiRelay.Application.Users.AppServices;

/// <summary>用户应用服务。</summary>
internal sealed class UserAppService(
    IUserRepository userRepository,
    IRoleRepository roleRepository,
    IPermissionChecker permissionChecker,
    IOperationRecorder operationRecorder,
    UserDomainService userDomainService,
    IUnitOfWorkManager unitOfWorkManager,
    UserSortingValidator userSortingValidator,
    UserAccessRevoker accessRevoker,
    PasskeyDomainService passkeyDomainService,
    ILocalEventBus localEventBus,
    IDistributedLock distributedLock,
    IReauthenticationGuard reauthenticationGuard,
    ICurrentUser currentUser,
    ILogger<UserAppService> logger,
    IStringLocalizer localizer,
    IClock clock,
    IObjectMapper objectMapper,
    IQueryableAsyncExecuter asyncExecuter) : BaseAppService, IUserAppService
{
    /// <summary>获取用户列表（分页）。</summary>
    public async Task<PagedResult<UserManagementOutputDto>> GetPagedListAsync(
        GetUserPagedInputDto input,
        CancellationToken cancellationToken = default)
    {
        var ordered = (await userRepository.GetQueryableWithRolesAsync(cancellationToken)).OrderBySorting(input.Sorting);
        userSortingValidator.Validate(ordered);
        IQueryable<User> userQuery = ordered.ThenBy(user => user.Id);

        if (!string.IsNullOrWhiteSpace(input.Keyword))
        {
            // 不区分大小写的包含匹配：列转小写可译成 SQL lower()，InMemory 同样可执行
            var keyword = input.Keyword.Trim().ToLowerInvariant();
            userQuery = userQuery.Where(u =>
                u.Username.ToLower().Contains(keyword)
                || u.Email.ToLower().Contains(keyword)
                || (u.DisplayName != null && u.DisplayName.ToLower().Contains(keyword)));
        }

        if (input.IsActive.HasValue)
        {
            userQuery = userQuery.Where(u => u.IsActive == input.IsActive.Value);
        }

        if (input.IsEmailVerified.HasValue)
        {
            userQuery = userQuery.Where(u => u.EmailConfirmed == input.IsEmailVerified.Value);
        }

        if (input.Roles is { Count: > 0 })
        {
            // 规范化：去 null/空白（模型绑定会把空白项转为 null）、去重；单项长度已由入参 DTO 校验。
            var roleNames = input.Roles
                .Where(r => !string.IsNullOrWhiteSpace(r))
                .Select(r => r.Trim())
                .Distinct(StringComparer.Ordinal)
                .ToList();
            if (roleNames.Count > 0)
            {
                var matchedRoles = await roleRepository.GetListAsync(r => roleNames.Contains(r.Name), cancellationToken);
                var roleIds = matchedRoles.Select(r => r.Id).ToList();
                if (roleIds.Count == 0)
                {
                    return new PagedResult<UserManagementOutputDto>(0, []);
                }

                userQuery = userQuery.Where(u => u.Roles.Any(ur => roleIds.Contains(ur.RoleId)));
            }
        }

        var totalCount = await asyncExecuter.CountAsync(userQuery, cancellationToken);
        var users = await asyncExecuter.ToListAsync(
            userQuery.Skip(input.Offset).Take(input.Limit),
            cancellationToken);

        var userDtos = await MapToOutputsAsync(users, cancellationToken);
        return new PagedResult<UserManagementOutputDto>(totalCount, userDtos);
    }


    /// <summary>获取用户详情。</summary>
    public async Task<UserManagementOutputDto> GetAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var user = await GetUserWithRolesOrThrowAsync(id, cancellationToken);
        return await MapToOutputAsync(user, cancellationToken);
    }

    /// <summary>创建用户。</summary>
    /// <remarks>建用户、补管理字段、分配角色三次写入必须同生共死：中途失败会留下没有任何角色的用户。</remarks>
    [UnitOfWork]
    public async Task<UserManagementOutputDto> CreateAsync(CreateUserInputDto input, CancellationToken cancellationToken = default)
    {
        var username = input.Username.Trim();
        var email = input.Email.Trim();
        var displayName = input.DisplayName?.Trim();

        // 不与用户名同行记邮箱，理由同 AuthAppService：用户名常常就是邮箱本地部，
        // 同一行给出本地部与域名等于把脱敏拼回去
        logger.LogInformation("Creating user {Username}", username);

        // 创建时携带角色等同于一次角色分配，因此除创建权限外还必须持有 ManageRoles，
        // 否则只拥有创建权限的主体可以直接造出一个管理员账号。
        var roles = input.RoleIds.Count > 0
            ? await GetRolesWithManageRolesCheckAsync(input.RoleIds, cancellationToken)
            : await roleRepository.GetDefaultRolesAsync(cancellationToken);
        // 显式带角色是管理他人的敏感操作；默认角色照常分配，不要求近期验证
        if (input.RoleIds.Count > 0)
        {
            await reauthenticationGuard.EnsureRecentForOthersAsync(cancellationToken);
        }

        var user = await userDomainService.CreateUserAsync(
            username, email, input.Password, displayName, cancellationToken: cancellationToken);
        user.SetAvatar(input.Avatar?.Trim());
        if (input.IsEmailVerified)
        {
            user.ConfirmEmail();
        }

        if (!input.IsActive)
        {
            user.Disable();
        }

        user.AssignRoles(roles.Select(role => role.Id));
        await userRepository.UpdateAsync(user, cancellationToken);

        logger.LogInformation("User created (ID: {Id})", user.Id);

        // 跟随本方法的 [UnitOfWork] 边界：建用户回滚，这条记录一并回滚，不留"记了但没发生"的假账
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.UserCreated,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            PermissionConstant.Users.Create,
            cancellationToken);

        return MapToOutput(user, roles);
    }

    /// <summary>更新用户。</summary>
    /// <remarks>
    /// <para>资源服务形态下没有这个入口：用户名、邮箱、显示名归签发方所有，本地改了没有回写通道，
    /// 只会与签发方漂移。那一侧的资料由 <c>ResourceUserProvisioningMiddleware</c> 每次访问按令牌刷新。</para>
    /// <para>改邮箱或把邮箱标为已验证时要求近期验证（见 <see cref="EnsureRecentVerificationAsync"/>）：
    /// 已验证的邮箱是按邮箱关联外部登录的依据，被盗的管理员会话据此就能把别人的账号接到自己的外部账号上。
    /// 只改显示名、头像不要求。之后才取目标用户的凭据锁读、改并提交，与本人同时进行的改邮箱、确认邮箱互不覆盖。</para>
    /// <para>换了邮箱时提交之后提醒本人（<see cref="EmailChangedEvent"/>）：旧地址取自锁内读到的行。</para>
    /// </remarks>
    public async Task<UserManagementOutputDto> UpdateAsync(Guid id, UpdateUserInputDto input, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Updating user {Id}", id);

        // 拒绝先于近期验证：注定被拒的请求不必先去验证
        var target = await GetUserOrThrowAsync(id, cancellationToken);
        EnsureUpdatable(target);
        if (IsSensitiveManagementChange(target, input))
        {
            await EnsureRecentVerificationAsync(id, cancellationToken);
        }

        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(id), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetUserWithRolesOrThrowAsync(id, cancellationToken);
        EnsureUpdatable(user);

        // 换掉之前的地址与验证状态取自锁内读到的这一行：提醒发给被换掉的地址，不取请求里的任何值
        var previousEmail = user.Email;
        var previousEmailConfirmed = user.EmailConfirmed;
        var hadEmailFactor = user.EmailTwoFactorEnabled;

        // 编辑表单会把读到的头像地址原样送回，那表示"没改"，换回存储的原值再校验。
        await userDomainService.UpdateManagementAsync(
            user,
            input.Email.Trim(),
            input.DisplayName?.Trim(),
            AvatarUrls.ResolveSubmitted(user, input.Avatar),
            input.IsEmailVerified,
            cancellationToken);
        // 角色不在此处变更：普通资料更新与角色分配是两个命令、两个权限。
        await userRepository.UpdateAsync(user, cancellationToken);

        logger.LogInformation("User updated (ID: {Id})", user.Id);

        // 与领域判定"换了邮箱"同一口径（大小写不敏感）：只改大小写不算换地址
        if (!string.Equals(previousEmail, user.Email, StringComparison.OrdinalIgnoreCase))
        {
            await localEventBus.PublishAsync(
                new EmailChangedEvent(user.Id, previousEmail, previousEmailConfirmed, currentUser.Id, clock.Now),
                cancellationToken);
        }

        // 补齐成功路径：此前只有 UserController 上的 [OperationRecordAction] 记被拒的更新，
        // 成功反而不留痕——而注解自己的文档写着"与成功路径使用的值逐字一致"，它预设了这里存在。
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.UserUpdated,
            OperationTarget.For(id, user.DisplayName ?? user.Username),
            PermissionConstant.Users.Update,
            cancellationToken);
        // 撤销放在最后，时序见 UserAccessRevoker
        if (hadEmailFactor && !user.EmailTwoFactorEnabled)
        {
            // 换地址关掉了该用户的邮箱验证码（见 User.UpdateManagement）：少了一种第二步，全部会话退出；
            // 改的是自己时保留当前这台，与停用、重置两步验证同一口径
            await accessRevoker.RevokeAllAsync(
                user.Id, user.Id == currentUser.Id ? currentUser.GetSessionId() : null, cancellationToken);
        }

        await unit.CompleteAsync(cancellationToken);

        return await MapToOutputAsync(user, cancellationToken);
    }

    private void EnsureUpdatable(User user)
    {
        if (!user.CanBeManagedBy(currentUser.Id))
        {
            throw new BusinessException(UserErrorCodes.SuperAdminUpdateForbidden, "The built-in super administrator cannot be updated by other administrators.");
        }
    }

    // 与领域判定"换了邮箱"同一口径（大小写不敏感）；标为已验证也算：已验证的邮箱是按邮箱关联外部登录的依据
    private static bool IsSensitiveManagementChange(User user, UpdateUserInputDto input) =>
        !string.Equals(user.Email, input.Email.Trim(), StringComparison.OrdinalIgnoreCase) ||
        (input.IsEmailVerified && !user.EmailConfirmed);

    /// <summary>管理入口上的近期验证：操作他人受开关控制；操作的是自己时属于本人账户安全，始终要求。</summary>
    private Task EnsureRecentVerificationAsync(Guid targetId, CancellationToken cancellationToken) =>
        targetId == currentUser.Id
            ? reauthenticationGuard.EnsureRecentAsync(cancellationToken)
            : reauthenticationGuard.EnsureRecentForOthersAsync(cancellationToken);

    /// <summary>启用用户。</summary>
    /// <remarks>两种形态都保留：即使身份由签发方发放，本服务仍要能就地停掉一个人的访问。</remarks>
    public async Task EnableAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var user = await GetUserOrThrowAsync(id, cancellationToken);
        await EnsureRecentVerificationAsync(id, cancellationToken);
        await EnableCoreAsync(user, cancellationToken);
    }

    // 规则与留痕只写在这里，单个入口与批量入口共用
    private async Task EnableCoreAsync(User user, CancellationToken cancellationToken)
    {
        if (!user.CanBeManagedBy(currentUser.Id))
        {
            throw new BusinessException(UserErrorCodes.SuperAdminOperationForbidden, "The built-in super administrator cannot be operated on by other administrators.");
        }

        // 已启用时静默成功、不留记录（同解锁）：重复点击不该留下一串没发生过的事
        if (user.IsActive)
        {
            return;
        }

        user.Enable();
        await userRepository.UpdateAsync(user, cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.UserEnabled,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            PermissionConstant.Users.Update,
            cancellationToken);
    }

    /// <summary>禁用用户。</summary>
    /// <remarks>停用与撤销同生共死；撤销的时序见 <see cref="UserAccessRevoker"/>。</remarks>
    [UnitOfWork]
    public async Task DisableAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var user = await GetUserOrThrowAsync(id, cancellationToken);
        await EnsureRecentVerificationAsync(id, cancellationToken);
        await DisableCoreAsync(user, cancellationToken);
    }

    // 规则与留痕只写在这里，单个入口与批量入口共用；工作单元由入口给出
    private async Task DisableCoreAsync(User user, CancellationToken cancellationToken)
    {
        if (!user.CanBeManagedBy(currentUser.Id))
        {
            throw new BusinessException(UserErrorCodes.SuperAdminDisableForbidden, "The built-in super administrator cannot be disabled by other administrators.");
        }
        if (!user.CanBeDisabled())
        {
            throw new BusinessException(UserErrorCodes.SuperAdminDisableSelfForbidden, "The built-in super administrator cannot disable itself.");
        }
        // 拒绝必须在任何写入之前：后面的撤销会把操作者自己的会话一起作废
        if (!user.CanBeDisabledBy(currentUser.Id))
        {
            throw new BusinessException(UserErrorCodes.SelfDisableForbidden, "You cannot disable your own account.");
        }

        var wasActive = user.IsActive;
        user.Disable();
        await userRepository.UpdateAsync(user, cancellationToken);

        // 记录只在状态真正变化时写；下面的撤销照做，兜住此前遗留的会话与令牌
        if (wasActive)
        {
            await operationRecorder.RecordSucceededAsync(
                OperationRecordActions.UserDisabled,
                OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
                PermissionConstant.Users.Update,
                cancellationToken);
        }

        // 已在线的会话与已签发的令牌随之作废：登录时的启用检查挡不住它们
        await accessRevoker.RevokeAllAsync(user.Id, keepSessionId: null, cancellationToken);
    }

    /// <summary>重置用户密码，并撤销该用户的全部会话。</summary>
    /// <remarks>
    /// <para>要求近期验证（见 <see cref="EnsureRecentVerificationAsync"/>）：被盗的管理员会话不能直接把别人的口令换成自己知道的。
    /// 重置的是自己时始终要求，这条路径保留（本人经用户管理重置口令并保留当前会话）。</para>
    /// <para>之后才取目标用户的凭据锁读、改并提交：同时进行的口令登录要么先登记完会话、
    /// 被这里一并撤掉，要么等这里提交后再按新口令判定。口令与撤销同生共死；提醒在提交之后发出。</para>
    /// </remarks>
    public async Task ResetPasswordAsync(Guid id, ResetUserPasswordInputDto input, CancellationToken cancellationToken = default)
    {
        await EnsureRecentVerificationAsync(id, cancellationToken);

        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(id), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetUserOrThrowAsync(id, cancellationToken);
        if (!user.CanBeManagedBy(currentUser.Id))
        {
            throw new BusinessException(UserErrorCodes.SuperAdminResetPasswordForbidden, "The built-in super administrator's password cannot be reset by other administrators.");
        }

        userDomainService.ResetPassword(user, input.Password);
        await userRepository.UpdateAsync(user, cancellationToken);

        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(user.Id, new SecurityAlert(SecurityAlertKind.PasswordReset), clock.Now),
            cancellationToken);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.UserPasswordReset,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            PermissionConstant.Users.Update,
            cancellationToken);

        // 密码被管理员重置，意味着账号可能已不在本人掌控之下：此前的会话全部作废。
        // 重置的是自己时保留当前这台，免得操作完把自己踢出去
        await accessRevoker.RevokeAllAsync(
            user.Id,
            user.Id == currentUser.Id ? currentUser.GetSessionId() : null,
            cancellationToken);
        await unit.CompleteAsync(cancellationToken);
    }

    /// <summary>解除用户的登录锁定。</summary>
    /// <remarks>
    /// 未锁定时静默成功、不留记录：解锁是幂等的，重复点击不该在操作记录里留下一串没发生过的事。
    /// </remarks>
    public async Task UnlockAsync(Guid id, CancellationToken cancellationToken = default)
    {
        await UnlockCoreAsync(await GetUserOrThrowAsync(id, cancellationToken), cancellationToken);
    }

    // 规则与留痕只写在这里，单个入口与批量入口共用
    private async Task UnlockCoreAsync(User user, CancellationToken cancellationToken)
    {
        if (!user.Lockout.HasAnythingToClear)
        {
            return;
        }

        user.Unlock();
        await userRepository.UpdateAsync(user, cancellationToken);

        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.UserUnlocked,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            PermissionConstant.Users.Update,
            cancellationToken);
    }

    /// <summary>重置用户的两步验证：停用并清掉密钥与恢复码，该用户的会话全部失效。</summary>
    /// <remarks>
    /// <para>给丢了手机又没了恢复码的人用。会话一并作废：能走到这一步，说明账号的第二道门已经不在本人手里。
    /// 所在租户要求两步验证时，本人下次登录会被带去重新设置。</para>
    /// <para>不能重置自己（<see cref="User.CanTwoFactorBeResetBy"/>）：本人走个人安全设置的换绑或停用。
    /// 要求近期验证（管理他人，受开关控制）——被盗的管理员会话不能直接拆掉别人的第二道门，
    /// 单独重置口令对启用了两步验证的账号仍然登不进去，两步一起做才能接管。</para>
    /// <para>拒绝（内置超管、重置自己）先于近期验证。之后才取目标用户的凭据锁读、改并提交，
    /// 与本人同时进行的换绑、重发、登录第二步互不覆盖；提醒在提交之后发出。</para>
    /// </remarks>
    public async Task ResetTwoFactorAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var actorId = currentUser.Id!.Value;
        EnsureTwoFactorResettable(await GetUserOrThrowAsync(id, cancellationToken), actorId);
        await reauthenticationGuard.EnsureRecentForOthersAsync(cancellationToken);

        await using var held = await distributedLock.LockAsync(UserCredentialLock.Key(id), cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        cancellationToken = lockScope.Token;
        using var unit = unitOfWorkManager.Begin(requiresNew: true);

        var user = await GetUserOrThrowAsync(id, cancellationToken);
        EnsureTwoFactorResettable(user, actorId);
        if (!user.HasSecondFactor)
        {
            return;
        }

        await passkeyDomainService.ResetSecondFactorsAsync(user, cancellationToken);
        await userRepository.UpdateAsync(user, cancellationToken);

        await localEventBus.PublishAsync(
            new SecurityAlertRequestedEvent(user.Id, new SecurityAlert(SecurityAlertKind.TwoFactorReset), clock.Now),
            cancellationToken);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.UserTwoFactorReset,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            PermissionConstant.Users.Update,
            cancellationToken);

        await accessRevoker.RevokeAllAsync(user.Id, keepSessionId: null, cancellationToken);
        await unit.CompleteAsync(cancellationToken);
    }

    private static void EnsureTwoFactorResettable(User user, Guid actorId)
    {
        if (!user.CanBeManagedBy(actorId))
        {
            throw new BusinessException(UserErrorCodes.SuperAdminOperationForbidden, "The built-in super administrator cannot be operated on by other administrators.");
        }

        if (!user.CanTwoFactorBeResetBy(actorId))
        {
            throw new BusinessException(UserErrorCodes.SelfTwoFactorResetForbidden, "You can't reset your own two-factor authentication here. Use your security settings.");
        }
    }

    /// <summary>删除用户（软删除）。</summary>
    /// <remarks>
    /// 软删除保留该用户的直授权限与授权版本：软删除是可恢复的，恢复后权限跟着一起回来才合理；
    /// 删了权限再恢复，得到的是一个"存在但什么都不能做"的账号，没人会预期这个结果。
    /// 主体被永久删除时才调用 <c>IPermissionGrantManager.RemoveProviderAsync</c> 清理，
    /// 例如角色删除（<c>RoleAppService.DeleteAsync</c>）。
    /// <para>站内通知一并删掉：它们只对本人有意义，留下来就是没人能读、也没人能删的孤儿行。</para>
    /// <para>删除、清理与撤销同生共死；撤销的时序见 <see cref="UserAccessRevoker"/>。</para>
    /// <para>删除幂等：用户不存在（含已删除）时直接成功，不写操作记录——什么也没删。</para>
    /// </remarks>
    [UnitOfWork]
    public async Task DeleteAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var user = await userRepository.GetByIdAsync(id, cancellationToken);
        if (user is null)
            return;

        logger.LogInformation("Deleting user {Id}", id);
        if (!user.CanBeDeleted())
        {
            throw new BusinessException(UserErrorCodes.SuperAdminDeleteForbidden, "The built-in super administrator cannot be deleted.");
        }
        if (!user.CanBeDeletedBy(currentUser.Id))
        {
            throw new BusinessException(UserErrorCodes.SelfDeleteForbidden, "You cannot delete your own account.");
        }

        await userRepository.DeleteAsync(user, cancellationToken);
        logger.LogInformation("User deleted (ID: {Id})", id);

        // 名字在删除前就握在手里（user 变量即是）：删完再查什么都查不到，
        // 而审计要回答的正是"当时删掉的是谁"。
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.UserDeleted,
            OperationTarget.For(id, user.DisplayName ?? user.Username),
            PermissionConstant.Users.Delete,
            cancellationToken);

        await accessRevoker.RevokeAllAsync(user.Id, keepSessionId: null, cancellationToken);
    }

    private async Task<User> GetUserOrThrowAsync(Guid id, CancellationToken cancellationToken)
        => await userRepository.GetByIdAsync(id, cancellationToken) ?? throw UserNotFound(id);

    private async Task<User> GetUserWithRolesOrThrowAsync(Guid id, CancellationToken cancellationToken)
        => await userRepository.GetWithRolesAsync(id, cancellationToken) ?? throw UserNotFound(id);

    private static BusinessException UserNotFound(Guid id)
        => new BusinessException(UserErrorCodes.NotFound, $"User {id} not found.").WithData("Id", id);

    /// <inheritdoc />
    public async Task<UserAvatarOutputDto?> GetAvatarAsync(Guid id, CancellationToken cancellationToken = default)
    {
        if (currentUser.Id != id && !await permissionChecker.IsGrantedAsync(PermissionConstant.Users.Default, cancellationToken))
            return null;
        var avatar = (await userRepository.GetByIdAsync(id, cancellationToken))?.Avatar;
        return avatar is not null && AvatarPolicy.TryReadImage(avatar, out var image)
            ? new UserAvatarOutputDto(image.ContentType, image.Bytes, AvatarUrls.VersionOf(avatar))
            : null;
    }

    /// <summary>查询用户当前角色。</summary>
    public async Task<IReadOnlyList<RoleBriefOutputDto>> GetRolesAsync(
        Guid id,
        CancellationToken cancellationToken = default)
    {
        var roleIds = (await GetUserWithRolesOrThrowAsync(id, cancellationToken)).GetRoleIds();
        if (roleIds.Count == 0)
        {
            return [];
        }

        var roles = (await roleRepository.GetListAsync(r => roleIds.Contains(r.Id), cancellationToken)).ToList();
        return ToRoleBriefs(roles);
    }

    /// <summary>替换用户角色。调用方必须持有 App.Users.ManageRoles，由 Controller 上的策略保证。</summary>
    /// <remarks>撤销与新增在同一工作单元提交：拆成两次提交时，后一步失败会把用户留在零角色状态。</remarks>
    [UnitOfWork]
    public async Task<IReadOnlyList<RoleBriefOutputDto>> ReplaceRolesAsync(
        Guid id,
        UpdateUserRolesInputDto input,
        CancellationToken cancellationToken = default)
    {
        var user = await GetUserWithRolesOrThrowAsync(id, cancellationToken);
        EnsureRolesCanBeManaged(user);
        await EnsureRecentVerificationAsync(id, cancellationToken);

        var roles = await GetRolesByIdsAsync(input.RoleIds, cancellationToken);
        user.ReplaceRoles(roles.Select(role => role.Id));
        await userRepository.UpdateAsync(user, cancellationToken);

        logger.LogInformation("User roles replaced (ID: {Id}, role count: {Count})", id, roles.Count);

        // 本方法标了 [UnitOfWork]：这条记录跟随该工作单元，角色替换回滚则记录一并回滚——
        // 成功记录必须与它描述的那次变更同生共死。与下面的 UpdateAsync 不同，那里没有工作单元。
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.UserRolesReplaced,
            OperationTarget.For(id, user.DisplayName ?? user.Username),
            PermissionConstant.Users.ManageRoles,
            cancellationToken);

        return ToRoleBriefs(roles);
    }

    /// <inheritdoc />
    public async Task<BatchOperationOutputDto> BatchEnableAsync(
        BatchUsersInputDto input,
        CancellationToken cancellationToken = default)
    {
        // 整批只判定一次，在任何一条写入之前
        await reauthenticationGuard.EnsureRecentForOthersAsync(cancellationToken);
        return await ExecuteBatchAsync(
            input.Ids,
            OperationRecordActions.UserEnabled,
            PermissionConstant.Users.Update,
            GetUserOrThrowAsync,
            EnableCoreAsync,
            cancellationToken);
    }

    /// <inheritdoc />
    public async Task<BatchOperationOutputDto> BatchDisableAsync(
        BatchUsersInputDto input,
        CancellationToken cancellationToken = default)
    {
        await reauthenticationGuard.EnsureRecentForOthersAsync(cancellationToken);
        return await ExecuteBatchAsync(
            input.Ids,
            OperationRecordActions.UserDisabled,
            PermissionConstant.Users.Update,
            GetUserOrThrowAsync,
            DisableCoreAsync,
            cancellationToken);
    }

    /// <inheritdoc />
    public Task<BatchOperationOutputDto> BatchUnlockAsync(
        BatchUsersInputDto input,
        CancellationToken cancellationToken = default)
        => ExecuteBatchAsync(
            input.Ids,
            OperationRecordActions.UserUnlocked,
            PermissionConstant.Users.Update,
            GetUserOrThrowAsync,
            UnlockCoreAsync,
            cancellationToken);

    /// <inheritdoc />
    /// <remarks>
    /// 角色在逐条执行之前解析一次：有不存在的角色时整个请求被拒，一条都不执行。
    /// 记录沿用角色替换的动作码，它回答的是同一个问题——这个人的角色变了。
    /// </remarks>
    public async Task<BatchOperationOutputDto> BatchAssignRolesAsync(
        BatchAssignUserRolesInputDto input,
        CancellationToken cancellationToken = default)
    {
        var roleIds = (await GetRolesByIdsAsync(input.RoleIds, cancellationToken)).Select(role => role.Id).ToList();
        await reauthenticationGuard.EnsureRecentForOthersAsync(cancellationToken);
        return await ExecuteBatchAsync(
            input.Ids,
            OperationRecordActions.UserRolesReplaced,
            PermissionConstant.Users.ManageRoles,
            GetUserWithRolesOrThrowAsync,
            (user, ct) => AssignRolesCoreAsync(user, roleIds, ct),
            cancellationToken);
    }

    /// <remarks>用户须已带角色读取。</remarks>
    private async Task AssignRolesCoreAsync(User user, List<Guid> roleIds, CancellationToken cancellationToken)
    {
        EnsureRolesCanBeManaged(user);

        // 已持有全部角色时静默成功、不留记录（同启用与解锁）
        if (roleIds.All(user.IsInRole))
        {
            return;
        }

        user.AssignRoles(roleIds);
        await userRepository.UpdateAsync(user, cancellationToken);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.UserRolesReplaced,
            OperationTarget.For(user.Id, user.DisplayName ?? user.Username),
            PermissionConstant.Users.ManageRoles,
            cancellationToken);
    }

    // 角色替换与追加共用的前置拒绝
    private void EnsureRolesCanBeManaged(User user)
    {
        if (!user.CanBeManagedBy(currentUser.Id))
        {
            throw new BusinessException(UserErrorCodes.SuperAdminUpdateForbidden, "The built-in super administrator cannot be updated by other administrators.");
        }
    }

    /// <summary>逐条执行批量操作：每条在自己的工作单元里提交，业务拒绝只回滚这一条。</summary>
    /// <remarks>
    /// <para>被拒的条目由这里补一条失败记录：单个入口靠端点注解兜底补记，批量请求里一次有多个目标，兜底推不出是哪一个。</para>
    /// <para>只接住业务拒绝；技术异常照常抛出，此前已提交的条目保持提交。</para>
    /// </remarks>
    private async Task<BatchOperationOutputDto> ExecuteBatchAsync(
        IEnumerable<Guid> ids,
        string action,
        string authorizationBasis,
        Func<Guid, CancellationToken, Task<User>> load,
        Func<User, CancellationToken, Task> execute,
        CancellationToken cancellationToken)
    {
        var items = new List<BatchOperationItemOutputDto>();
        foreach (var id in ids.Distinct())
        {
            var target = OperationTarget.For(id);
            try
            {
                using var unitOfWork = unitOfWorkManager.Begin(requiresNew: true);
                var user = await load(id, cancellationToken);
                target = OperationTarget.For(user.Id, user.DisplayName ?? user.Username);
                await execute(user, cancellationToken);
                await unitOfWork.CompleteAsync(cancellationToken);
                items.Add(new BatchOperationItemOutputDto { Id = id, Succeeded = true });
            }
            catch (BusinessException exception)
            {
                await operationRecorder.RecordFailedAsync(
                    action,
                    target,
                    authorizationBasis,
                    OperationFailure.FromCode(exception.Code, exception.LocalizationData));
                items.Add(new BatchOperationItemOutputDto
                {
                    Id = id,
                    Succeeded = false,
                    ErrorCode = exception.Code,
                    Message = Localize(exception)
                });
            }
        }

        return new BatchOperationOutputDto { Items = items };
    }

    /// <summary>与错误响应的 <c>detail</c> 同一口径：按错误码取词条填占位符，取不到时用异常自带的安全文案。</summary>
    private string Localize(BusinessException exception)
    {
        var localized = localizer[exception.Code];
        if (!localized.ResourceNotFound)
        {
            return LocalizationPlaceholders.Fill(localized.Value, exception.LocalizationData);
        }

        return exception.Message;
    }

    /// <summary>解析角色前先确认调用方持有角色分配权限。</summary>
    private async Task<List<Role>> GetRolesWithManageRolesCheckAsync(
        List<Guid> roleIds,
        CancellationToken cancellationToken)
    {
        if (!await permissionChecker.IsGrantedAsync(PermissionConstant.Users.ManageRoles, cancellationToken))
        {
            throw new BusinessException(UserErrorCodes.ManageRolesRequired, "Assigning roles requires the user role management permission.");
        }

        return await GetRolesByIdsAsync(roleIds, cancellationToken);
    }

    /// <summary>按 Id 解析角色。角色名只用于展示与筛选，写入路径一律按 Id，避免大小写与重名歧义。</summary>
    private async Task<List<Role>> GetRolesByIdsAsync(List<Guid> roleIds, CancellationToken cancellationToken)
    {
        var normalized = roleIds.Where(id => id != Guid.Empty).Distinct().ToList();
        if (normalized.Count == 0)
        {
            return [];
        }

        var roles = (await roleRepository.GetListAsync(r => normalized.Contains(r.Id), cancellationToken)).ToList();
        var missing = normalized.Except(roles.Select(r => r.Id)).ToList();
        if (missing.Count != 0)
        {
            throw new BusinessException(UserErrorCodes.RolesNotFound, $"Roles not found: {string.Join(", ", missing)}")
                .WithData("Roles", string.Join(", ", missing));
        }

        return roles;
    }

    private async Task<List<UserManagementOutputDto>> MapToOutputsAsync(List<User> users, CancellationToken cancellationToken)
    {
        if (users.Count == 0)
        {
            return [];
        }

        var roles = await GetRolesOfAsync(users, cancellationToken);
        return objectMapper.Map<List<User>, List<UserManagementOutputDto>>(users, CreateMappingContext(roles));
    }

    /// <remarks>用户须已带角色读取。</remarks>
    private async Task<UserManagementOutputDto> MapToOutputAsync(User user, CancellationToken cancellationToken)
    {
        var roles = await GetRolesOfAsync([user], cancellationToken);
        return objectMapper.Map<User, UserManagementOutputDto>(user, CreateMappingContext(roles));
    }

    private async Task<List<Role>> GetRolesOfAsync(List<User> users, CancellationToken cancellationToken)
    {
        var roleIds = users.SelectMany(u => u.GetRoleIds()).Distinct().ToList();
        return roleIds.Count == 0 ? [] : (await roleRepository.GetListAsync(r => roleIds.Contains(r.Id), cancellationToken)).ToList();
    }

    /// <remarks>
    /// 供刚写入的路径使用：角色实体由调用方给出，不回查数据库。
    /// 写方法本来就知道自己分配了哪些角色，回查既多一次往返，又要求成员关系已经落库。
    /// </remarks>
    private UserManagementOutputDto MapToOutput(User user, List<Role> roles)
    {
        return objectMapper.Map<User, UserManagementOutputDto>(user, CreateMappingContext(roles));
    }

    /// <remarks>排序是展示口径，映射交给已注册的 <c>Role → RoleBriefOutputDto</c>，不在此手工构造 DTO。</remarks>
    private List<RoleBriefOutputDto> ToRoleBriefs(List<Role> roles)
    {
        var ordered = roles
            .OrderBy(r => r.Sort)
            .ThenBy(r => r.Name, StringComparer.Ordinal)
            .ToList();
        return objectMapper.Map<List<Role>, List<RoleBriefOutputDto>>(ordered);
    }

    private Dictionary<string, object> CreateMappingContext(List<Role> roles)
    {
        return new Dictionary<string, object>
        {
            [UserMappings.RolesKey] = roles,
            [UserMappings.NowKey] = clock.Now,
        };
    }

}
