using AiRelay.Domain.ProviderAccounts.ValueObjects;

namespace AiRelay.Domain.Shared.OAuth.Authorize;

/// <summary>空账号代表新建，否则只允许更新指定账号。</summary>
public readonly record struct OAuthSessionScope(Guid UserId, Provider Provider, Guid? AccountId);

/// <summary>
/// OAuth 会话数据
/// </summary>
public class OAuthSession
{
    public required string CodeVerifier { get; set; }
    public required string State { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

/// <summary>
/// OAuth 会话管理器接口 (用于 PKCE)
/// </summary>
public interface IOAuthSessionManager
{
    /// <summary>
    /// 创建并存储会话
    /// </summary>
    /// <returns>Session ID</returns>
    Task<string> CreateSessionAsync(OAuthSessionScope scope, OAuthSession session, CancellationToken cancellationToken = default);

    /// <summary>
    /// 获取并移除会话 (一次性使用)
    /// </summary>
    Task<OAuthSession?> GetAndRemoveSessionAsync(OAuthSessionScope scope, string sessionId, CancellationToken cancellationToken = default);
}
