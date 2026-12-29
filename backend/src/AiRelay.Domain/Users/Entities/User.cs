using System.Linq.Expressions;
using AiRelay.Domain.Auth.Errors;
using Leistd.ExceptionHandling;
using AiRelay.Domain.Users.Errors;
using Leistd.Ddd.Domain.Entities;
using Leistd.Ddd.Domain.Entities.Auditing;
using AiRelay.Domain.Users.ValueObjects;
using AiRelay.Domain.Users.DomainServices;
using AiRelay.Domain.Users.Policies;
using Leistd.MultiTenancy.Tenancy;

namespace AiRelay.Domain.Users.Entities;

public class User : FullAuditedEntity<Guid>, IAggregateRoot<Guid>, IMultiTenant
{
    /// <summary>所属租户（null 为宿主用户），由多租户落值拦截器在创建时填充。</summary>
    public Guid? TenantId { get; private set; }


    /// <summary>用户名（租户内唯一）。</summary>
    public string Username { get; private set; }

    /// <summary>邮箱（租户内唯一）。</summary>
    public string Email { get; private set; }

    /// <summary>邮箱是否已验证。</summary>
    public bool EmailConfirmed { get; private set; }

    /// <summary>密码哈希（可为空，OAuth 用户无密码）。</summary>
    public string? PasswordHash { get; private set; }

    /// <summary>手机号。</summary>
    public string? PhoneNumber { get; private set; }

    /// <summary>头像。</summary>
    public string? Avatar { get; private set; }

    /// <summary>显示名称。</summary>
    public string? DisplayName { get; private set; }

    /// <summary>是否启用。</summary>
    public bool IsActive { get; private set; } = true;

    /// <summary>是否系统内置超级管理员。</summary>
    public bool IsSuperAdmin { get; private set; }

    /// <summary>锁定状态。</summary>
    public LockoutState Lockout { get; private set; } = LockoutState.None;

    /// <summary>最近一次成功登录；从未登录为 null。</summary>
    public LoginTrace? LastLogin { get; private set; }

    /// <summary>身份验证器凭据；未启用为 null。</summary>
    public TwoFactorCredential? TwoFactor { get; private set; }

    /// <summary>是否已启用身份验证器。</summary>
    /// <remarks>
    /// 确认身份时出示的验证码只认它。是否满足组织"必须启用两步验证"看 <see cref="HasIndependentFactor"/>，
    /// 登录是否要第二步还看邮箱方式，见 <see cref="HasSecondFactor"/>。
    /// </remarks>
    public bool TwoFactorEnabled => TwoFactor is not null;

    /// <summary>已登记的通行密钥个数。</summary>
    /// <remarks>
    /// 通行密钥是独立的聚合（<c>UserPasskey</c>），这里只记个数：会话校验、找回资格这些逐请求的判定不必联表。
    /// 只经 <c>PasskeyDomainService</c> 登记、删除时与凭据行同一工作单元增减。
    /// </remarks>
    public int PasskeyCount { get; private set; }

    /// <summary>账号的恢复码；还没有独立因子时为 null。</summary>
    public RecoveryCodeSet? RecoveryCodes { get; private set; }

    /// <summary>有独立因子（身份验证器或至少一把通行密钥）：满足组织"必须启用两步验证"，并持有恢复码。</summary>
    /// <remarks>独立因子的口径见 <see cref="TwoFactorMethods.IsIndependent"/>；邮箱验证码不算。</remarks>
    public bool HasIndependentFactor => TwoFactorEnabled || PasskeyCount > 0;

    /// <summary>本人开启了邮箱验证码作为登录第二步。</summary>
    /// <remarks>开启不等于可用：还要邮箱已验证、所在组织允许，由应用层按当时的设置判定。</remarks>
    public bool EmailTwoFactorEnabled { get; private set; }

    /// <summary>本人指定的首选第二步方式；为 null 时按系统顺序（身份验证器优先）。</summary>
    public TwoFactorMethod? PreferredTwoFactorMethod { get; private set; }

