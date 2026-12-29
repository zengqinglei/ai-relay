using Leistd.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using OpenIddict.Abstractions;

namespace AiRelay.Api.Auth.Authorization;

/// <summary>机器主体（<c>client:&lt;client_id&gt;</c>）且令牌 scope 含 <see cref="Scope"/>。</summary>
/// <remarks>
/// 由 <c>AddMachineScopePolicy</c> 登记，要求与判定合在一起（同 ASP.NET Core 的 <c>AssertionRequirement</c>）。
/// 每个实例都会收到上下文里全部同类要求，按传入要求自己的 scope 判定：组合多条机器策略时各自独立核验。
/// 策略里有它就是机器端点：路由约定测试据此检查机器端点都在 <c>/internal/v1/</c> 下。
/// </remarks>
public sealed class MachineScopeRequirement(string scope, ClaimTypeOptions claimTypes)
    : AuthorizationHandler<MachineScopeRequirement>, IAuthorizationRequirement
{
    /// <summary>调用方令牌必须带的 scope。</summary>
    public string Scope { get; } = scope;

    /// <inheritdoc />
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, MachineScopeRequirement requirement)
    {
        if (ClientSubject.IsMachine(claimTypes.FindUserId(context.User)) &&
            // scope claim 是空格分隔的多值
            context.User.Claims.Any(claim =>
                claim.Type == OpenIddictConstants.Claims.Scope &&
                claim.Value.Split(' ', StringSplitOptions.RemoveEmptyEntries).Contains(requirement.Scope, StringComparer.Ordinal)))
        {
            context.Succeed(requirement);
        }

        return Task.CompletedTask;
    }
}
