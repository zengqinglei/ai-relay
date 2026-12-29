using System.Globalization;
using System.Security.Claims;
using AiRelay.Application.Auth.AppServices;
using AiRelay.Application.Auth.Dtos;
using AiRelay.Application.Auth.SignIn;
using AiRelay.Application.Shared;
using Leistd.Security.AspNetCore.Cookies;
using Leistd.Timing;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Net.Http.Headers;
using Microsoft.AspNetCore.Authentication.Cookies;

namespace AiRelay.Api.Auth.Sessions;

/// <summary>下发本地会话 Cookie：账号密码登录、第二步验证与外部登录共用同一条签发路径。</summary>
/// <remarks>
/// 新登录先结束当前请求带来的旧会话与待完成登录再签发，避免同一浏览器上旧会话的 Cookie 继续有效；
/// 第一步要求第二步验证时只写临时 Cookie（见 <see cref="PendingSignInCookie"/>），不签发任何会话。
/// </remarks>
public sealed class SessionCookieIssuer(
    IUserSessionAppService sessionAppService,
    PendingSignInCookie pendingSignIn,
    ITicketStore ticketStore,
    IClock clock)
{
    // OIDC 标准声明名，与会话签发时写入的一致
    private const string AuthenticationTimeClaimType = "auth_time";

    /// <summary>按第一步的结果下发最终会话，或签入待完成登录并返回第二步的可用方式。</summary>
    public async Task<SessionLoginOutputDto> CompleteLoginAsync(
        HttpContext httpContext,
        SessionLoginResult result,
        CancellationToken cancellationToken)
    {
        if (result.TwoFactor is { } prompt)
        {
            await pendingSignIn.SignInAsync(httpContext, prompt, cancellationToken);
            return new SessionLoginOutputDto
            {
                RequiresTwoFactor = true,
                TwoFactorMethods = prompt.Methods,
                DefaultTwoFactorMethod = prompt.DefaultMethod,
                MaskedEmail = prompt.MaskedEmail
            };
        }

        await SignInNewSessionAsync(httpContext, result.Principal!, cancellationToken);
        return new SessionLoginOutputDto();
    }

    /// <summary>结束当前会话与待完成登录后以新主体签发会话（新的一次登录）。</summary>
    /// <remarks>先签出临时方案再签发会话，与官方 <c>SignInManager.DoTwoFactorSignInAsync</c> 的顺序相同。</remarks>
    public async Task SignInNewSessionAsync(
        HttpContext httpContext,
        ClaimsPrincipal principal,
        CancellationToken cancellationToken)
    {
        await sessionAppService.EndCurrentSessionAsync(cancellationToken);
        await pendingSignIn.EndAsync(httpContext, cancellationToken);
        await ReissueAsync(httpContext, principal);
    }

    /// <summary>本人刚出示了第二因子：当前会话就地升为多因素（写入 <c>amr=mfa</c>）。</summary>
    /// <remarks>
    /// 直接改写服务端票据而不重新签入：浏览器手里的 Cookie 照旧有效，同时在途的请求不会因引用换版而掉线；
    /// 会话期限不变（按会话行，见签入事件）。请求不是凭会话 Cookie 认证的（带 Authorization 头时走 Bearer）时什么也不做。
    /// </remarks>
    /// <param name="httpContext">当前请求。</param>
    /// <param name="authenticatedNow">
    /// 这次出示的是一次认证（二次验证通过）：认证时刻同时改为此刻。登记新因子（启用身份验证器、登记通行密钥）只证明持有它，
    /// 不改认证时刻：近期认证与 OIDC <c>max_age</c> 仍按登录的那一刻判定。
    /// </param>
    public Task UpgradeToMultiFactorAsync(HttpContext httpContext, bool authenticatedNow) =>
        RenewTicketAsync(httpContext, identity =>
        {
            if (!identity.HasClaim(MultiFactorClaims.AuthenticationMethodsClaimType, MultiFactorClaims.MultiFactorMethod))
                identity.AddClaim(MultiFactorClaims.Create());
            if (authenticatedNow)
                SetAuthenticatedNow(identity);
        });

    /// <summary>没有第二因子的本人用口令重新验证过：认证时刻改为此刻，并去掉可能残留的多因素标记（例如删掉了最后一把通行密钥），保持单因素语义。</summary>
    /// <remarks>与 <see cref="UpgradeToMultiFactorAsync"/> 同样直接改写服务端票据；不是凭会话 Cookie 认证的请求什么也不做。</remarks>
    public Task RefreshAuthenticationTimeAsync(HttpContext httpContext) =>
        RenewTicketAsync(httpContext, identity =>
        {
            foreach (var claim in identity.FindAll(MultiFactorClaims.AuthenticationMethodsClaimType)
                         .Where(claim => claim.Value == MultiFactorClaims.MultiFactorMethod).ToArray())
                identity.RemoveClaim(claim);
            SetAuthenticatedNow(identity);
        });

    private async Task RenewTicketAsync(HttpContext httpContext, Action<ClaimsIdentity> change)
    {
        // 带 Authorization 头的请求由 Bearer 认证（见智能方案），出示凭证的不是这枚 Cookie 的主人
        if (httpContext.Request.Headers.ContainsKey(HeaderNames.Authorization)) return;
        var result = await httpContext.AuthenticateAsync(AuthenticationSchemeNames.SessionCookie);
        if (!result.Succeeded ||
            !result.Properties.Items.TryGetValue(DistributedTicketStore.TicketKeyProperty, out var key) || key is null)
            return;

        change((ClaimsIdentity)result.Principal.Identity!);
        await ticketStore.RenewAsync(key, new AuthenticationTicket(result.Principal, result.Properties,
            AuthenticationSchemeNames.SessionCookie), httpContext.RequestAborted);
    }

    private void SetAuthenticatedNow(ClaimsIdentity identity)
    {
        foreach (var claim in identity.FindAll(AuthenticationTimeClaimType).ToArray())
            identity.RemoveClaim(claim);
        var now = new DateTimeOffset(DateTime.SpecifyKind(clock.Now, DateTimeKind.Utc)).ToUnixTimeSeconds();
        identity.AddClaim(new Claim(AuthenticationTimeClaimType,
            now.ToString(CultureInfo.InvariantCulture), ClaimValueTypes.Integer64));
    }

    /// <summary>在同一服务端会话上换发 Cookie（主体变化，如结束模拟）。</summary>
    public Task ReissueAsync(HttpContext httpContext, ClaimsPrincipal principal) =>
        httpContext.SignInAsync(AuthenticationSchemeNames.SessionCookie, principal,
            new AuthenticationProperties { IsPersistent = true });
}