    /// <summary>设置了任意一种第二步方式（身份验证器、通行密钥或邮箱验证码）。</summary>
    public bool HasSecondFactor => HasIndependentFactor || EmailTwoFactorEnabled;

    /// <summary>当前这一代口令是经邮件找回设置的，此后还没有用独立因子完成过第二步。</summary>
    /// <remarks>
    /// 为真时登录第二步只认独立因子（<see cref="TwoFactorMethods.IsIndependent"/>）：设口令用的是邮箱，
    /// 再认邮箱码就等于只凭邮箱登录。本人或管理员换口令、用独立因子完成一次第二步、或本人在会话里开启一种第二步方式后清除。
    /// 找回时还没有第二步的账号，找回之后单步登录，再开启邮箱验证码时随之清除，不会被此后的登录挡在门外。
    /// </remarks>
    public bool PasswordSetByEmailRecovery { get; private set; }

    /// <summary>设有本地口令（外部登录建的账号可以没有）。</summary>
    public bool HasLocalPassword => PasswordHash is not null;

    /// <summary>账号安全版本：凭据（口令、两步验证、外部登录绑定）每变一次就换一个新值。</summary>
    /// <remarks>
    /// 登录第二步的挑战记下签发时的值，完成前比对：第一步通过之后改了口令、重置或解绑了凭据，
    /// 旧挑战随之作废。挑战不是会话，撤销会话挡不住它。
    /// </remarks>
    public string SecurityStamp { get; private set; }

    private readonly List<UserRole> _roles = [];

    /// <summary>角色成员关系（子实体）。</summary>
    /// <remarks>
    /// 只在经 <c>IUserRepository</c> 带角色读取时加载，<c>GetByIdAsync</c> 读出的用户这里为空：修改角色前必须带角色读取。
    /// 本工作单元内撤销的行仍在集合里（<c>IsDeleted</c> 为真），判断成员关系用 <see cref="IsInRole"/> 或 <see cref="GetRoleIds"/>。
    /// </remarks>
    public IReadOnlyCollection<UserRole> Roles => _roles;

    private User()
    {
        Username = null!;
        Email = null!;
        SecurityStamp = null!;
    }

    public User(
        string username,
        string email,
        string? passwordHash = null,
        string? displayName = null)
    {
        Id = Guid.CreateVersion7();
        ArgumentException.ThrowIfNullOrWhiteSpace(username);
        ArgumentNullException.ThrowIfNull(email);
        Username = username;
        Email = EmailPolicy.Normalize(email);
        PasswordHash = passwordHash;
        SecurityStamp = NewSecurityStamp();
        DisplayName = displayName ?? username;
    }

    /// <summary>管理员修改资料；启用状态只经 <see cref="Enable"/>/<see cref="Disable"/>，那里才有超管保护。</summary>
    /// <remarks>
    /// 邮箱唯一由 <c>UserDomainService.UpdateManagementAsync</c> 判定，因此不对领域层之外开放。
    /// 换了地址时邮箱验证码随之关闭（见 <see cref="ReleaseEmailFactorIfChanged"/>），即使同时标为已验证。
    /// </remarks>
    internal void UpdateManagement(string email, string? displayName, string? avatar, bool emailConfirmed)
    {
        AvatarPolicy.EnsureValid(avatar);
        ReleaseEmailFactorIfChanged(email);
        Email = EmailPolicy.Normalize(email);
        DisplayName = displayName;
        Avatar = string.IsNullOrEmpty(avatar) ? null : avatar;
        EmailConfirmed = emailConfirmed;
    }


