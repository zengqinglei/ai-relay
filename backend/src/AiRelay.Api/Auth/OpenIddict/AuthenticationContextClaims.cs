using System.Security.Claims;
using System.Text.Json;
using Microsoft.IdentityModel.JsonWebTokens;
using AiRelay.Application.Auth.SignIn;
using OpenIddict.Abstractions;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace AiRelay.Api.Auth.OpenIddict;

/// <summary>认证上下文声明（<c>auth_time</c>、<c>amr</c>、<c>acr</c>）的唯一签发规则：授权码、刷新、令牌交换与工作区令牌都经这里。</summary>
/// <remarks>
/// <para>来源是这次签发所凭的凭据：授权端点是会话 Cookie 主体，令牌端点是授权码、刷新令牌或被交换的令牌主体。
/// 刷新与交换因此保留源凭据的认证时刻与方式，不会因为换了一枚令牌就显得刚认证过，也不会丢掉多因素。</para>
/// <para>令牌来源带 <c>acr</c> 时原样保留；会话来源带 <c>amr=mfa</c> 时签 <c>acr</c> 为多因素值（签发方与资源服务都用框架默认 acr，即 <c>StepUpOptions.Acr</c>）。
/// 三者都进访问令牌与 id_token：<c>amr</c> 签成字符串数组，<c>auth_time</c> 签成整数秒。</para>
/// </remarks>
internal static class AuthenticationContextClaims
{
    /// <summary>按 <paramref name="source"/> 重写 <paramref name="target"/> 上的认证上下文声明。</summary>
    /// <param name="source">这次签发所凭的会话或令牌主体。</param>
    /// <param name="target">即将签发的主体。</param>
    /// <param name="multiFactorAcr">多因素认证对应的 <c>acr</c> 值。</param>
    public static void Apply(ClaimsPrincipal source, ClaimsPrincipal target, string multiFactorAcr)
    {
        var identity = (ClaimsIdentity)target.Identity!;
        identity.RemoveClaims(Claims.AuthenticationTime);
        identity.RemoveClaims(Claims.AuthenticationMethodReference);
        identity.RemoveClaims(Claims.AuthenticationContextReference);

        if (long.TryParse(source.GetClaim(Claims.AuthenticationTime), out var authenticatedAt))
            identity.SetClaim(Claims.AuthenticationTime, authenticatedAt);

        // 会话 Cookie 上是一个声明，令牌里的数组读回来是每个元素一个声明
        var methods = source.GetClaims(Claims.AuthenticationMethodReference);
        if (!methods.IsDefaultOrEmpty)
            // 只有一个值时也签成数组（OIDC Core §2）：声明值类型标为 JSON 数组
            identity.AddClaim(new Claim(Claims.AuthenticationMethodReference,
                JsonSerializer.Serialize(methods.Distinct(StringComparer.Ordinal)), JsonClaimValueTypes.JsonArray));
        // 令牌来源保留它自己的 acr：配置改了值之后，旧凭据经刷新或交换仍与直接调用得到同样的判定。
        // 会话 Cookie 上没有 acr，按 amr 与当前配置生成
        if (source.GetClaim(Claims.AuthenticationContextReference) is { Length: > 0 } sourceAcr)
            identity.SetClaim(Claims.AuthenticationContextReference, sourceAcr);
        else if (methods.Contains(MultiFactorClaims.MultiFactorMethod))
            identity.SetClaim(Claims.AuthenticationContextReference, multiFactorAcr);

        foreach (var claim in identity.Claims.Where(claim => claim.Type is Claims.AuthenticationTime
                     or Claims.AuthenticationMethodReference or Claims.AuthenticationContextReference))
            claim.SetDestinations(Destinations.AccessToken, Destinations.IdentityToken);
    }
}
