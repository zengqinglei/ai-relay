using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.ApiKeys.Repositories;
using AiRelay.Domain.ProviderGroups.Repositories;
using Leistd.Ddd.Infrastructure;
using Leistd.Ddd.Infrastructure.Auditing;
using Leistd.Ddd.Infrastructure.EventBus;
using Leistd.EventBus.Local;
using Leistd.Lock.Redis;
using Leistd.Lock.Memory;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using AiRelay.Infrastructure.Persistence;

using AiRelay.Domain.Shared.Security.Aes;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Domain.Shared.Security.PasswordHash;
using AiRelay.Infrastructure.Shared.Security.Aes;
using AiRelay.Infrastructure.Shared.Security.PasswordHash;

using AiRelay.Infrastructure.Persistence.Repositories;
using AiRelay.Domain.Shared.OAuth.Authorize;
using AiRelay.Domain.Shared.OAuth.Google;
using AiRelay.Infrastructure.Shared.OAuth.Authorize;
using AiRelay.Infrastructure.Shared.OAuth.Google;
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
using AiRelay.Domain.Shared.Email;
using AiRelay.Infrastructure.Email;

namespace AiRelay.Infrastructure;

/// <summary>
/// Infrastructure 层依赖注入配置
/// </summary>
public static class DependencyInjection
{
    /// <summary>
    /// 注册 Infrastructure 层服务
    /// </summary>
    public static IServiceCollection AddInfrastructureServices(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        // 注册本地事件总线
        services.AddLocalEventBus();

        // ✅ 注册 SaveChanges 拦截器（必须在 AddDbContext 之前）
        services.AddScoped<AuditSaveChangesInterceptor>();
        services.AddScoped<LocalEventSaveChangesInterceptor>();

        // ✅ 注册基础设施服务
        services.AddMemoryCache();      // IMemoryCache - 用于定价缓存等

        // ... (Existing options configuration) ...
        services.Configure<ModelPricingOptions>(configuration.GetSection(ModelPricingOptions.SectionName));

        services.Configure<EncryptionOptions>(configuration.GetSection(EncryptionOptions.SectionName));

        // ✅ 注册 DbContext（使用拦截器）
        services.AddDbContext<AiRelayDbContext>((sp, options) =>
        {
            var connectionString = configuration.GetConnectionString("Default");
            if (!string.IsNullOrEmpty(connectionString))
            {
                options.UseNpgsql(connectionString, npgsql =>
                    npgsql.UseQuerySplittingBehavior(QuerySplittingBehavior.SplitQuery));
            }
            else
            {
                options.UseInMemoryDatabase("AiRelay");
            }

            options.UseOpenIddict();

            // 抑制多集合 Include 警告（已全局启用 SplitQuery）
            options.ConfigureWarnings(w => w
                .Ignore(Microsoft.EntityFrameworkCore.Diagnostics.RelationalEventId
                    .MultipleCollectionIncludeWarning));

            // ✅ 添加 SaveChanges 拦截器（EF Core 官方推荐的最佳实践）
            options.AddInterceptors(
                sp.GetRequiredService<AuditSaveChangesInterceptor>(),
                sp.GetRequiredService<LocalEventSaveChangesInterceptor>());
        });

        // 注册 DDD Infrastructure 基础服务（UnitOfWork + 自动仓储注册）
        // DbContext 注册后会自动注册对应的仓储
        services.AddDddInfrastructure();

        // 注册具体的 Repository
        services.AddScoped<IApiKeyRepository, ApiKeyRepository>();
        services.AddScoped<IProviderGroupRepository, ProviderGroupRepository>();
        services.AddScoped<IProviderGroupAccountRelationRepository, ProviderGroupAccountRelationRepository>();
        if (string.IsNullOrEmpty(configuration.GetConnectionString("Default")))
            services.AddScoped<IUsageStatsRepository, InMemoryUsageStatsRepository>();
        else
            services.AddScoped<IUsageStatsRepository, UsageStatsRepository>();

        // ... (Rest of the method) ...
        // 分布式缓存 + 分布式锁（优先 Redis，否则内存降级）
        var redisConnStr = configuration.GetConnectionString("Redis");

        if (!string.IsNullOrEmpty(redisConnStr))
        {
            // 解析 Redis 连接字符串（支持 Upstash URL）
            var redisConfig = Shared.Redis.RedisConnectionStringParser.Parse(redisConnStr);

            services.AddStackExchangeRedisCache(options =>
            {
                options.ConfigurationOptions = redisConfig;
                options.InstanceName = "AiRelay:";
            });

            services.AddRedisDistributedLock(redisConfig.ToString());

            services.AddTransient<IConcurrencyStrategy, RedisConcurrencyStrategy>();
        }
        else
        {
            services.AddDistributedMemoryCache();
            services.AddMemoryLocalLock();
            services.AddTransient<IConcurrencyStrategy, NoOpConcurrencyStrategy>();
        }


        // 模型提供者服务（Singleton，因为映射规则和模型目录是全局静态的）
        services.AddTransient<IModelProvider, ModelProvider>();

        // ✅ 签名缓存服务（Singleton 确保全局唯一，用于 Thinking Block 签名链传递）
        services.AddSingleton<ISignatureCache, InMemorySignatureCache>();

        // HTTP 压解拦截器及专属代理客户端
        services.AddTransient<ManualDecompressionHandler>();
        services.AddHttpClient("ModelProxyClient")
                .ConfigureHttpClient(client =>
                {
                    // 1. SSE 流式响应使用 Infinite 超时，实际生命周期由 CancellationToken 严格控制
                    client.Timeout = Timeout.InfiniteTimeSpan;
                })
                .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
                {
                    // 2. 解决 DNS 刷新问题 (5分钟过期，不影响活跃连接)
                    PooledConnectionLifetime = TimeSpan.FromMinutes(5),

                    // 3. 握手超时：弱网下防黑洞死等（包含 TCP + SSL 握手总时长）
                    ConnectTimeout = TimeSpan.FromSeconds(60),

                    // 4. Keep-Alive 设置：防止弱网下发生”静默断网”导致无限等待
                    KeepAlivePingDelay = TimeSpan.FromSeconds(30),
                    KeepAlivePingTimeout = TimeSpan.FromMinutes(1),
                    KeepAlivePingPolicy = HttpKeepAlivePingPolicy.Always,

                    // 5. 允许不受信任或名称不匹配的证书 (兼容私有中转、Cloudflare 绕过或直接 IP 访问的第三方服务)
                    SslOptions = new System.Net.Security.SslClientAuthenticationOptions
                    {
                        RemoteCertificateValidationCallback = (sender, certificate, chain, sslPolicyErrors) => true
                    }
                })
                .AddHttpMessageHandler<ManualDecompressionHandler>();

