using System.Security.Claims;
using System.Text.Json;
using AiRelay.Domain.Auth.Entities;
using AiRelay.Application.Auth.Policies;
using AiRelay.Domain.Users.Entities;
using Leistd.Ddd.Domain.Repositories;
using Leistd.MultiTenancy.Context;
using Leistd.Security.Claims;
using Leistd.Timing;
using Leistd.UnitOfWork;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.Options;
using Leistd.Security.RequestContext;

namespace AiRelay.Application.Auth.Sessions;

/// <inheritdoc cref="IUserSessionValidator" />
/// <remarks>
/// 校验发生在认证阶段、多租户中间件之前，由本类按主体的租户声明自行切换上下文。
/// 有效的结果缓存 <see cref="UserSession.TouchInterval"/>；会话被撤销时由
/// <see cref="EventHandlers.UserSessionRevokedEventHandler"/> 作废对应缓存。
/// 受限判定在缓存之外，命中与未命中都按最新的策略与账号状态得出。
/// </remarks>
internal sealed class UserSessionValidator(
    IRepository<UserSession, Guid> userSessionRepository,
    IRepository<User, Guid> userRepository,
    ICurrentTenant currentTenant,
    IUnitOfWorkManager unitOfWorkManager,
    IDistributedCache distributedCache,
    IRequestClientInfo clientInfo,
    ILoginSecurityPolicyProvider loginSecurityPolicy,
    IOptions<ClaimTypeOptions> claimTypes,
    IClock clock) : IUserSessionValidator
{
    private sealed record CachedSession(Guid UserId, DateTime AuthenticatedAt, bool KeepSignedIn, DateTime LastSeenTime);

    private const string CacheKeyPrefix = "auth:session:";

    /// <inheritdoc />
    public async Task<SessionValidationResult> ValidateAsync(ClaimsPrincipal principal, CancellationToken cancellationToken = default)
    {
        // 没有会话声明的主体一律无效：不留"旧 Cookie 免检"的口子，否则撤销对它们不起作用
        if (ReadGuid(principal.FindFirst(CustomClaimTypes.SessionId)?.Value) is not { } sessionId ||
            ReadGuid(claimTypes.Value.FindUserId(principal)) is not { } userId)
            return SessionValidationResult.Invalid;

        // 租户声明非法的会话一律无效：按宿主处理等于让租户会话进到宿主库
        var tenantClaim = claimTypes.Value.ReadTenant(principal);
        if (!tenantClaim.IsValid)
            return SessionValidationResult.Invalid;

        var tenantId = tenantClaim.TenantId;
        if (tenantId is not null) return SessionValidationResult.Invalid;
        string? tenantName = null;
        // 模拟登录的会话不受限：要求的是本人先完成设置，不该由发起人替被模拟者设置两步验证
        var restrictable = true;
        var cacheKey = CacheKey(sessionId);
        var cachedValue = await distributedCache.GetStringAsync(cacheKey, cancellationToken);
        var cached = cachedValue is null or "1" ? null : JsonSerializer.Deserialize<CachedSession>(cachedValue);
        CachedSession? updated = null;
        bool restricted;

        // 认证发生在多租户中间件之前，环境租户还没设：按主体的租户进到它的库里查
        using (currentTenant.Change(tenantId, tenantName))
        using (var unitOfWork = unitOfWorkManager.Begin(requiresNew: true))
        {
            // 两步验证开关与空闲时限都是主体所在租户的登录安全策略，在租户上下文里一次读出（同一份设置快照）。
            // 两项都只有租户级。设置读取器按租户与用户分键缓存：认证阶段主体尚未挂到请求上，这次读取记在匿名键下，
            // 不会让同一请求里随后按用户读的设置落空，所以直接用请求作用域里的策略读取，不必另开作用域
            var policy = await loginSecurityPolicy.GetAsync(cancellationToken);

            var now = clock.Now;
            if (cached is not null && now - cached.LastSeenTime < UserSession.TouchInterval)
            {
                if (cached.UserId != userId || now >= policy.Sessions.Expiry(cached.AuthenticatedAt, cached.KeepSignedIn, cached.LastSeenTime))
                    return SessionValidationResult.Invalid;

                // 命中缓存也按当前策略判定会话时限与受限状态。
                restricted = restrictable &&
                    policy.RequireTwoFactor &&
                    await userRepository.GetByIdAsync(userId, cancellationToken) is { HasIndependentFactor: false };
            }
            else
            {
                var session = await userSessionRepository.GetByIdAsync(sessionId, cancellationToken);
                // 空闲时限按主体所在租户的策略：调短后，空闲已超过新时长的会话在下一次实际校验时失效
                if (session is null || session.UserId != userId || session.IsExpired(now, policy.Sessions))
                    return SessionValidationResult.Invalid;

                // 经应用停用、删除账号时会话已被撤销；这里兜住绕过应用直接改库的情形，最迟在缓存到期后生效
                var user = await userRepository.GetByIdAsync(userId, cancellationToken);
                if (user is null || !user.AllowsExistingSessions(now))
                    return SessionValidationResult.Invalid;

                restricted = restrictable && policy.RequireTwoFactor && !user.HasIndependentFactor;

                if (session.Touch(now, clientInfo.IpAddress))
                {
                    await userSessionRepository.UpdateAsync(session, cancellationToken);
                }

                updated = new CachedSession(session.UserId, session.AuthenticatedAt, session.KeepSignedIn, session.LastSeenTime);
            }

            await unitOfWork.CompleteAsync(cancellationToken);
        }

        if (updated is not null)
        {
            // 缓存时长即最近活跃的更新间隔，命中期间不查会话、不写库。
            await distributedCache.SetStringAsync(
                cacheKey,
                JsonSerializer.Serialize(updated),
                new DistributedCacheEntryOptions { AbsoluteExpirationRelativeToNow = UserSession.TouchInterval },
                cancellationToken);
        }

        return SessionValidationResult.Valid(restricted);
    }

    // 校验结果的缓存键；会话撤销时按同一个键作废
    internal static string CacheKey(Guid sessionId) => CacheKeyPrefix + sessionId.ToString("N");

    private static Guid? ReadGuid(string? value) => Guid.TryParse(value, out var id) ? id : null;
}
