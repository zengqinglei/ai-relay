using AiRelay.DbMigrator.Runners;
using AiRelay.Application;
using AiRelay.Domain.Auth.DomainServices;
using AiRelay.Infrastructure;
using AiRelay.Infrastructure.Persistence;
using Leistd.Authorization.EntityFrameworkCore;
using Leistd.OperationRecords.EntityFrameworkCore;
using Leistd.Security;
using Leistd.Tracing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;

namespace AiRelay.DbMigrator;

/// <summary>迁移作业的服务组合。宿主与注册面测试共用这一份，测试校验的就是作业实际解析的组合。</summary>
public static class DependencyInjection
{
    public static IServiceCollection AddMigratorServices(
        this IServiceCollection services,
        IConfiguration configuration,
        IHostEnvironment environment)
    {
        // 持久化：迁移目标枚举（ITenantMigrationTargetProvider）随租户连接解析一起注册。
        // 运行期组件依赖只在 API 里注册的当前用户与权限主体，这里用不上
        services.AddAmbientContext();
        services.AddCorrelationIdCore();
        services.AddPersistenceServices(configuration);
        // 迁移后的 Admin 补齐：授权与操作记录的存储（权限与动作定义依赖它们）、应用层的权限定义
        services.AddPermissionAuthorizationEfCore<AiRelayDbContext>();
        services.AddOperationRecordsEfCore<AiRelayDbContext>();
        services.AddApplicationDefinitions();
        services.AddScoped<DatabaseMigrationRunner>();
        services.AddScoped<AdminGrantTopUpRunner>();
        return services;
    }

    /// <summary>两步验证部署级重置命令的组合：在持久化之上只加重置要用的运行期能力。</summary>
    /// <remarks>
    /// 与在线写入共用的凭据锁、授权与操作记录的存储（动作与权限定义依赖它们）、结束会话的领域服务；多租户时另加解开独立库连接串的密钥环。
    /// 只注册会话领域服务而不是整组领域服务：两步验证的领域服务要密钥环解密密钥，重置用不上，组合要能通过构建期校验。
    /// 不组合 <c>AddInfrastructureServices</c> 与 <c>AddApplicationServices</c>，理由同租户管理员恢复。
    /// </remarks>
    public static IServiceCollection AddTwoFactorResetServices(
        this IServiceCollection services, IConfiguration configuration, IHostEnvironment environment)
    {
        services.AddAmbientContext();
        services.AddCorrelationIdCore();
        services.AddPersistenceServices(configuration);
        services.AddAiRelayCacheAndLock(configuration);
        services.AddPermissionAuthorizationEfCore<AiRelayDbContext>();
        services.AddOperationRecordsEfCore<AiRelayDbContext>();
        services.AddApplicationDefinitions();
        services.TryAddTransient<UserSessionDomainService>();
        services.TryAddTransient<PasskeyDomainService>();
        // 与 API 共享 Redis 时，作业里撤销的会话立即作废 API 的校验缓存；不共享时 API 最多滞后一个校验间隔
        services.AddUserSessionCacheEviction();
        services.AddScoped<TwoFactorResetRunner>();
        return services;
    }

    /// <summary>服务访问清单命令的组合：迁移作业的组合之上加 OpenIddict 存储与清单规则。</summary>
    /// <remarks>
    /// 应用前先执行 schema 迁移，所以包含迁移作业的组合；OpenIddict 只组合核心与 EF 存储（不组合签发端），
    /// 与 API 使用同一套存储与控制库连接。不需要近期验证与操作记录：部署作业本身就是授权的执行方。
    /// </remarks>
    public static IServiceCollection AddServiceAccessManifestServices(
        this IServiceCollection services, IConfiguration configuration, IHostEnvironment environment)
    {
        services.AddMigratorServices(configuration, environment);
        services.AddOpenIddict()
            .AddCore(options => options.UseEntityFrameworkCore().UseDbContext<OpenIddictDbContext>());
        services.AddServiceAccessManifest();
        services.AddScoped<ServiceAccessManifestRunner>();
        return services;
    }
}
