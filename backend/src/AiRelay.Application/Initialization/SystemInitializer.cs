using AiRelay.Domain.Users.DomainServices;
using AiRelay.Application.Auth.OAuth;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Users.Constants;
using AiRelay.Application.Users.Options;
using AiRelay.Domain.Users.Repositories;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Leistd.Authorization.Constants;
using Leistd.Authorization.Grants;
using Leistd.Lock.Abstractions;
using Leistd.MultiTenancy.Context;
using Leistd.MultiTenancy.Tenancy;

namespace AiRelay.Application.Initialization;

/// <summary>系统初始化器实现。</summary>
public class SystemInitializer(
    IUserRepository userRepository,
    RoleDomainService roleDomainService,
    UserDomainService userDomainService,
    IPermissionGrantSeeder permissionGrantSeeder,
    ICurrentTenant currentTenant,
    BuiltInScopeAligner scopeAligner,
    IOptions<DefaultAdminOptions> adminOptions,
    IDistributedLock distributedLock,
    ILogger<SystemInitializer> logger) : ISystemInitializer
{
    /// <summary>初始化互斥锁的键。</summary>
    /// <remarks>
    /// 公开是为了让集成测试能对同一把锁断言互斥，而不是各写一份字面量。
    /// </remarks>
    public const string InitializationLockKey = "system-initialization";

    /// <remarks>
    /// 初始化在 <see cref="IDistributedLock"/> 内串行执行，避免多实例并发创建角色、用户、
    /// OIDC 客户端或权限授予。多副本部署必须使用跨实例锁实现；单副本可使用内存实现。
    /// <see cref="ILockHandle.LockLost"/> 会取消后续写入，防止失去租约的实例继续与新持有者并发初始化。
    /// </remarks>
    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        await using var lockHandle = await distributedLock.LockAsync(InitializationLockKey, cancellationToken);
        using var lockScope = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken,
            lockHandle.LockLost);

        _ = await InitializeCoreAsync(lockScope.Token);
    }

    private async Task<Role> InitializeCoreAsync(CancellationToken cancellationToken)
    {
        logger.LogInformation("Initializing system data...");

        var (adminRole, _) = await InitializeRolesAsync(cancellationToken);
        await SeedAdminRolePermissionsAsync(adminRole, cancellationToken);

        var adminUser = await InitializeDefaultAdminAsync(cancellationToken);
        await AssignAdminRoleAsync(adminUser, adminRole, cancellationToken);

        // 服务 API 以库为准（开放应用页或服务访问清单维护）：启动时只对齐固定定义、补齐旧版本镜像出的行
        await scopeAligner.AlignAsync(cancellationToken);

        logger.LogInformation("System data initialization completed");
        return adminRole;
    }

    private Task<(Role Admin, Role Member)> InitializeRolesAsync(CancellationToken cancellationToken) =>
        roleDomainService.EnsureBuiltInRolesAsync("System administrator with all permissions", cancellationToken);


    private async Task<User> InitializeDefaultAdminAsync(CancellationToken cancellationToken)
    {
        var options = adminOptions.Value;
        var adminUser = await userRepository.GetFirstAsync(u => u.IsSuperAdmin, q => q.OrderBy(u => u.Id), cancellationToken);
        if (adminUser == null)
        {
            adminUser = await userRepository.GetFirstAsync(u => u.Username == options.Username, q => q.OrderBy(u => u.Id), cancellationToken);
            if (adminUser == null)
            {
                // 只有这一步需要口令：缺失时报出键名与提供方式；不合格由领域服务按口令策略报出键名
                if (string.IsNullOrWhiteSpace(options.Password))
                {
                    throw new InvalidOperationException(
                        $"{DefaultAdminOptions.SectionName}:Password is required to create the initial super admin " +
                        $"'{options.Username}'. Provide it through the environment variable " +
                        $"{DefaultAdminOptions.SectionName}__Password or user-secrets.");
                }

                // 实体创建的核心逻辑（口令策略、哈希、超管标记、落库）在领域服务里，
                // 应用层只负责判断"是否需要创建"
                adminUser = await userDomainService.CreateSuperAdminAsync(
                    options.Username,
                    options.Email,
                    options.Password!,
                    options.DisplayName ?? "System Administrator",
                    passwordSubject: $"{DefaultAdminOptions.SectionName}:Password",
                    cancellationToken);
                logger.LogInformation("Default admin user created: {Username}", options.Username);
            }
            else
            {
                userDomainService.PromoteToSuperAdmin(adminUser);
                await userRepository.UpdateAsync(adminUser, cancellationToken);
                logger.LogInformation("Default admin user marked as super admin: {Username}", adminUser.Username);
            }
        }
        else
        {
            logger.LogInformation("Super admin user already exists: {Username}", adminUser.Username);
        }

        return adminUser;
    }

    private async Task AssignAdminRoleAsync(User adminUser, Role adminRole, CancellationToken cancellationToken)
    {
        // 刚建的超管在工作单元内还没落库、按 Id 读不到，它也还没有任何角色，直接用它
        var user = await userRepository.GetWithRolesAsync(adminUser.Id, cancellationToken) ?? adminUser;
        if (!user.IsInRole(adminRole.Id))
        {
            user.AssignRoles([adminRole.Id]);
            await userRepository.UpdateAsync(user, cancellationToken);
            logger.LogInformation("Assigned role {RoleName} to the admin user", AdminConstant.RoleName);
        }
    }


    /// <summary>在 Admin 角色尚未有过任何授予写入时，把宿主侧可用的全部权限授予它。</summary>
    /// <remarks>
    /// 授权版本为 0 表示从未写入授予，可覆盖角色已创建但播种中断的状态。
    /// 之后的版本新增的权限由 DbMigrator 每次施加迁移后补齐（Admin 只增不减，细分权限用自定义角色）；
    /// 启动过程只做首次播种。
    /// </remarks>
    private async Task SeedAdminRolePermissionsAsync(Role adminRole, CancellationToken cancellationToken)
    {
        var granted = await permissionGrantSeeder.SeedAllAsync(
            PermissionGrantProviderNames.Role,
            adminRole.Id.ToString(),
            currentTenant.IsAvailable ? MultiTenancySides.Tenant : MultiTenancySides.Host,
            cancellationToken);

        if (granted is { } count)
        {
            logger.LogInformation(
                "Seeded permission grants for role {RoleName}: {Count} item(s); DbMigrator tops up permissions added later",
                adminRole.Name,
                count);
        }
    }
}
