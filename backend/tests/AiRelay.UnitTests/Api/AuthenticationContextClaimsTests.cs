using System.Security.Claims;
using AiRelay.Api.Auth.OpenIddict;
using AiRelay.Application.Auth.SignIn;

namespace AiRelay.UnitTests.Api;

/// <summary>认证上下文声明：会话来源按配置生成 acr，令牌来源（刷新、交换）保留它自己的 acr。</summary>
public sealed class AuthenticationContextClaimsTests
{
    [Fact]
    public void A_multi_factor_session_gets_the_configured_acr()
    {
        var target = Target();
        AuthenticationContextClaims.Apply(Source(acr: null), target, "urn:example:loa:2");
        Assert.Equal("urn:example:loa:2", target.FindFirst("acr")?.Value);
    }

    [Fact]
    public void A_token_source_keeps_its_own_acr_after_the_configured_value_changes()
    {
        var target = Target();
        AuthenticationContextClaims.Apply(Source(acr: "mfa"), target, "urn:example:loa:2");
        Assert.Equal("mfa", target.FindFirst("acr")?.Value);
    }

    private static ClaimsPrincipal Source(string? acr)
    {
        var identity = new ClaimsIdentity("test");
        identity.AddClaim(new Claim("auth_time", "1764892800", ClaimValueTypes.Integer64));
        identity.AddClaim(MultiFactorClaims.Create());
        if (acr is not null) identity.AddClaim(new Claim("acr", acr));
        return new ClaimsPrincipal(identity);
    }

    private static ClaimsPrincipal Target() => new(new ClaimsIdentity("test"));
}