    /// <summary>本人修改资料。头像另有入口（<see cref="SetAvatar"/>），不随资料表单一起提交。</summary>
    /// <remarks>
    /// 换了邮箱即回到"未验证"：验证过的是旧地址，新地址是否属于本人还不知道。
    /// 本地身份形态下，开着的邮箱验证码随之关闭：它证明的是旧地址。
    /// </remarks>
    public void UpdateProfile(string username, string email, string? displayName, string? phoneNumber)
    {
        if (!string.Equals(Email, EmailPolicy.Normalize(email), StringComparison.Ordinal))
        {
            EmailConfirmed = false;
        }

        ReleaseEmailFactorIfChanged(email);
        Username = username;
        Email = EmailPolicy.Normalize(email);
        DisplayName = displayName;
        PhoneNumber = phoneNumber;
    }

    /// <summary>设置或清除头像。</summary>
    /// <exception cref="BusinessException">取值不合规（见 <see cref="AvatarPolicy.EnsureValid"/>）。</exception>
    public void SetAvatar(string? avatar)
    {
        AvatarPolicy.EnsureValid(avatar);
        Avatar = string.IsNullOrEmpty(avatar) ? null : avatar;
    }

    /// <summary>标记为宿主超级管理员。</summary>
    /// <remarks>只由 <see cref="UserDomainService"/> 调用：它在标记之前挡住租户上下文，超管必须只在宿主。</remarks>
    internal void MarkAsSuperAdmin()
    {
        IsSuperAdmin = true;
    }

    public bool CanBeManagedBy(Guid? actorUserId)
    {
        return !IsSuperAdmin || Id == actorUserId;
    }

    public bool CanBeDisabled()
    {
        return !IsSuperAdmin;
    }

    /// <summary>能否由 <paramref name="actorUserId"/> 停用：在 <see cref="CanBeDisabled"/> 之上，任何人都不能停用自己。</summary>
    /// <remarks>
    /// 停用会立刻作废本人全部会话，操作者当场被关在门外，而能把他请回来的往往只剩他自己。
    /// 自己移出角色、收窄权限不在此列：那是正当的自我降级，误操作由部署级恢复命令兜底。
    /// </remarks>
    public bool CanBeDisabledBy(Guid? actorUserId)
    {
        return CanBeDisabled() && Id != actorUserId;
    }

    public bool CanBeDeleted()
    {
        return !IsSuperAdmin;
    }

    /// <summary>能否由 <paramref name="actorUserId"/> 删除：在 <see cref="CanBeDeleted"/> 之上，任何人都不能删除自己，理由同 <see cref="CanBeDisabledBy"/>。</summary>
    public bool CanBeDeletedBy(Guid? actorUserId)
    {
        return CanBeDeleted() && Id != actorUserId;
    }

    /// <summary>能否由 <paramref name="actorUserId"/> 经用户管理重置两步验证：在 <see cref="CanBeManagedBy"/> 之上，任何人都不能重置自己。</summary>
    /// <remarks>
    /// 本人的两步验证走个人安全设置：停用要口令与验证码、受组织强制策略约束，换绑要再认证与第二因素。
    /// 管理入口不查这些，放行本人就等于给会话持有者一条绕过它们的路。
    /// 丢了验证器的本人用恢复码登录后自助换绑；内置超级管理员只能由本人操作，因此也只走这条路，
    /// 恢复码也用尽时由部署方处理（见项目文档）。
    /// </remarks>
    public bool CanTwoFactorBeResetBy(Guid? actorUserId)
    {
        return CanBeManagedBy(actorUserId) && Id != actorUserId;
    }

    /// <summary>撤回软删除，让这一行按原 Id 回到正常查询里；删除时间与删除者一并清空。</summary>
    /// <remarks>
    /// 只供部署级的管理员恢复命令使用，在线管理没有"恢复已删除用户"的入口。
    /// 不碰启停、角色与凭据：删除前的状态原样回来，其余由调用方逐项决定。
    /// </remarks>
    public void Restore()
    {
        IsDeleted = false;
        DeleterId = null;
        DeletionTime = null;
    }

    /// <summary>当前持有该角色（未撤销）。</summary>
    public bool IsInRole(Guid roleId) => _roles.Any(role => role.RoleId == roleId && !role.IsDeleted);

