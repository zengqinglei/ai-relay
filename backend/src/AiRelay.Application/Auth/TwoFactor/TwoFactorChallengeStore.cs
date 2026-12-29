using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text.Json;
using Leistd.Timing;
using Microsoft.Extensions.Caching.Distributed;
using System.Text;
using AiRelay.Application.Auth.SignIn;
using AiRelay.Application.Auth.Policies;

namespace AiRelay.Application.Auth.TwoFactor;

/// <summary>登录第二步的挑战：密码（或外部登录）已通过、尚待验证码的那一段。</summary>
/// <remarks>
/// <para>挑战记录是待完成登录唯一的事实来源（次数、安全版本、一次消费）；浏览器只持有它的随机引用，
/// 装在 HttpOnly 的临时 Cookie 里（见 Api 的 <c>PendingSignInCookie</c>）。这一段还不是会话，不能发会话 Cookie——
/// 发了就等于第一步即登录成功，第二步形同虚设。</para>
/// <para>同一挑战最多试 <see cref="MaxAttempts"/> 次，用完须重新输入密码；
/// 身份验证器、邮箱码和恢复码输错同时计入账号失败次数；通行密钥失败只占用挑战次数。</para>
/// <para>有效期从签发那一刻算起，绝对、不滑动，输错与重发都不延长：到期时刻记在挑战里，重写只沿用剩余时长。
/// 到期以注入的时钟为准，缓存条目的过期只负责回收。</para>
/// </remarks>
internal sealed class TwoFactorChallengeStore(
    IDistributedCache cache,
    IUserRegistrationPolicyProvider registrationPolicy,
    IClock clock)
{
    /// <summary>不发邮箱验证码时挑战的有效期。</summary>
    public static readonly TimeSpan DefaultLifetime = TimeSpan.FromMinutes(5);

    /// <summary>单个挑战允许的错误次数。</summary>
    public const int MaxAttempts = 5;

    private const string KeyPrefix = "auth:2fa-login:";

    /// <param name="userId">第一步认出的用户。</param>
    /// <param name="tenantId">第一步所在的租户。</param>
    /// <param name="securityStamp">用户此刻的安全版本；第二步时不一致即作废。</param>
    /// <param name="firstStep">第一步是怎么通过的。</param>
    /// <param name="keepSignedIn">第一步选择的会话档位。</param>
    /// <param name="cancellationToken">取消令牌。</param>
    /// <returns>挑战引用与挑战记录。</returns>
    public async Task<(string Token, TwoFactorChallenge Challenge)> CreateAsync(
        Guid userId,
        Guid? tenantId,
        string securityStamp,
        SignInFirstStep firstStep,
        bool keepSignedIn,
        CancellationToken cancellationToken)
    {
        var token = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));
        return (token, await CreateAsync(token, userId, tenantId, securityStamp, firstStep, keepSignedIn, cancellationToken));
    }

    /// <summary>二次验证（step-up）的挑战引用：按会话推出，只在服务端使用，不交给浏览器。</summary>
    /// <remarks>会话已证明了是谁，第二步只需与会话绑定；同一会话同一时刻只有一个二次验证挑战。</remarks>
    public static string StepUpToken(Guid sessionId) => "step-up:" + sessionId.ToString("N");

    /// <summary>为已登录会话的二次验证新建挑战（覆盖同一会话之前的那个）。次数、有效期与登录第二步相同。</summary>
    public Task<TwoFactorChallenge> CreateStepUpAsync(
        Guid sessionId,
        Guid userId,
        Guid? tenantId,
        string securityStamp,
        CancellationToken cancellationToken) =>
        CreateAsync(StepUpToken(sessionId), userId, tenantId, securityStamp, new SignInFirstStep(false), false, cancellationToken);

    private async Task<TwoFactorChallenge> CreateAsync(
        string token,
        Guid userId,
        Guid? tenantId,
        string securityStamp,
        SignInFirstStep firstStep,
        bool keepSignedIn,
        CancellationToken cancellationToken)
    {
        var now = clock.Now;
        var challenge = new TwoFactorChallenge(
            userId, tenantId, securityStamp, now + await LifetimeAsync(cancellationToken), 0,
            FirstFactorViaEmail: firstStep.ViaEmail,
            ExternalConnectionId: firstStep.ExternalConnectionId,
            IssuedAt: now, KeepSignedIn: keepSignedIn);
        await SaveAsync(token, challenge, cancellationToken);
        return challenge;
    }

    /// <summary>取未过期的挑战；已过期或不存在时返回 null。</summary>
    public async Task<TwoFactorChallenge?> GetAsync(string token, CancellationToken cancellationToken)
    {
        var json = await cache.GetStringAsync(Key(token), cancellationToken);
        var challenge = json is null ? null : JsonSerializer.Deserialize<TwoFactorChallenge>(json);
        return challenge is not null && challenge.ExpiresAt > clock.Now ? challenge : null;
    }

    /// <summary>记一次输错；次数用完时作废挑战并返回 false。</summary>
    public async Task<bool> RecordFailureAsync(string token, TwoFactorChallenge challenge, CancellationToken cancellationToken)
    {
        var attempts = challenge.Attempts + 1;
        if (attempts >= MaxAttempts)
        {
            await RemoveAsync(token, cancellationToken);
            return false;
        }

        await SaveAsync(token, challenge with { Attempts = attempts, PasskeyState = null }, cancellationToken);
        return true;
    }

    /// <summary>记下这次第二步最近发出的邮箱验证码挑战；之前发的码随之不再被认。</summary>
    /// <remarks>沿用剩余有效期与已输错次数：重发不延长挑战，也不清零次数。</remarks>
    public Task AttachEmailChallengeAsync(
        string token,
        TwoFactorChallenge challenge,
        Guid emailChallengeId,
        CancellationToken cancellationToken) =>
        SaveAsync(token, challenge with { EmailChallengeId = emailChallengeId }, cancellationToken);

    /// <summary>记下这次第二步最近给出的通行密钥断言选项；之前给的随之不再被认。沿用剩余有效期与已输错次数。</summary>
    public Task AttachPasskeyStateAsync(string token, TwoFactorChallenge challenge, string state, CancellationToken cancellationToken) =>
        SaveAsync(token, challenge with { PasskeyState = state }, cancellationToken);

    /// <summary>作废挑战；不存在时什么也不做。</summary>
    public Task RemoveAsync(string token, CancellationToken cancellationToken) =>
        cache.RemoveAsync(Key(token), cancellationToken);

    // 邮件写明"N 分钟内有效"（N 为邮箱验证码有效期）：取 2N，留出首封码与一次重发的余地；
    // 每封新码都要有完整的 N 分钟，剩余不足 N 时不再新发（见 EmailChallengeStore.IssueTwoFactorSignInAsync）。
    // 按创建时的策略算定，之后调整策略不影响已有挑战。不发邮箱码的形态保持固定时长
    private async Task<TimeSpan> LifetimeAsync(CancellationToken cancellationToken) =>
        2 * TimeSpan.FromMinutes((await registrationPolicy.GetAsync(cancellationToken)).EmailCodeExpiryMinutes);

    // 按剩余时长写入：输错重写不延长有效期（此前每次重写都算满，5 次尝试把 5 分钟的挑战拉长到约 25 分钟）。
    // 用相对时长而不是绝对时刻：缓存按自己的系统时钟判断过期，与注入的时钟不必一致
    private async Task SaveAsync(string token, TwoFactorChallenge challenge, CancellationToken cancellationToken)
    {
        var remaining = challenge.ExpiresAt - clock.Now;
        if (remaining <= TimeSpan.Zero)
        {
            await RemoveAsync(token, cancellationToken);
            return;
        }

        await cache.SetStringAsync(
            Key(token),
            JsonSerializer.Serialize(challenge),
            new DistributedCacheEntryOptions { AbsoluteExpirationRelativeToNow = remaining },
            cancellationToken);
    }

    // 键里不放令牌原文：缓存是另一套存储，能读到键名的人不该因此拿到可用的令牌
    private static string Key(string token) =>
        KeyPrefix + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));

}

