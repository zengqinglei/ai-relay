using Leistd.Authorization.EntityFrameworkCore;
using Leistd.OperationRecords.EntityFrameworkCore;
using Leistd.Settings.EntityFrameworkCore;
using Leistd.BackgroundJobs.EntityFrameworkCore;
using Leistd.Ddd.Infrastructure;
using Leistd.Lock.Redis;
using Leistd.Lock.Memory;
using Microsoft.Extensions.Caching.StackExchangeRedis;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Npgsql;
using Npgsql.EntityFrameworkCore.PostgreSQL.Infrastructure;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using AiRelay.Infrastructure.Persistence;
using AiRelay.Infrastructure.Persistence.Repositories;
using AiRelay.Domain.Users.Entities;
// StackExchange.Redis 也有 Role 类型
using Role = AiRelay.Domain.Users.Entities.Role;
using Leistd.MultiTenancy;

using AiRelay.Domain.Shared.Security.PasswordHash;
using Leistd.Security.OneTimeCodes;
using AiRelay.Domain.Auth.Passkeys;
using AiRelay.Infrastructure.Auth.Passkeys;
using Microsoft.Extensions.Options;
using AiRelay.Infrastructure.Shared.Security.PasswordHash;
using Microsoft.AspNetCore.Identity;

using Leistd.Email.Smtp;
using AiRelay.Domain.Auth.Abstractions;
using AiRelay.Infrastructure.Auth.OAuth.Options;
using StackExchange.Redis;
using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ChatSessions.Entities;
using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.Security.Aes;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Infrastructure.Shared.Security.Aes;
using AiRelay.Domain.Shared.OAuth.Authorize;
using AiRelay.Domain.Shared.OAuth.Google;
using AiRelay.Infrastructure.Shared.OAuth.Authorize;
using AiRelay.Infrastructure.Shared.OAuth.Google;
using AiRelay.Domain.UsageRecords.Entities;
using AiRelay.Domain.UsageRecords.Options;
using AiRelay.Domain.UsageRecords.Repositories;
using AiRelay.Infrastructure.BackgroundJobs;
using AiRelay.Domain.ProviderGroups.DomainServices.SchedulingStrategy.AccountConcurrencyStrategy;
using AiRelay.Infrastructure.SchedulingStrategy.AccountConcurrencyStrategy;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelProvider;
using AiRelay.Domain.Shared.ExternalServices.ModelClient;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.SignatureCache;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.SignatureCache;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Cleaning;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Processor.Claude;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Interceptors;
using Leistd.Data.Connections;


namespace AiRelay.Infrastructure;

/// <summary>提供基础设施层服务注册。</summary>
public static class DependencyInjection
{
    /// <summary>注册基础设施层服务：持久化（见 <see cref="AddPersistenceServices"/>）加上运行期组件、缓存与锁、外部适配器。</summary>
    public static IServiceCollection AddInfrastructureServices(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        // 相同登记重复调用不重复生效：EF 的上下文选项、Redis 缓存与选项校验器都按调用追加，
        // 重复调用会让拦截器挂两次、校验跑两遍。用本入口自己的标记判定
        if (services.Any(descriptor => descriptor.ServiceType == typeof(InfrastructureRegistrationMarker)))
        {
            return services;
        }

        services.AddSingleton<InfrastructureRegistrationMarker>();
        services.AddPersistenceServices(configuration);


        services.AddPermissionAuthorizationEfCore<AiRelayDbContext>();
        services.AddSettingsEfCore<AiRelayDbContext>();
        services.AddOperationRecordsEfCore<AiRelayDbContext>();
        // 到期记录搬入归档表。默认关闭：审计表只增不减是安全的默认值，
        // 要启用就得有人显式打开（配置 Leistd:OperationRecords:Retention 或系统设置的「审计」面板）
        services.AddOperationRecordRetention<AiRelayDbContext>();
        // 集群周期任务的完成水位与业务表同库：多副本同一时段只跑一次
        services.AddBackgroundJobsEfCore<AiRelayDbContext>();
        services.AddAiRelayCacheAndLock(configuration);
        services.AddRelayProviders(configuration);

        services.AddOptions<PasswordHasherOptions>()
            .Configure(options => options.IterationCount = 220_000)
            .Bind(configuration.GetSection("PasswordHash"))
            .Validate(options => options.IterationCount > 0, "PasswordHash:IterationCount must be greater than 0.")
            .Validate(options => options.CompatibilityMode == PasswordHasherCompatibilityMode.IdentityV3,
                "PasswordHash:CompatibilityMode must be IdentityV3.")
            .ValidateOnStart();
        services.TryAddTransient<IPasswordHasher<object>, PasswordHasher<object>>();
        services.TryAddTransient<IPasswordHasher, IdentityPasswordHasher>();
        // 通行密钥的依赖方是部署值：不配时功能不可用、照常启动；配了就在启动期校验 RP ID 与来源对得上
        services.AddOptions<PasskeyOptions>().BindConfiguration(PasskeyOptions.SectionName).ValidateOnStart();
        services.TryAddEnumerable(ServiceDescriptor.Singleton<IValidateOptions<PasskeyOptions>, PasskeyOptionsValidator>());
        services.TryAddSingleton<IPasskeyProtocol, Fido2PasskeyProtocol>();
        services.AddVerificationCodeDigest();
        services.AddSmtpEmailSender();

        // 绑定登记了配置变更令牌：宿主级设置改了开关或凭据，监视器随配置重载拿到新值
        services.AddOptions<ExternalAuthOptions>().BindConfiguration(ExternalAuthOptions.SectionName);

        return services;
    }