    /// <summary>当前持有的角色 Id（不含已撤销的）。</summary>
    public IReadOnlyList<Guid> GetRoleIds() => [.. _roles.Where(role => !role.IsDeleted).Select(role => role.RoleId)];

    /// <summary>分配角色；已持有的跳过。</summary>
    /// <remarks>角色是否存在由调用方经角色仓储确认：这里只按 Id 引用，不读角色聚合。</remarks>
    public void AssignRoles(IEnumerable<Guid> roleIds)
    {
        ArgumentNullException.ThrowIfNull(roleIds);
        foreach (var roleId in roleIds.Distinct())
        {
            if (!IsInRole(roleId))
            {
                _roles.Add(new UserRole(Id, roleId));
            }
        }
    }

    /// <summary>用给定角色整体替换现有角色：不在其中的撤销，缺的补上，保留的不动；为空即清空。</summary>
    /// <remarks>撤销与补上随同一次保存落库，不会出现中途失败后零角色的状态。</remarks>
    public void ReplaceRoles(IEnumerable<Guid> roleIds)
    {
        ArgumentNullException.ThrowIfNull(roleIds);
        var target = roleIds.ToHashSet();
        foreach (var membership in _roles.Where(role => !role.IsDeleted && !target.Contains(role.RoleId)))
        {
            membership.Revoke();
        }

        AssignRoles(target);
    }

    /// <summary>撤销该角色的成员关系；未持有时什么也不做。</summary>
    public void RemoveRole(Guid roleId)
    {
        foreach (var membership in _roles.Where(role => role.RoleId == roleId && !role.IsDeleted))
        {
            membership.Revoke();
        }
    }

    /// <summary>撤销全部角色成员关系。</summary>
    public void RemoveAllRoles() => ReplaceRoles([]);

    public void Enable()
    {
        IsActive = true;
    }

    public void Disable()
    {
        IsActive = false;
    }

    public void UpdatePasswordHash(string passwordHash)
    {
        PasswordHash = passwordHash;
        PasswordSetByEmailRecovery = false;
        RotateSecurityStamp();
    }

    /// <summary>设置经邮件找回的口令：此后登录第二步只认独立因子，直到用它完成一次（见 <see cref="PasswordSetByEmailRecovery"/>）。</summary>
    public void RecoverPasswordHash(string passwordHash)
    {
        UpdatePasswordHash(passwordHash);
        PasswordSetByEmailRecovery = true;
    }

    /// <summary>本人用独立因子完成了第二步：口令不再视为只凭邮箱得来。</summary>
    public void ConfirmPasswordByIndependentFactor()
    {
        PasswordSetByEmailRecovery = false;
    }

    /// <summary>升级已验证口令的哈希参数，保留安全版本。</summary>
    public void RehashPassword(string passwordHash)
    {
        ArgumentException.ThrowIfNullOrEmpty(passwordHash);
        PasswordHash = passwordHash;
    }

    /// <summary>换一个新的安全版本，使此前签发、尚未完成的登录挑战作废。</summary>
    /// <remarks>改口令、启用或停用两步验证时自动调用；其余凭据变化（解绑外部登录）由调用方显式调用。</remarks>
    public void RotateSecurityStamp()
    {
        SecurityStamp = NewSecurityStamp();
    }

    // 换了地址：邮箱验证码证明的是旧地址，关掉它、清掉指向它的首选并换安全版本（在途的第二步与发出的码随之作废）。
    // 不跟着新地址自动恢复：验证新地址不等于本人重新开启了这种第二步，由本人在新地址上重新开启。
    // 与领域判定"换了邮箱"同一口径：只改大小写不算换地址
    private void ReleaseEmailFactorIfChanged(string email)
    {
        if (!EmailTwoFactorEnabled || string.Equals(Email, EmailPolicy.Normalize(email), StringComparison.Ordinal))
            return;

        EmailTwoFactorEnabled = false;
        if (PreferredTwoFactorMethod == TwoFactorMethod.Email)
        {
            PreferredTwoFactorMethod = null;
        }

        RotateSecurityStamp();
    }