/// <summary>一个待完成的第二步。</summary>
/// <param name="UserId">第一步已认出的用户。</param>
/// <param name="TenantId">第一步所在的租户；第二步必须在同一租户下完成。</param>
/// <param name="SecurityStamp">签发时用户的安全版本；第二步时不一致说明凭据已变，挑战作废。</param>
/// <param name="ExpiresAt">到期时刻（UTC），自签发起算，输错不延长。</param>
/// <param name="Attempts">已输错的次数。</param>
/// <param name="EmailChallengeId">最近一次发出的邮箱验证码挑战；没发过为 null。</param>
/// <param name="FirstFactorViaEmail">第一步经邮箱通道得来；为真时第二步只认独立因子（见 <see cref="SignInFirstStep"/>）。</param>
/// <param name="ExternalConnectionId">第一步经外部登录时用到的连接；口令登录为 null。</param>
/// <param name="PasskeyState">最近一次给出的通行密钥断言选项的仪式状态；没给过为 null。</param>
/// <param name="IssuedAt">签发时刻（UTC，完整精度）；授权端点据此判断它是否晚于重新认证证明。</param>
/// <param name="KeepSignedIn">第一步选择的会话档位。</param>
internal sealed record TwoFactorChallenge(
    Guid UserId,
    Guid? TenantId,
    string SecurityStamp,
    DateTime ExpiresAt,
    int Attempts,
    Guid? EmailChallengeId = null,
    bool FirstFactorViaEmail = false,
    Guid? ExternalConnectionId = null,
    string? PasskeyState = null,
    DateTime IssuedAt = default,
    bool KeepSignedIn = false);
