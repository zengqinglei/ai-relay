using System.Security.Claims;
using AiRelay.Application.Auth.SignIn;
using Leistd.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Options;
using OpenIddict.Abstractions;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace AiRelay.Api.Auth.OpenIddict;

/// <summary>仅转换验签后的本地身份。令牌对外保留 client_id，进程内沿用框架的机器主体约定。</summary>
internal sealed class MachineClaimsTransformation(IOptions<ClaimTypeOptions> claimTypes) : IClaimsTransformation
{
    public const string GrantClaim = "airelay_grant";

    public Task<ClaimsPrincipal> TransformAsync(ClaimsPrincipal principal)
    {
        if (principal.Identity is not ClaimsIdentity { IsAuthenticated: true } identity ||
            !identity.HasClaim(GrantClaim, GrantTypes.ClientCredentials) ||
            identity.FindFirst(Claims.Subject)?.Value is not { } clientId)
            return Task.FromResult(principal);

        var local = identity.Clone();
        local.SetClaim(GrantClaim, (string?)null);
        SubjectClaims.Set(local, claimTypes.Value, ClientSubject.Format(clientId));
        return Task.FromResult(new ClaimsPrincipal(local));
    }
}