    /// <summary>安全版本仍是 <paramref name="stamp"/>：签发后凭据没有变过。</summary>
    public bool HasSecurityStamp(string stamp) => string.Equals(SecurityStamp, stamp, StringComparison.Ordinal);

    private static string NewSecurityStamp() => Guid.NewGuid().ToString("N");

    public void ConfirmEmail()
    {
        EmailConfirmed = true;
    }

    /// <summary>邮箱尚未验证；已验证时以 <see cref="AuthErrorCodes.EmailAlreadyVerified"/> 拒绝再发验证码。</summary>
    public void EnsureEmailUnconfirmed()
    {
        if (EmailConfirmed)
        {
            throw new BusinessException(AuthErrorCodes.EmailAlreadyVerified, "This email address has already been verified.");
        }
    }

    /// <summary>锁定；不传截止时间即管理员锁定。</summary>
    public void Lock(DateTime? lockoutEnd = null)
    {
        Lockout = Lockout.LockUntil(lockoutEnd);
    }

    /// <summary>解除锁定并清零失败次数。</summary>
    public void Unlock()
    {
        Lockout = LockoutState.None;
    }

    /// <summary>能凭邮箱验证码找回口令：邮箱已验证、账号启用、没有被管理员锁定，且第二步不只有邮箱验证码。</summary>
    /// <remarks>
    /// <para>未验证的邮箱没有证明属于本人（可能是填错的地址），把找回码发过去等于把账号交给那个地址的主人。
    /// 临时锁定不挡找回，找回成功时一并解除；管理员锁定与停用是管理决定，不能靠找回绕过。</para>
    /// <para>第二步只开了邮箱验证码的账号不能找回：找回后第二步只认独立因子，这类账号没有，只能由管理员重置。</para>
    /// </remarks>
    public bool CanRecoverPasswordByEmail => MayReceiveRecoveryMail && !SignsInWithEmailCodeOnly;

    /// <summary>本可以收找回邮件，只因第二步只有邮箱验证码而不能自助找回：给它发一封告知信，请它联系管理员。</summary>
    public bool NeedsAdministratorToRecoverPassword => MayReceiveRecoveryMail && SignsInWithEmailCodeOnly;

    private bool MayReceiveRecoveryMail => EmailConfirmed && IsActive && !Lockout.IsAdministrative;

    private bool SignsInWithEmailCodeOnly => EmailTwoFactorEnabled && !HasIndependentFactor;

    /// <summary>解除登录失败触发的临时锁定并清零失败次数；管理员锁定保留。</summary>
    public void ReleaseTemporaryLockout()
    {
        Lockout = Lockout.ReleaseTemporary();
    }

    /// <summary>记一次密码错误；累计达到 <paramref name="policy"/> 的阈值时锁定一段时间，返回 true。</summary>
    /// <remarks>规则见 <see cref="LockoutState.RecordFailure"/>。</remarks>
    public bool RecordAccessFailed(DateTime now, LoginLockoutPolicy policy)
    {
        Lockout = Lockout.RecordFailure(now, policy, out var lockedOut);
        return lockedOut;
    }

    /// <summary>处于因登录失败而起的临时锁定中（有截止时间且未到）。</summary>
    /// <remarks>
    /// 与管理员锁定（无截止时间）分开判：临时锁定可以由别人反复输错触发，
    /// 它只挡新的登录，不能拿来把已经登录的本人踢下线。
    /// </remarks>
    public bool IsTemporarilyLockedOut(DateTime now) => Lockout.IsTemporaryAt(now);

    /// <summary>在 <paramref name="now"/> 时刻处于锁定中的用户（与 <see cref="LockoutState.IsActiveAt"/> 同一判据），可翻译成 SQL。</summary>
    public static Expression<Func<User, bool>> LockedOutAt(DateTime now) =>
        user => user.Lockout.IsLocked && (user.Lockout.End == null || user.Lockout.End > now);

