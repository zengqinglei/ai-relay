using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AiRelay.Domain.Shared.OAuth.Authorize;
using Leistd.Lock.Abstractions;
using Leistd.Timing;
using Microsoft.Extensions.Caching.Distributed;

namespace AiRelay.Infrastructure.Shared.OAuth.Authorize;

/// <summary>沿用模板通行密钥的领取方式。锁仅覆盖缓存取删，交换令牌前会话已作废。</summary>
public sealed class OAuthSessionManager(IDistributedCache cache, IDistributedLock distributedLock, IClock clock) : IOAuthSessionManager
{
    private static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(30);

    public async Task<string> CreateSessionAsync(OAuthSessionScope scope, OAuthSession session, CancellationToken cancellationToken = default)
    {
        var sessionId = Guid.NewGuid().ToString("N");
        session.CreatedAt = clock.Now;
        await cache.SetAsync(Key(scope, sessionId), JsonSerializer.SerializeToUtf8Bytes(session),
            new DistributedCacheEntryOptions { AbsoluteExpirationRelativeToNow = Lifetime }, cancellationToken);
        return sessionId;
    }

    public async Task<OAuthSession?> GetAndRemoveSessionAsync(OAuthSessionScope scope, string sessionId, CancellationToken cancellationToken = default)
    {
        if (!Guid.TryParseExact(sessionId, "N", out _))
            return null;
        var key = Key(scope, sessionId);
        await using var held = await distributedLock.LockAsync(key + ":lock", cancellationToken);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, held.LockLost);
        var value = await cache.GetAsync(key, linked.Token);
        if (value == null)
            return null;

        await cache.RemoveAsync(key, linked.Token);
        linked.Token.ThrowIfCancellationRequested();
        var session = JsonSerializer.Deserialize<OAuthSession>(value);
        return session != null && session.CreatedAt + Lifetime > clock.Now ? session : null;
    }

    // 不同发起人、厂商和目标使用独立的键，锁日志中也不出现可用的会话标识。
    private static string Key(OAuthSessionScope scope, string sessionId) =>
        $"oauth_session:{scope.UserId:N}:{scope.Provider}:{scope.AccountId?.ToString("N") ?? "new"}:" +
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sessionId)));
}
