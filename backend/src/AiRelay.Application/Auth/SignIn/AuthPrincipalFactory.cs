using System.Security.Claims;
using AiRelay.Domain.Users.Repositories;
using AiRelay.Domain.Users.ValueObjects;
using Leistd.Ddd.Domain.Repositories;
using Leistd.Security.Claims;
using Leistd.Timing;
using Leistd.UnitOfWork;
using Leistd.MultiTenancy.Context;
using Microsoft.Extensions.Options;
using System.Collections.Immutable;
using AiRelay.Application.Auth.OAuth;
using AiRelay.Domain.Auth.Entities;
using AiRelay.Application.Auth.Policies;
using AiRelay.Application.Settings.Preferences;
using AiRelay.Domain.Users.Policies;
using Microsoft.IdentityModel.Tokens;
using OpenIddict.Abstractions;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace AiRelay.Application.Auth.SignIn;

public class AuthPrincipalFactory(
    IUserRepository userRepository,
    IRepository<UserSession, Guid> userSessionRepository,
    ILoginSecurityPolicyProvider loginSecurityPolicy,
    IClock clock,
    ServiceApiCatalog serviceApis,
    IOptions<ClaimTypeOptions> claimTypes,
    ICurrentTenant currentTenant,
    IUnitOfWorkManager unitOfWorkManager
    , IAccountPreferenceStore preferenceStore
    ) : IAuthPrincipalFactory
{

    /// <inheritdoc />
    public async Task<ClaimsPrincipal?> CreateFromTokenAsync(
        ClaimsPrincipal tokenPrincipal,
        IEnumerable<string>? scopes = null,
        CancellationToken cancellationToken = default,
        bool recordSessionActivity = false)
    {
        if (!Guid.TryParse(claimTypes.Value.FindUserId(tokenPrincipal), out var userId) ||
            await ResolveTokenTenantAsync(tokenPrincipal, cancellationToken) is not { } tenant)
            return null;

        // 租户切换与工作单元在这里建立而不是放进辅助方法：AsyncLocal 在被 await 的方法里改，回不到调用方
        using (currentTenant.Change(tenant.Id, tenant.Name))
        using (var unitOfWork = unitOfWorkManager.Begin(requiresNew: true))
        {
            var principal = await CreateAsync(userId, scopes, cancellationToken);
            if (principal is null) return null;

            if (tokenPrincipal.GetClaim(CustomClaimTypes.SessionId) is { } sessionClaim)
            {
                if (!Guid.TryParse(sessionClaim, out var sessionId) ||
                    await userSessionRepository.GetByIdAsync(sessionId, cancellationToken) is not { } session ||
                    session.UserId != userId)
                    return null;

                var policy = (await loginSecurityPolicy.GetAsync(cancellationToken)).Sessions;
                var now = clock.Now;
                if (session.IsExpired(now, policy))
                    return null;

                // 会话绑定的客户端按契约只在用户请求中刷新。
                if (recordSessionActivity && session.Touch(now, session.IpAddress))
                {
                    await userSessionRepository.UpdateAsync(session, cancellationToken);
                    await unitOfWork.CompleteAsync(cancellationToken);
                }

                principal.SetClaim(CustomClaimTypes.SessionId, sessionClaim);
                var expiresAt = policy.AbsoluteExpiry(session.AuthenticatedAt, session.KeepSignedIn);
                principal.SetExpirationDate(new DateTimeOffset(DateTime.SpecifyKind(expiresAt, DateTimeKind.Utc)));
            }

            principal.SetDestinations(GetDestinations);
            return principal;
        }
    }

    /// <inheritdoc />
    public async Task<ClaimsPrincipal?> CreateAsync(
        Guid userId,
        IEnumerable<string>? scopes = null,
        CancellationToken cancellationToken = default)
    {
        var user = await userRepository.GetByIdAsync(userId, cancellationToken);
        // 签发点自己闭合检查：令牌一旦发出就在有效期内可用，此刻停用的账号不能再拿到新令牌。
        // 这与运行期的撤权是两道独立关卡——签发与访问是两个时刻：停用、删除账号时已签发的令牌被撤销。
        if (user == null || user.GetAccessStatus(clock.Now) != UserAccessStatus.Allowed)
        {
            return null;
        }

        var roleNames = await userRepository.GetRoleNamesAsync(user.Id, cancellationToken);
        var identity = new ClaimsIdentity(TokenValidationParameters.DefaultAuthenticationType, Claims.Name, Claims.Role);

        SubjectClaims.Set(identity, claimTypes.Value, user.Id.ToString());
        identity.SetClaim(Claims.Name, user.DisplayName ?? user.Username);
        identity.SetClaim(Claims.PreferredUsername, user.Username);
        identity.SetClaim(Claims.Email, user.Email);
        identity.SetClaim(Claims.EmailVerified, user.EmailConfirmed);

        if (AvatarPolicy.IsExternalUrl(user.Avatar))
        {
            identity.SetClaim(Claims.Picture, user.Avatar!);
        }

        // OIDC 标准声明：给第三方依赖方的界面语言与时区；本系统的资源服务不读它们（令牌刷新前是旧值），走偏好接口
        var preferences = (await preferenceStore.GetForUserAsync(user.Id, cancellationToken))?.Preferences;
        identity.SetClaim(Claims.Locale, preferences?.Language);
        identity.SetClaim(Claims.Zoneinfo, preferences?.TimeZone);

        identity.SetClaims(Claims.Role, roleNames.ToImmutableArray());
        identity.SetClaim(CustomClaimTypes.IsSuperAdmin, user.IsSuperAdmin ? "true" : "false");
        // 租户 claim：多租户解析链以它定案已登录用户的租户
        if (user.TenantId is { } tenantId)
        {
            identity.SetClaim(claimTypes.Value.TenantId, tenantId.ToString());
        }

        var principal = new ClaimsPrincipal(identity);
        principal.SetScopes(scopes?.Where(scope => !string.IsNullOrWhiteSpace(scope)) ??
                            [Scopes.OpenId, Scopes.Profile, Scopes.Email, Scopes.Roles]);
        // 受众由授予的 scope 推出：申请了哪个 API 的 scope，令牌就只能调用那个 API
        principal.SetResources(await serviceApis.ResourcesOfAsync(principal.GetScopes(), cancellationToken));
        principal.SetDestinations(GetDestinations);

        return principal;
    }

    /// <inheritdoc />
    public async Task<IDictionary<string, object>?> CreateUserInfoAsync(
        ClaimsPrincipal tokenPrincipal,
        CancellationToken cancellationToken = default)
    {
        if (!Guid.TryParse(claimTypes.Value.FindUserId(tokenPrincipal), out var userId) ||
            await ResolveTokenTenantAsync(tokenPrincipal, cancellationToken) is not { } tenant)
            return null;

        using var tenantChange = currentTenant.Change(tenant.Id, tenant.Name);
        using var unitOfWork = unitOfWorkManager.Begin(requiresNew: true);

        var user = await userRepository.GetByIdAsync(userId, cancellationToken);
        if (user == null)
        {
            return null;
        }

        // 这里不重复检查访问状态：停用、删除账号时该用户的令牌已被撤销，携带它们的请求在认证阶段
        // 就被拒绝。本方法只负责按已确认的主体投影 claim，再查一遍是同一件事做两遍。
        var claims = new Dictionary<string, object>(StringComparer.Ordinal)
        {
            [Claims.Subject] = user.Id.ToString()
        };

        if (tokenPrincipal.HasScope(Scopes.Profile))
        {
            claims[Claims.Name] = user.DisplayName ?? user.Username;
            claims[Claims.PreferredUsername] = user.Username;
            if (AvatarPolicy.IsExternalUrl(user.Avatar))
            {
                claims[Claims.Picture] = user.Avatar!;
            }

            // 生效值（个人 → 组织 → 部署基线）；三层都没有时不发，交给依赖方自己回落
            var preferences = (await preferenceStore.GetForUserAsync(user.Id, cancellationToken))?.Preferences;
            if (preferences?.Language is { } locale)
            {
                claims[Claims.Locale] = locale;
            }

            if (preferences?.TimeZone is { } zoneinfo)
            {
                claims[Claims.Zoneinfo] = zoneinfo;
            }
        }

        if (tokenPrincipal.HasScope(Scopes.Email))
        {
            claims[Claims.Email] = user.Email;
            claims[Claims.EmailVerified] = user.EmailConfirmed;
        }

        if (tokenPrincipal.HasScope(Scopes.Roles))
        {
            // 角色取令牌里的那份而不是回查：userinfo 要反映这枚令牌代表的权限，
            // 回查会让它和令牌内容不一致。
            claims[Claims.Role] = tokenPrincipal.GetClaims(Claims.Role)
                .Distinct(StringComparer.Ordinal)
                .ToArray();
        }

        return claims;
    }

    // 令牌主体所属租户：租户声明非法、租户已不存在或已停用时返回 null，不签发、不投影。
    // 请求本身解析出的是宿主，调用方据此切换租户并新开工作单元，读取才落到该租户的库与过滤器上
    private Task<TokenTenant?> ResolveTokenTenantAsync(ClaimsPrincipal tokenPrincipal, CancellationToken cancellationToken)
    {
        var tenantClaim = claimTypes.Value.ReadTenant(tokenPrincipal);
        if (!tenantClaim.IsValid) return Task.FromResult<TokenTenant?>(null);
        if (tenantClaim.TenantId is not { } tenantId)
            return Task.FromResult<TokenTenant?>(new TokenTenant(null, null));
        return Task.FromResult<TokenTenant?>(null);
    }

    private sealed record TokenTenant(Guid? Id, string? Name);

    private IEnumerable<string> GetDestinations(Claim claim)
    {
        return claim.Type switch
        {
            var type when type == Claims.Subject || SubjectClaims.IsMirror(claimTypes.Value, type) =>
            [
                Destinations.AccessToken,
                Destinations.IdentityToken
            ],
            // 会话标识只给依赖方的 id_token（退出时比对会话），不进访问令牌
            CustomClaimTypes.SessionId => [Destinations.IdentityToken],
            Claims.Name or Claims.PreferredUsername or Claims.Picture
                when claim.Subject?.HasScope(Scopes.Profile) == true =>
            [
                Destinations.AccessToken,
                Destinations.IdentityToken
            ],
            // 偏好声明只给 id_token：访问令牌不承载展示偏好
            Claims.Locale or Claims.Zoneinfo when claim.Subject?.HasScope(Scopes.Profile) == true =>
            [
                Destinations.IdentityToken
            ],
            Claims.Email or Claims.EmailVerified when claim.Subject?.HasScope(Scopes.Email) == true =>
            [
                Destinations.AccessToken,
                Destinations.IdentityToken
            ],
            Claims.Role when claim.Subject?.HasScope(Scopes.Roles) == true =>
            [
                Destinations.AccessToken,
                Destinations.IdentityToken
            ],
            CustomClaimTypes.IsSuperAdmin =>
            [
                Destinations.AccessToken
            ],
            var type when type == claimTypes.Value.TenantId =>
            [
                Destinations.AccessToken
            ],
            _ => []
        };
    }

}