    /// <summary>已建立的会话与已签发的令牌还能否继续使用：账号被禁用、或被锁定且没有截止时间时不能。</summary>
    /// <remarks>
    /// 登录失败触发的临时锁定只挡新的登录：它可以由别人反复输错触发，若也作用于已在线的会话，
    /// 知道用户名就能把本人踢下线。
    /// </remarks>
    public bool AllowsExistingSessions(DateTime now) => GetAccessStatus(now) switch
    {
        UserAccessStatus.Allowed => true,
        UserAccessStatus.LockedOut => IsTemporarilyLockedOut(now),
        _ => false,
    };

    public void RecordLoginSuccess(DateTime now, string? ip = null)
    {
        LastLogin = new LoginTrace(now, ip);
        Lockout = Lockout.ResetFailures();
    }

    /// <summary>剩余可用的恢复码个数；还没有独立因子时为 0。</summary>
    public int RecoveryCodesLeft => RecoveryCodes?.Count ?? 0;

    /// <summary>这次开启的是第一个独立因子，要随之发放恢复码。</summary>
    public bool NeedsRecoveryCodes => !HasIndependentFactor;

    /// <summary>启用身份验证器。</summary>
    /// <param name="protectedSecret">已加密的密钥。</param>
    /// <param name="recoveryCodeHashes">
    /// 恢复码摘要：它是第一个独立因子（<see cref="NeedsRecoveryCodes"/>）时必须给，否则必须为 null，已有的恢复码不变。
    /// </param>
    /// <param name="usedStep">启用时校验通过的那一步，随即记为已用：同一个码不能紧接着再拿去登录。</param>
    /// <exception cref="BusinessException">两步验证已启用（<see cref="AuthErrorCodes.TwoFactorAlreadyEnabled"/>）：重新启用会静默换掉正在使用的密钥。</exception>
    public void EnableTwoFactor(string protectedSecret, IEnumerable<string>? recoveryCodeHashes, long usedStep)
    {
        EnsureTwoFactorDisabled();
        IssueRecoveryCodesForFirstFactor(recoveryCodeHashes);
        TwoFactor = TwoFactorCredential.Create(protectedSecret, usedStep);
        ConfirmPasswordByIndependentFactor();
        RotateSecurityStamp();
    }

    /// <summary>登记了一把通行密钥（凭据行由 <c>PasskeyDomainService</c> 在同一工作单元写入）。</summary>
    /// <param name="recoveryCodeHashes">恢复码摘要：同 <see cref="EnableTwoFactor"/>。</param>
    internal void RecordPasskeyRegistered(IEnumerable<string>? recoveryCodeHashes)
    {
        IssueRecoveryCodesForFirstFactor(recoveryCodeHashes);
        PasskeyCount++;
        ConfirmPasswordByIndependentFactor();
        RotateSecurityStamp();
    }

    /// <summary>删除了一把通行密钥：最后一个独立因子去掉时恢复码作废；没有通行密钥了，指向它的首选回到系统顺序。</summary>
    internal void RecordPasskeyRemoved()
    {
        if (PasskeyCount <= 0)
            throw new InvalidOperationException("The user has no registered passkey to remove.");

        PasskeyCount--;
        if (PasskeyCount == 0 && PreferredTwoFactorMethod == TwoFactorMethod.Passkey)
        {
            PreferredTwoFactorMethod = null;
        }

        ReleaseRecoveryCodesWithoutIndependentFactor();
        RotateSecurityStamp();
    }

    // 第一个独立因子带来恢复码；已有独立因子时恢复码不变，给了新的就是调用方算错了
    private void IssueRecoveryCodesForFirstFactor(IEnumerable<string>? recoveryCodeHashes)
    {
        if (NeedsRecoveryCodes != recoveryCodeHashes is not null)
        {
            throw new ArgumentException(
                NeedsRecoveryCodes
                    ? "Recovery codes must be issued with the first independent factor."
                    : "Recovery codes are already issued; they stay as they are.",
                nameof(recoveryCodeHashes));
        }

        if (recoveryCodeHashes is not null)
        {
            RecoveryCodes = RecoveryCodeSet.Create(recoveryCodeHashes);
        }
    }

