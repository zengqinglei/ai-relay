using AiRelay.Api.Auth.Authorization;
using Leistd.Security.AspNetCore.Cookies;
using System.Text.Json;
using AiRelay.Api.Auth.Authentication;
using AiRelay.Api.Auth.Sessions;
using AiRelay.Application.Auth.AppServices;
using AiRelay.Application.Shared;
using AiRelay.Application.Auth.Dtos;
using AiRelay.Domain.Auth.Abstractions;
using AiRelay.Domain.Auth.Errors;
using Leistd.ExceptionHandling;
using Leistd.Lock.Abstractions;
using Leistd.MultiTenancy.Context;
using Leistd.Security.Claims;
using Leistd.Timing;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;

namespace AiRelay.Api.Controllers;

[Route("api/v1/auth/external")]
public sealed class ExternalAuthController(
    IExternalAuthAppService externalAuthAppService,
    IAuthenticationSchemeProvider schemes,
    IOptions<ClaimTypeOptions> claimTypes,
    ICurrentTenant currentTenant,
    ITicketStore ticketStore,
    IDistributedLock distributedLock,
    SessionCookieIssuer sessionCookieIssuer,
    RememberedDeviceCookie rememberedDeviceCookie,
    IClock clock) : BaseController
{
    [AllowAnonymous]
    [HttpGet("{provider}/challenge")]
    public Task<IActionResult> StartAsync(string provider, string? returnUrl = null, bool keepSignedIn = false)
        => StartCoreAsync(provider, "login", returnUrl, keepSignedIn);

    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpGet("{provider}/link/challenge")]
    public Task<IActionResult> StartLinkAsync(string provider) => StartCoreAsync(provider, "link", null, keepSignedIn: false);

    private async Task<IActionResult> StartCoreAsync(string provider, string intent, string? returnUrl, bool keepSignedIn)
    {
        provider = provider.ToLowerInvariant();
        var scheme = (await ExternalSchemesAsync()).SingleOrDefault(scheme =>
            scheme.Name == AuthenticationSchemeNames.ExternalProviderPrefix + provider);
        if (scheme is null)
            throw new BusinessException(ExternalAuthErrorCodes.ProviderNotConfigured, "The external provider is not configured.")
                .WithData("Provider", provider);
        if (returnUrl is not null && !Url.IsLocalUrl(returnUrl)) throw InvalidIntent();
        if (returnUrl is not null) returnUrl = Url.Content(returnUrl);
        var properties = new AuthenticationProperties
        {
            RedirectUri = $"/auth/external-callback/{provider}?intent={intent}",
            ExpiresUtc = new DateTimeOffset(DateTime.SpecifyKind(clock.Now, DateTimeKind.Utc)).AddMinutes(5)
        };
        properties.Items["external.returnUrl"] = returnUrl;
        properties.Items["external.keepSignedIn"] = keepSignedIn ? "true" : null;
        properties.Items["external.provider"] = provider;
        properties.Items["external.intent"] = intent;
        properties.Items["external.initiator"] = intent == "link" ? claimTypes.Value.FindUserId(User) : null;
        properties.Items["external.tenant"] = currentTenant.Id?.ToString();
        properties.Items["external.tenant.name"] = currentTenant.Name;
        return Challenge(properties, scheme.Name);
    }

    /// <summary>外部登录：签发会话，或（还要第二步时）只写待完成登录的临时 Cookie 并返回可用方式；附带受保护的站内回跳地址。</summary>
    [AllowAnonymous]
    [HttpPost("{provider}/complete")]
    public Task<SessionLoginOutputDto> CompleteAsync(string provider, CancellationToken cancellationToken) =>
        ConsumeTicketAsync(provider, "login", async (user, returnUrl, keepSignedIn, operationToken) =>
        {
            var result = await externalAuthAppService.AuthenticateExternalUserAsync(provider, user, operationToken,
                keepSignedIn, await rememberedDeviceCookie.ReadAsync(HttpContext));
            var session = await sessionCookieIssuer.CompleteLoginAsync(HttpContext, result, operationToken);
            return session with { ReturnUrl = returnUrl };
        }, cancellationToken);

    /// <summary>把外部账号绑定到当前用户，成功时为空响应。</summary>
    /// <remarks>
    /// 需要近期验证时（<c>Auth:RecentVerificationRequired</c> 等）拒绝且<b>不消费票据</b>：本人完成验证后重试同一请求即可。
    /// </remarks>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("{provider}/link/complete")]
    public async Task CompleteLinkAsync(string provider, CancellationToken cancellationToken)
    {
        await externalAuthAppService.EnsureLinkAllowedAsync(cancellationToken);
        await ConsumeTicketAsync(provider, "link", async (user, _, _, operationToken) =>
        {
            await externalAuthAppService.LinkCurrentUserAsync(provider, user, operationToken);
            return true;
        }, cancellationToken);
    }

    /// <summary>核对外部票据的提供商、意图、绑定发起者与租户，先一次消费票据，再在票据记录的租户作用域内执行账号政策。</summary>
    private async Task<TResult> ConsumeTicketAsync<TResult>(
        string provider,
        string intent,
        Func<ExternalUserInfo, string?, bool, CancellationToken, Task<TResult>> completeAsync,
        CancellationToken cancellationToken)
    {
        var ticket = await HttpContext.AuthenticateAsync(AuthenticationSchemeNames.ExternalCookie);
        if (!ticket.Succeeded || ticket.Properties is null) throw InvalidIntent();
        var items = ticket.Properties.Items;
        string? Read(string name) => items.TryGetValue(name, out var value) && !string.IsNullOrEmpty(value) ? value : null;
        if (Read("external.provider") != provider || Read("external.intent") != intent ||
            intent is not ("login" or "link") ||
            intent == "link" && (User.Identity?.IsAuthenticated != true ||
                Read("external.initiator") != claimTypes.Value.FindUserId(User) ||
                Read("external.tenant") != currentTenant.Id?.ToString())) throw InvalidIntent();
        var tenantId = Guid.TryParse(Read("external.tenant"), out var id) ? id : (Guid?)null;
        if (Read("external.tenant") is not null) throw InvalidIntent();
        var key = Read(DistributedTicketStore.TicketKeyProperty) ?? throw InvalidIntent();
        await using var handle = await distributedLock.TryLockAsync(key + ":complete", TimeSpan.FromSeconds(2), cancellationToken);
        if (handle is null || await ticketStore.RetrieveAsync(key) is null) throw InvalidIntent();
        // 一次消费发生在业务前：失败也不能重用这张外部票据。
        await ticketStore.RemoveAsync(key);
        await HttpContext.SignOutAsync(AuthenticationSchemeNames.ExternalCookie);
        using var operation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, handle.LockLost);
        using var tenantChange = currentTenant.Change(tenantId, Read("external.tenant.name"));
        var user = JsonSerializer.Deserialize<ExternalUserInfo>(items[ExternalAuthenticationExtensions.UserInfoKey]!) ?? throw InvalidIntent();
        return await completeAsync(user, Read("external.returnUrl"), Read("external.keepSignedIn") == "true", operation.Token);
    }

    /// <summary>登录页据此渲染入口；与 challenge、links 读同一份已登记的提供商目录。</summary>
    [AllowAnonymous]
    [HttpGet("providers")]
    public async Task<ExternalLoginProvidersOutputDto> GetProvidersAsync() =>
        new() { Providers = await ProviderNamesAsync() };

    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpGet("links")]
    public async Task<ExternalLoginsOutputDto> GetLinksAsync(CancellationToken cancellationToken) =>
        await externalAuthAppService.GetCurrentUserExternalLoginsAsync(await ProviderNamesAsync(), cancellationToken);

    private async Task<IEnumerable<AuthenticationScheme>> ExternalSchemesAsync() =>
        (await schemes.GetAllSchemesAsync()).Where(scheme =>
            scheme.Name.StartsWith(AuthenticationSchemeNames.ExternalProviderPrefix, StringComparison.Ordinal) &&
            typeof(IAuthenticationRequestHandler).IsAssignableFrom(scheme.HandlerType));

    private async Task<IReadOnlyList<string>> ProviderNamesAsync() =>
        (await ExternalSchemesAsync())
            .Select(scheme => scheme.Name[AuthenticationSchemeNames.ExternalProviderPrefix.Length..])
            .Order(StringComparer.Ordinal)
            .ToList();

    /// <summary>解绑一个外部账号；要求近期验证（不满足时验证后重发）。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpDelete("links/{id:guid}")]
    public Task UnlinkAsync(Guid id, CancellationToken cancellationToken) =>
        externalAuthAppService.UnlinkCurrentUserAsync(id, cancellationToken);

    private static BusinessException InvalidIntent() => new(ExternalAuthErrorCodes.InvalidState, "Invalid or expired external authentication intent.");
}