        // 聊天模型客户端工厂
        services.AddTransient<IChatModelHandlerFactory, ChatModelHandlerFactory>();

        // IClaudeCodeClientDetector（被 ClaudeChatModelHandler 通过 ActivatorUtilities 注入）
        services.AddTransient<IClaudeCodeClientDetector, ClaudeCodeClientDetector>();

        // 请求清洗服务（从 Domain 层迁移至 Infrastructure）
        services.AddTransient<GoogleJsonSchemaCleaner>();
        services.AddTransient<GoogleSignatureCleaner>();
        services.AddTransient<ClaudeSystemPromptInjector>();
        services.AddTransient<AntigravityIdentityInjector>();
        services.AddTransient<OpenAiCodexInjector>();
        services.AddTransient<GeminiSystemPromptInjector>();
        services.AddTransient<ClaudeRequestCleaner>();
        services.AddTransient<ClaudeThinkingCleaner>();
        services.AddTransient<ClaudeCacheControlCleaner>();

        // 注册 Chat Model Clients — 仅供兼容性保留，Factory 通过 ActivatorUtilities 直接创建实例
        services.AddTransient<IChatModelHandler, GeminiAccountChatModelHandler>();
        services.AddTransient<IChatModelHandler, GeminiApiChatModelHandler>();

        services.AddTransient<IChatModelHandler, ClaudeChatModelHandler>();
        // ClaudeChatModelHandler 同时支持 Account 和 ApiKey，只需注册一次

        services.AddTransient<IChatModelHandler, OpenAiChatModelHandler>();
        // OpenAiChatModelHandler 同时支持 Account 和 ApiKey，只需注册一次

        // 新增 Antigravity 客户端
        services.AddTransient<IChatModelHandler, AntigravityChatModelHandler>();

        // (Removed HttpRequestSender)

        // SseResponseStreamProcessor 已内化到 BaseChatModelHandler.StreamProxyAsync

        // 密码哈希服务（无状态，使用 Transient 生命周期）
        services.AddTransient<IPasswordHasher, PasswordHasher>();

        // AES 加密服务（无状态，使用 Transient 生命周期）
        services.AddTransient<IAesEncryptionProvider, AesEncryptionProvider>();
        services.AddScoped<ApiKeyRotationService>();
        services.AddScoped<ApiKeyEncryptionCheck>();

        // 注册 OAuth 提供商服务 (Keyed 模式)
        // 1. Google 系 (同时支持 "google" 字符串用于系统登录)
        services.AddKeyedTransient<IOAuthProvider, GoogleOAuthProvider>("google");
        services.AddKeyedTransient<IOAuthProvider, GoogleOAuthProvider>(Provider.Gemini);
        services.AddKeyedTransient<IOAuthProvider, GoogleOAuthProvider>(Provider.Antigravity);

        // 2. Claude 系
        services.AddKeyedTransient<IOAuthProvider, ClaudeOAuthProvider>(Provider.Claude);

        // 3. OpenAI 系
        services.AddKeyedTransient<IOAuthProvider, OpenAiOAuthProvider>(Provider.OpenAI);

        // 4. GitHub (用于系统登录 "github" 字符串 Key)
        services.AddKeyedTransient<IOAuthProvider, GitHubOAuthProvider>("github");

        // Google OAuth 配置服务
        services.AddTransient<IGoogleAuthConfigService, GoogleAuthConfigService>();

        // OAuth 会话管理器
        services.AddTransient<IOAuthSessionManager, OAuthSessionManager>();

        // ✅ 签名缓存清理后台服务（定期清理过期签名）
        services.AddHostedService<SignatureCacheCleanupBackgroundService>();
        // [New] Pricing Update Background Service (定价更新后台服务)
        services.AddHostedService<PricingUpdateBackgroundService>();

        // 邮件发送服务
        services.AddTransient<IEmailSender, MailKitEmailSender>();

        return services;

    }
}
