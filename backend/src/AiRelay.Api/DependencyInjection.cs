// 授权结果处理器在所有服务形态下都存在（被拒的写端点要留痕），因此本 using 无条件
using AiRelay.Api.Auth.Authorization;
using AiRelay.Api.Middlewares;
using AiRelay.Application.Shared;
using Leistd.Security.Claims;
using AiRelay.Application.Auth.Options;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using System.Security.Claims;
using OpenIddict.Validation.AspNetCore;

namespace AiRelay.Api;

/// <summary>Api 层依赖注入配置。</summary>
/// <remarks>
/// 授权策略属于 Api 层职责（HTTP 认证方案与 Requirement），因此收在本文件而不是 <c>Program.cs</c>：
/// 与其余三层各自的 <c>DependencyInjection.cs</c> 同构，组合根只负责调用。
/// </remarks>
public static class DependencyInjection
{
    /// <summary>注册 Api 层授权：默认策略、相关 Handler 与内部控制面策略。</summary>
    /// <remarks>
    /// 各形态都在这里定案，组合根只有一行调用：本地身份形态的主体来自 Bearer 或会话 Cookie
    /// 并要求账号可用；资源服务形态来自 Bearer（带浏览器会话时还有服务端 Cookie），签发方的账号状态由签发方负责，
    /// 本服务自己的成员启停由 <c>LocalMemberAccessRequirement</c> 判定。
    /// </remarks>
    public static IServiceCollection AddApiAuthorization(this IServiceCollection services)
    {
        // ASP.NET Core 只认一个结果处理器，因此"账号失效改判 401"与"被拒写端点留痕"
        // 收在同一个类里，有意替换官方默认处理器（Replace 与 AddAuthorization 的先后无关）。
        // **无条件注册**：资源服务形态没有本地账号，但一样有带策略的写端点，
        // 放进 LocalIdentity 守卫会让那半边静默没有授权阶段的审计。
        services.Replace(ServiceDescriptor.Singleton<IAuthorizationMiddlewareResultHandler, ApiAuthorizationResultHandler>());

        services.AddAuthorization();
        // 默认策略要按宿主配置的主体标识 claim 判定自然人，因此经 Options 管道取 ClaimTypeOptions
        services.AddOptions<AuthorizationOptions>().Configure<IOptions<ClaimTypeOptions>>((options, claimTypeOptions) =>
        {
            var claimTypes = claimTypeOptions.Value;
            // 自然人主体可以来自两种方案：Bearer（签发形态）与会话 Cookie
            var humanSchemes = new[]
            {
                AuthenticationSchemeNames.Smart
            };

            // 默认策略表达的是"一个自然人"，而不是"任何通过了认证的东西"：client_credentials 的令牌
            // （sub 形如 client:<client_id>，代表工作负载）不满足，答 403。不开角色时管理控制器只剩 [Authorize]，
            // 放行等于任何机器令牌都能列用户和 OAuth 客户端；面向工作负载的端点单独声明自己的策略。
            // 账号停用、删除后的撤权不在这里：会话与令牌在那一刻被撤销，认证阶段就不再通过
            var currentUser = new AuthorizationPolicyBuilder()
                .AddAuthenticationSchemes(humanSchemes)
                .RequireAuthenticatedUser()
                .RequireAssertion(context => IsNaturalPerson(context.User, claimTypes))
                .Build();
            options.DefaultPolicy = currentUser;
            // 组件的自用端点（读设置、读自己的权限、通知中心）按名字要这条策略：
            // 组件不套宿主默认策略，要求什么必须写在映射处，见 ApiPolicies.CurrentUser
            options.AddPolicy(ApiPolicies.CurrentUser, currentUser);
            // 默认拒绝：没有声明任何授权元数据的端点按默认策略要求登录。兜底策略也作用于未匹配路径与路由的 405 / 415 拒绝端点，
            // 匿名请求在这些地方得到 401（ASP.NET Core 的设计），登录后才得到 404 / 405 / 415；
            // 匿名端点必须显式 AllowAnonymous，路径不承担"是否需要登录"的语义
            options.FallbackPolicy = options.DefaultPolicy;
        });

        services.AddMachineScopePolicy(ApiPolicies.IdentityMachine,
            provider => provider.GetRequiredService<IOptions<OAuthResourceOptions>>().Value.Resource);

        return services;
    }

    /// <summary>登记一条只对<b>机器主体</b>开放、并要求指定 scope 的授权策略。</summary>
    /// <remarks>
    /// 只接受 Bearer 认证的 <c>client:&lt;client_id&gt;</c> 主体，且令牌的 <c>scope</c> 含 <paramref name="requiredScope"/>；
    /// 用户令牌（含 Token Exchange 令牌）、会话 Cookie 与超管 claim 都不能通过。服务级 scope 与按能力细分的 scope 都用它登记，
    /// 端点以 <c>[Authorize(Policy = ...)]</c> 引用；机器访问通过停用调用方客户端或撤销 scope 收回。
    /// </remarks>
    /// <param name="services">服务集合。</param>
    /// <param name="policyName">策略名。</param>
    /// <param name="requiredScope">调用方令牌必须带的 scope。</param>
    public static IServiceCollection AddMachineScopePolicy(
        this IServiceCollection services,
        string policyName,
        string requiredScope)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(requiredScope);
        return services.AddMachineScopePolicy(policyName, _ => requiredScope);
    }

    private static IServiceCollection AddMachineScopePolicy(
        this IServiceCollection services,
        string policyName,
        Func<IServiceProvider, string> resolveScope)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(policyName);

        services.AddOptions<AuthorizationOptions>()
            .Configure<IOptions<ClaimTypeOptions>, IServiceProvider>((options, claimTypeOptions, provider) =>
            {
                options.AddPolicy(policyName, policy => policy
                    .AddAuthenticationSchemes(OpenIddictValidationAspNetCoreDefaults.AuthenticationScheme)
                    .RequireAuthenticatedUser()
                    .AddRequirements(new MachineScopeRequirement(resolveScope(provider), claimTypeOptions.Value)));
            });

        return services;
    }

    // 与 ICurrentUser.Id 同一口径：主体标识（按 ClaimTypeOptions.UserIds 读取）是用户 Id 才是自然人
    private static bool IsNaturalPerson(ClaimsPrincipal user, ClaimTypeOptions claimTypes) =>
        Guid.TryParse(claimTypes.FindUserId(user), out _)
        && HostPrincipalMiddleware.IsHost(user, claimTypes)
        ;
}
