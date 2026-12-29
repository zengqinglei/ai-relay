using AiRelay.Api.Auth.Authentication;
using Leistd.Security.AspNetCore;
using AiRelay.Api.Options;
using AiRelay.Application.Shared;
using AiRelay.Infrastructure;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.Extensions.Options;

namespace AiRelay.Api.Auth;

/// <summary>认证方案的注册入口：按服务形态组装会话 Cookie、Bearer 与外部登录。</summary>
public static class AuthenticationExtensions
{
    /// <summary>注册本服务形态的认证方案、浏览器会话的服务端票据与会话 Cookie 选项。</summary>
    public static WebApplicationBuilder AddAiRelayAuthentication(this WebApplicationBuilder builder)
    {
        AddBrowserSession(builder);
        builder.Services.AddExternalAuthentication();
        builder.AddLocalSessionAuthentication();
        return builder;
    }

    // 浏览器只持有会话引用，票据（含 OAuth 令牌）经 Data Protection 保护后留在分布式缓存
    private static void AddBrowserSession(WebApplicationBuilder builder)
    {
        builder.Services.AddAiRelayDataProtection(builder.Configuration, builder.Environment);
        builder.Services.AddDistributedTicketStore(AuthenticationSchemeNames.SessionCookie,
            options => options.KeyPrefix = "auth-ticket:");
        builder.Services.AddOptions<SessionCookieOptions>()
            .BindConfiguration(SessionCookieOptions.SectionName)
            .ValidateOnStart();
        builder.Services.AddOptions<CookieAuthenticationOptions>(AuthenticationSchemeNames.SessionCookie)
            .Configure<IOptions<SessionCookieOptions>>((cookie, sessionCookie) =>
            {
                cookie.SlidingExpiration = false;
                // 默认 Lax；放宽前先看部署文档的 SameSite 说明（协议端点的跨站进入不需要放宽）。
                // 只作用于应用会话 Cookie，不覆盖协议 correlation/nonce Cookie
                cookie.Cookie.SameSite = sessionCookie.Value.SameSite ?? SameSiteMode.Lax;
            });
    }
}
