using System.Security.Claims;

namespace AiRelay.Application.Auth.SignIn;

/// <summary>会话经过多因素认证的标记：OIDC 标准声明 <c>amr</c>（RFC 8176）取 <c>mfa</c>。</summary>
/// <remarks>
/// 完成登录第二步、通行密钥登录、二次验证通过、在设置页启用身份验证器或登记通行密钥时写进会话主体；
/// 记住设备而跳过第二步的会话不写。签发令牌时据此决定 <c>acr</c>。
/// </remarks>
public static class MultiFactorClaims
{
    /// <summary>认证方式的声明名。</summary>
    public const string AuthenticationMethodsClaimType = "amr";

    /// <summary>认证用了多个因素。</summary>
    public const string MultiFactorMethod = "mfa";

    /// <summary>新建标记声明。</summary>
    public static Claim Create() => new(AuthenticationMethodsClaimType, MultiFactorMethod);

    /// <summary>主体是否带多因素标记。</summary>
    public static bool IsPresent(ClaimsPrincipal principal) =>
        principal.HasClaim(AuthenticationMethodsClaimType, MultiFactorMethod);
}
