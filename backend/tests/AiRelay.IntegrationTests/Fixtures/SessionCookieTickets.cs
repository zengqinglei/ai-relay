using System.Security.Claims;
using AiRelay.Application.Shared;
using Leistd.Security.AspNetCore.Cookies;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace AiRelay.IntegrationTests.Fixtures;

/// <summary>读写会话 Cookie 背后的服务端票据：用例据此读出会话声明，或改写声明（例如拨旧认证时刻）铺设前置状态。</summary>
/// <remarks>改写经票据存储原地续存：同一个 Cookie 值随之带上新声明，与服务端换发会话时一样。</remarks>
internal static class SessionCookieTickets
{
    /// <summary>读出 Cookie（<c>name=value</c>，可带属性）对应的票据。</summary>
    public static AuthenticationTicket Read(WebApplicationFactory<Program> host, string cookie)
    {
        var options = Options(host);
        var value = cookie.Split(';')[0].Split('=', 2)[1];
        var reference = options.TicketDataFormat.Unprotect(value)!;
        return options.SessionStore!.RetrieveAsync(
            reference.Principal.FindFirst("Microsoft.AspNetCore.Authentication.Cookies-SessionId")!.Value).GetAwaiter().GetResult()!;
    }

    /// <summary>把票据写回存储，返回引用它的 Cookie（<c>name=value</c>）。</summary>
    public static string Write(WebApplicationFactory<Program> host, AuthenticationTicket ticket)
    {
        var options = Options(host);
        var key = ticket.Properties.Items[DistributedTicketStore.TicketKeyProperty]!;
        options.SessionStore!.RenewAsync(key, ticket).GetAwaiter().GetResult();
        var reference = new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim("Microsoft.AspNetCore.Authentication.Cookies-SessionId", key)], AuthenticationSchemeNames.SessionCookie)),
            ticket.Properties, AuthenticationSchemeNames.SessionCookie);
        return options.Cookie.Name + "=" + options.TicketDataFormat.Protect(reference);
    }

    /// <summary>改写会话主体的声明并写回，返回引用它的 Cookie。</summary>
    public static string Change(WebApplicationFactory<Program> host, string cookie, Action<ClaimsIdentity> change)
    {
        var ticket = Read(host, cookie);
        change((ClaimsIdentity)ticket.Principal.Identity!);
        return Write(host, ticket);
    }

    /// <summary>把会话的认证时刻改成 <paramref name="authenticatedAt"/>。</summary>
    public static void SetAuthenticationTime(ClaimsIdentity identity, DateTimeOffset authenticatedAt)
    {
        foreach (var claim in identity.FindAll("auth_time").ToArray()) identity.RemoveClaim(claim);
        identity.AddClaim(new Claim("auth_time", authenticatedAt.ToUnixTimeSeconds().ToString(), ClaimValueTypes.Integer64));
    }

    private static CookieAuthenticationOptions Options(WebApplicationFactory<Program> host) =>
        host.Services.GetRequiredService<IOptionsMonitor<CookieAuthenticationOptions>>().Get(AuthenticationSchemeNames.SessionCookie);
}
