using System.Security.Claims;
using AiRelay.Application.Shared;
using AiRelay.Application.Auth.AppServices;
using Leistd.Security.Claims;
using OpenIddict.Abstractions;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace AiRelay.Api.Auth.OpenIddict;

/// <summary>把二次验证状态（<see cref="StepUpStateClaimTypes"/>）签进本人访问令牌，资源服务据此本地判定、不回查 Identity。</summary>
/// <remarks>
/// <para>令牌端点的三处签发都经这里：换码与刷新、工作区交换、普通交换；客户端凭据令牌没有本人，不签。
/// 每次签发按此刻重算，不沿用源令牌：描述的是当前状态，绑定因子或改了策略在下一枚令牌生效。</para>
/// <para>租户与用户取自即将签发的主体：策略取它的租户（工作区令牌即工作区租户）；第二因子带 <c>home_sub</c> 时查宿主账号，否则查本租户的 <c>sub</c>。</para>
/// <para>只进访问令牌。</para>
/// </remarks>
internal static class StepUpStateClaims
{
    // 与 Identity 签发的工作区声明同名（WorkspaceClaimTypes.HomeUserId）
    private const string HomeUserIdClaimType = "home_sub";

    public static async Task ApplyAsync(ClaimsPrincipal target, ClaimTypeOptions claimTypes,
        ISecondFactorStatusAppService secondFactors, CancellationToken cancellationToken)
    {
        var policyTenantId = claimTypes.ReadTenant(target).TenantId;
        (Guid? userTenantId, string? userId) = target.FindFirst(HomeUserIdClaimType)?.Value is { } homeUserId
            ? (null, homeUserId)
            : (policyTenantId, claimTypes.FindUserId(target));
        if (!Guid.TryParse(userId, out var id)) return;

        var state = await secondFactors.GetStepUpStateAsync(userTenantId, id, policyTenantId, cancellationToken);
        var identity = (ClaimsIdentity)target.Identity!;
        identity.SetClaim(StepUpStateClaimTypes.HasSecondFactor, state.HasSecondFactor);
        identity.SetClaim(StepUpStateClaimTypes.Enabled, state.Enabled);
        identity.SetClaim(StepUpStateClaimTypes.MaxAge, (long)state.MaxAge.TotalSeconds);
        foreach (var claim in identity.Claims.Where(claim => claim.Type is StepUpStateClaimTypes.HasSecondFactor
                     or StepUpStateClaimTypes.Enabled or StepUpStateClaimTypes.MaxAge))
            claim.SetDestinations(Destinations.AccessToken);
    }
}
