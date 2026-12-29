using AiRelay.Application.Auth.Dtos;
using Leistd.Ddd.Application.Contracts.AppServices;
using AiRelay.Application.Auth.SignIn;
using AiRelay.Domain.Auth.Abstractions;

namespace AiRelay.Application.Auth.AppServices;

/// <summary>外部身份验证服务接口。</summary>
public interface IExternalAuthAppService : IAppService
{
    /// <summary>处理外部登录回调：直接得到会话主体，或（已启用两步验证时）得到待完成的登录与可用方式。</summary>
    Task<SessionLoginResult> AuthenticateExternalUserAsync(
        string provider,
        ExternalUserInfo externalUserInfo,
        CancellationToken cancellationToken = default,
        bool keepSignedIn = false,
        RememberedDevice? rememberedDevice = null);

    /// <summary>本人的外部账号绑定情况。</summary>
    Task<ExternalLoginsOutputDto> GetCurrentUserExternalLoginsAsync(IEnumerable<string> availableProviders, CancellationToken cancellationToken = default);

    /// <summary>确认当前会话可以绑定外部账号：近期验证（不受开关影响，见 <c>IReauthenticationGuard.EnsureRecentAsync</c>）。</summary>
    /// <remarks>
    /// 绑定回调在消费外部票据之前调用：不满足时票据还在，本人完成验证后用同一张票据重试即可，不必再走一遍外部授权。
    /// </remarks>
    Task EnsureLinkAllowedAsync(CancellationToken cancellationToken = default);

    /// <summary>把外部身份绑定到当前用户；该外部账号已绑在别人名下时拒绝。</summary>
    /// <remarks>调用方必须先经 <see cref="EnsureLinkAllowedAsync"/> 确认近期认证，再消费外部票据、调用本方法。</remarks>
    Task LinkCurrentUserAsync(
        string provider,
        ExternalUserInfo externalUserInfo,
        CancellationToken cancellationToken = default);

    /// <summary>解绑当前用户的一个外部账号；必须还剩一种登录方式，删除之前要求近期验证。</summary>
    /// <param name="id">绑定 Id；不存在或不属于本人时静默成功。</param>
    /// <param name="cancellationToken">取消令牌。</param>
    Task UnlinkCurrentUserAsync(Guid id, CancellationToken cancellationToken = default);
}
