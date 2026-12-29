using AiRelay.Domain.ApiKeys.DomainServices;
using AiRelay.Domain.ProviderAccounts.DomainServices;
using AiRelay.Domain.ProviderGroups.DomainServices;
using AiRelay.Domain.UsageRecords.DomainServices;
using AiRelay.Domain.UsageRecords.Providers;
using AiRelay.Domain.Users.DomainServices;
using AiRelay.Domain.Auth.DomainServices;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;


namespace AiRelay.Domain;

/// <summary>Domain 层依赖注入配置。</summary>
public static class DependencyInjection
{
    /// <summary>注册 Domain 层服务。</summary>
    public static IServiceCollection AddDomainServices(this IServiceCollection services)
    {
        // 用户管理领域服务。TryAdd：组合根拆分后重复调用是常态，
        // 重复注册会让同一实现出现多条，按 IEnumerable 解析时重复执行
        services.TryAddTransient<UserDomainService>();
        services.TryAddTransient<RoleDomainService>();
        services.TryAddTransient<TwoFactorDomainService>();
        services.TryAddTransient<UserSessionDomainService>();
        services.TryAddTransient<PasskeyDomainService>();

        // 外部认证领域服务
        services.TryAddTransient<ExternalAuthDomainService>();

        services.TryAddTransient<AccountTokenDomainService>();
        services.TryAddTransient<AccountRateLimitDomainService>();
        services.TryAddTransient<AccountResultHandlerDomainService>();
        services.TryAddTransient<AccountFingerprintDomainService>();
        services.TryAddTransient<ApiKeyDomainService>();
        services.TryAddTransient<AccountUsageStatisticsDomainService>();
        services.TryAddTransient<ApiKeyUsageStatisticsDomainService>();
        services.TryAddTransient<UsageRecordDomainService>();
        services.TryAddTransient<ProviderGroupDomainService>();
        services.TryAddTransient<RouteAccountSchedulingDomainService>();
        services.TryAddTransient<AccountRetryStrategyDomainService>();
        services.TryAddTransient<AccountModelResolverDomainService>();
        services.TryAddSingleton<IPricingProvider, LiteLlmPricingProvider>();
        return services;
    }
}