    private void ReleaseRecoveryCodesWithoutIndependentFactor()
    {
        if (!HasIndependentFactor)
        {
            RecoveryCodes = null;
        }
    }

    /// <summary>换绑身份验证器：换成新的密钥与一组新的恢复码，旧验证器与旧恢复码随即作废。</summary>
    /// <remarks>换绑多半是旧手机不在了，旧恢复码可能随它一起泄露，所以一并换掉。</remarks>
    /// <param name="protectedSecret">已加密的新密钥。</param>
    /// <param name="recoveryCodeHashes">新恢复码摘要。</param>
    /// <param name="usedStep">确认新密钥时校验通过的那一步，随即记为已用。</param>
    /// <exception cref="BusinessException">两步验证未启用（<see cref="AuthErrorCodes.TwoFactorNotEnabled"/>）：没有可换的验证器，应走启用。</exception>
    public void ReplaceTwoFactor(string protectedSecret, IEnumerable<string> recoveryCodeHashes, long usedStep)
    {
        EnsureTwoFactorEnabled();
        TwoFactor = TwoFactorCredential.Create(protectedSecret, usedStep);
        RecoveryCodes = RecoveryCodeSet.Create(recoveryCodeHashes);
        RotateSecurityStamp();
    }

    /// <summary>停用身份验证器并清掉密钥；首选是它时回到系统顺序。没有通行密钥了，恢复码一并作废。</summary>
    public void DisableTwoFactor()
    {
        TwoFactor = null;
        if (PreferredTwoFactorMethod == TwoFactorMethod.Authenticator)
        {
            PreferredTwoFactorMethod = null;
        }

        ReleaseRecoveryCodesWithoutIndependentFactor();
        RotateSecurityStamp();
    }

    /// <summary>
    /// 清掉全部第二步方式（身份验证器、通行密钥、恢复码、邮箱验证码）与首选：管理员或部署命令重置两步验证时用。
    /// 通行密钥的凭据行由调用方（<c>PasskeyDomainService</c>）同一工作单元删除。
    /// </summary>
    internal void ResetSecondFactors()
    {
        TwoFactor = null;
        PasskeyCount = 0;
        RecoveryCodes = null;
        EmailTwoFactorEnabled = false;
        PreferredTwoFactorMethod = null;
        RotateSecurityStamp();
    }