    private static void AddRelayProviders(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<ModelPricingOptions>(configuration.GetSection(ModelPricingOptions.SectionName));
        services.Configure<UsageCleanupOptions>(configuration.GetSection(UsageCleanupOptions.SectionName));
        services.Configure<UsageLoggingOptions>(configuration.GetSection(UsageLoggingOptions.SectionName));
        services.Configure<EncryptionOptions>(configuration.GetSection(EncryptionOptions.SectionName));
        services.Configure<ProviderOAuthOptions>(configuration.GetSection("ProviderOAuth"));
        services.TryAddScoped<IUsageStatsRepository, UsageStatsRepository>();
        if (string.IsNullOrEmpty(configuration.GetConnectionString("Redis")))
            services.TryAddTransient<IConcurrencyStrategy, NoOpConcurrencyStrategy>();
        else
            services.TryAddTransient<IConcurrencyStrategy, RedisConcurrencyStrategy>();

        services.TryAddTransient<IModelProvider, ModelProvider>();
        services.TryAddSingleton<ISignatureCache, InMemorySignatureCache>();
        services.TryAddTransient<ManualDecompressionHandler>();
        // SSE 由调用方取消。禁用自动跳转与共享 Cookie，认证头仅发往选中的上游。
        services.AddHttpClient("ModelProxyClient", client => client.Timeout = Timeout.InfiniteTimeSpan)
            .RemoveAllLoggers()
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                AllowAutoRedirect = false,
                UseCookies = false,
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
                ConnectTimeout = TimeSpan.FromSeconds(60),
                KeepAlivePingDelay = TimeSpan.FromSeconds(30),
                KeepAlivePingTimeout = TimeSpan.FromMinutes(1),
                KeepAlivePingPolicy = HttpKeepAlivePingPolicy.Always
            })
            .AddHttpMessageHandler<ManualDecompressionHandler>();

        services.TryAddTransient<IChatModelHandlerFactory, ChatModelHandlerFactory>();
        services.TryAddTransient<IClaudeCodeClientDetector, ClaudeCodeClientDetector>();
        services.TryAddTransient<GoogleJsonSchemaCleaner>();
        services.TryAddTransient<GoogleSignatureCleaner>();
        services.TryAddTransient<ClaudeSystemPromptInjector>();
        services.TryAddTransient<AntigravityIdentityInjector>();
        services.TryAddTransient<OpenAiCodexInjector>();
        services.TryAddTransient<GeminiSystemPromptInjector>();
        services.TryAddTransient<ClaudeRequestCleaner>();
        services.TryAddTransient<ClaudeThinkingCleaner>();
        services.TryAddTransient<ClaudeCacheControlCleaner>();
        services.TryAddTransient<IAesEncryptionProvider, AesEncryptionProvider>();
        services.TryAddScoped<ApiKeyRotationService>();
        services.TryAddScoped<ApiKeyEncryptionCheck>();
        services.TryAddKeyedTransient<IOAuthProvider, GoogleOAuthProvider>(Provider.Gemini);
        services.TryAddKeyedTransient<IOAuthProvider, GoogleOAuthProvider>(Provider.Antigravity);
        services.TryAddKeyedTransient<IOAuthProvider, ClaudeOAuthProvider>(Provider.Claude);
        services.TryAddKeyedTransient<IOAuthProvider, OpenAiOAuthProvider>(Provider.OpenAI);
        services.TryAddTransient<IGoogleAuthConfigService, GoogleAuthConfigService>();
        services.TryAddTransient<IOAuthSessionManager, OAuthSessionManager>();
        services.AddHostedService<SignatureCacheCleanupBackgroundService>();
        services.AddHostedService<PricingUpdateBackgroundService>();
    }

    /// <summary>注册分布式缓存与分布式锁：配置了 Redis 时跨进程共享，否则用进程内实现。</summary>
    /// <remarks>
    /// <para><see cref="AddInfrastructureServices"/> 已包含它。只组合部分运行期能力的一次性作业（DbMigrator 的管理员恢复）单独调用：
    /// 它要与 API 里的初始化拿同一把锁，而不需要发信等外部适配器及其启动期校验。</para>
    /// <para>缓存与锁的键前缀都由 <see cref="RedisKeyspaceOptions"/> 派生（缓存 <c>{前缀}</c>、锁 <c>{前缀}lock:</c>），并共用一个 Redis 连接。</para>
    /// <para>进程内实现只在本进程内互斥。多副本 API，以及恢复作业与在线 API 或其他恢复作业同时运行（单副本 API 也是两个进程），
    /// 都要配置同一个 Redis；不配置时由运维串行执行这些作业。</para>
    /// </remarks>
    public static IServiceCollection AddAiRelayCacheAndLock(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        // 连接串使用 StackExchange.Redis 原生格式（host:port,password=...,ssl=true），原样交给官方解析器。
        var redisConnStr = configuration.GetConnectionString("Redis");

        if (!string.IsNullOrEmpty(redisConnStr))
        {
            var keyPrefix = RedisKeyspaceOptions.Resolve(configuration);
            services.AddAiRelayRedisConnection(redisConnStr);

            services.AddStackExchangeRedisCache(options => options.InstanceName = keyPrefix);
            services.AddOptions<RedisCacheOptions>().Configure<IServiceProvider>((options, provider) =>
                options.ConnectionMultiplexerFactory = () => Task.FromResult(provider.GetRequiredService<IConnectionMultiplexer>()));

            // 经编程式配置传入：它在配置节绑定之后应用，旧部署残留的 Leistd:Lock:Redis:KeyPrefix 不会让各进程的锁键分叉
            services.AddRedisDistributedLock(redisConnStr, options => options.KeyPrefix = keyPrefix + "lock:");
        }
        else
        {
            services.AddDistributedMemoryCache();
            services.AddMemoryLocalLock();
        }

        return services;
    }

    /// <summary>登记本应用唯一的 Redis 连接与键前缀选项；缓存、锁与 Data Protection 共用这一个连接。</summary>
    internal static IServiceCollection AddAiRelayRedisConnection(this IServiceCollection services, string connectionString)
    {
        services.TryAddSingleton<IConnectionMultiplexer>(_ => ConnectionMultiplexer.Connect(connectionString));
        services.AddOptions<RedisKeyspaceOptions>().BindConfiguration(RedisKeyspaceOptions.SectionName);
        return services;
    }

    /// <summary>注册持久化：数据库上下文、租户连接解析与多租户控制库。</summary>
    /// <remarks>
    /// 迁移作业（DbMigrator）只用这一部分：运行期组件（设置、权限、操作记录等）依赖只在 API 里注册的当前用户与权限主体，
    /// 迁移进程注册它们既用不上、也会让开发环境的容器构建期校验失败。
    /// </remarks>
    public static IServiceCollection AddPersistenceServices(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        // 迁移作业与 API 都经这里登记上下文；重复调用不重复追加上下文选项（理由同 AddInfrastructureServices）
        if (services.Any(descriptor => descriptor.ServiceType == typeof(PersistenceRegistrationMarker)))
        {
            return services;
        }

        services.AddSingleton<PersistenceRegistrationMarker>();

        // 缺连接串在首次创建上下文时失败并指明键名。API 在接流量之前校验迁移（会创建全部上下文），
        // 因此这个错误发生在启动期，不会变成每个请求一次的 500。
        string RequireConnection(string? connectionString) =>
            string.IsNullOrWhiteSpace(connectionString)
                ? throw new InvalidOperationException(
                    $"No database is configured. Set ConnectionStrings:{ConnectionStringNames.Default}; " +
                    "for local development start deploy/docker-compose.dev.yml (appsettings.Development.json points at it).")
                : connectionString;

        services.AddMemoryCache();
        services.AddMultiTenancyCore();



        // OIDC 与控制面同库同 schema，使用独立迁移历史；EF 存储直接注入，不经 Provider 加入工作单元事务。
        // 动态注入的 OIDC 实体不在快照中，因此只在此处抑制模型差异警告。
        services.AddDbContext<OpenIddictDbContext>(options =>
        {
            options.UseNpgsql(RequireConnection(configuration.GetControlPlaneConnectionString()), npgsql =>
                npgsql.MigrationsHistoryTable(
                    OpenIddictDbContext.MigrationsHistoryTable, DatabaseSchema.Name));

            options.ConfigureWarnings(w => w.Ignore(RelationalEventId.PendingModelChangesWarning));
            options.UseOpenIddict();
        });
        // 服务访问清单的写入在这个上下文的数据库事务里，与同一作用域的 OpenIddict 存储共用连接
        services.TryAddScoped<IOpenIddictStoreTransaction, OpenIddictStoreTransaction>();

        services.AddDbContext<AiRelayDbContext>(options =>
        {
            var creationContext = DbContextCreationContext.Current;
            void ConfigureNpgsql(NpgsqlDbContextOptionsBuilder npgsql)
            {
                npgsql.UseQuerySplittingBehavior(QuerySplittingBehavior.SplitQuery);
                npgsql.MigrationsHistoryTable(
                    DatabaseSchema.BusinessMigrationsHistoryTable, DatabaseSchema.Name);
            }

            if (creationContext?.ExistingConnection is NpgsqlConnection existingConnection)
            {
                options.UseNpgsql(existingConnection, ConfigureNpgsql);
            }
            else
            {
                options.UseNpgsql(
                    RequireConnection(creationContext?.ConnectionString
                        ?? configuration.GetConnectionString(ConnectionStringNames.Default)),
                    ConfigureNpgsql);
            }

            // SplitQuery 已处理多集合查询；模型与迁移不一致仍必须失败。
            options.ConfigureWarnings(w => w
                .Ignore(RelationalEventId.MultipleCollectionIncludeWarning));
        });


        services.AddDddInfrastructure();

        // 每个注册过的 DbContext 都必须显式接入：漏掉的上下文会逃出租户过滤器闸门，
        // 构建容器时会直接失败。不传选项即"只登记、不注册仓储"。
        // 业务上下文继承 BaseDbContext，登记时同时挂上审计、领域事件与并发标记三个保存拦截器。
        // 自定义仓储一并注册为其聚合的自定义接口与默认仓储接口。
        // 默认仓储按 DbSet 声明登记，聚合子实体（UserRole）不声明 DbSet，因而没有独立仓储
        services.AddDddDbContext<AiRelayDbContext>(options => options
            .AddDefaultRepositories()
            .AddRepository<ApiKey, ApiKeyRepository>()
            .AddRepository<ProviderGroup, ProviderGroupRepository>()
            .AddRepository<ProviderGroupAccountRelation, ProviderGroupAccountRelationRepository>()
            .AddRepository<ChatSession, EfCoreChatSessionRepository>()
            .AddRepository<UsageRecord, EfCoreUsageRecordRepository>()
            .AddRepository<UsageRecordAttempt, EfCoreUsageAttemptRepository>()
            .AddRepository<User, EfCoreUserRepository>()
            .AddRepository<Role, EfCoreRoleRepository>());
        // OpenIddict 自有实体不是 Leistd 实体，只登记。
        services.AddDddDbContext<OpenIddictDbContext>();

        return services;
    }

    // 独立标记区分"本入口已注册过"与宿主自行添加的同类服务
    private sealed class InfrastructureRegistrationMarker;

    private sealed class PersistenceRegistrationMarker;
}