    /// <summary>开启邮箱验证码作为登录第二步。</summary>
    /// <remarks>验证码发往当前邮箱，所以邮箱必须已验证；调用方在此之前已用发到这个地址的码确认过本人能收到。</remarks>
    /// <exception cref="BusinessException">
    /// 已开启（<see cref="AuthErrorCodes.TwoFactorAlreadyEnabled"/>），或邮箱未验证（<see cref="AuthErrorCodes.TwoFactorMethodUnavailable"/>）。
    /// </exception>
    public void EnableEmailTwoFactor()
    {
        if (EmailTwoFactorEnabled)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorAlreadyEnabled, "Email verification codes are already turned on.");
        }

        EnsureEmailUsableForTwoFactor();
        EmailTwoFactorEnabled = true;
        // 开启它的是已在会话里的本人，口令不再视为只凭邮箱得来；否则找回时还没有第二步、之后只开了邮箱的人每次登录都被拒，又不能再找回
        PasswordSetByEmailRecovery = false;
        RotateSecurityStamp();
    }

    /// <summary>邮箱已验证，可以作为第二步的收码地址；否则以 <see cref="AuthErrorCodes.TwoFactorMethodUnavailable"/> 拒绝。</summary>
    public void EnsureEmailUsableForTwoFactor()
    {
        if (!EmailConfirmed)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorMethodUnavailable, "Verify your email address before using it for two-factor authentication.");
        }
    }

    /// <summary>关闭邮箱验证码；首选是它时回到系统顺序。未开启时什么也不做。</summary>
    public void DisableEmailTwoFactor()
    {
        if (!EmailTwoFactorEnabled)
            return;

        EmailTwoFactorEnabled = false;
        if (PreferredTwoFactorMethod == TwoFactorMethod.Email)
        {
            PreferredTwoFactorMethod = null;
        }

        RotateSecurityStamp();
    }

    /// <summary>指定首选第二步方式。</summary>
    /// <remarks>只能是本人已设置的通行密钥、身份验证器或邮箱验证码；恢复码只作备选。不换安全版本：能用哪些方式没有变。</remarks>
    /// <exception cref="BusinessException">该方式未设置或不能作首选（<see cref="AuthErrorCodes.TwoFactorMethodUnavailable"/>）。</exception>
    public void SetPreferredTwoFactorMethod(TwoFactorMethod method)
    {
        var configured = method switch
        {
            TwoFactorMethod.Passkey => PasskeyCount > 0,
            TwoFactorMethod.Authenticator => TwoFactorEnabled,
            TwoFactorMethod.Email => EmailTwoFactorEnabled,
            _ => false
        };
        if (!configured)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorMethodUnavailable, "This verification method isn't set up for your account.");
        }

        PreferredTwoFactorMethod = method;
    }

    /// <summary>换一组恢复码，旧的全部作废。</summary>
    /// <exception cref="BusinessException">还没有独立因子（<see cref="AuthErrorCodes.TwoFactorNotEnabled"/>）：恢复码只随独立因子存在。</exception>
    public void ReplaceRecoveryCodes(IEnumerable<string> recoveryCodeHashes)
    {
        if (!HasIndependentFactor)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorNotEnabled, "Two-factor authentication is not turned on.");
        }

        RecoveryCodes = RecoveryCodeSet.Create(recoveryCodeHashes);
    }

    /// <summary>两步验证尚未启用；已启用时以 <see cref="AuthErrorCodes.TwoFactorAlreadyEnabled"/> 拒绝。</summary>
    public void EnsureTwoFactorDisabled()
    {
        if (TwoFactorEnabled)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorAlreadyEnabled, "Two-factor authentication is already turned on.");
        }
    }

    /// <summary>还没有本地口令（只经外部登录建立）；已有时以 <see cref="SecurityErrorCodes.PasswordAlreadySet"/> 拒绝，改口令另有入口。</summary>
    public void EnsureLocalPasswordNotSet()
    {
        if (HasLocalPassword)
        {
            throw new BusinessException(SecurityErrorCodes.PasswordAlreadySet, "This account already has a password. Use change password instead.");
        }
    }

    /// <summary>两步验证已启用；未启用时以 <see cref="AuthErrorCodes.TwoFactorNotEnabled"/> 拒绝。</summary>
    public void EnsureTwoFactorEnabled()
    {
        if (!TwoFactorEnabled)
        {
            throw new BusinessException(AuthErrorCodes.TwoFactorNotEnabled, "Two-factor authentication is not turned on.");
        }
    }

    /// <summary>记下校验通过的步序号。</summary>
    /// <exception cref="BusinessException">两步验证未启用（<see cref="AuthErrorCodes.TwoFactorNotEnabled"/>）。</exception>
    public void RecordTwoFactorStep(long step)
    {
        EnsureTwoFactorEnabled();
        TwoFactor = TwoFactor!.WithLastUsedStep(step);
    }

    /// <summary>用掉一个恢复码；没有恢复码或摘要不在剩余列表里时返回 false。</summary>
    public bool TryConsumeRecoveryCode(string hash)
    {
        if (RecoveryCodes?.Consume(hash) is not { } next)
            return false;

        RecoveryCodes = next;
        return true;
    }


    public UserAccessStatus GetAccessStatus(DateTime now)
    {
        if (!IsActive)
        {
            return UserAccessStatus.Disabled;
        }

        if (Lockout.IsActiveAt(now))
        {
            return UserAccessStatus.LockedOut;
        }

        return UserAccessStatus.Allowed;
    }
}
