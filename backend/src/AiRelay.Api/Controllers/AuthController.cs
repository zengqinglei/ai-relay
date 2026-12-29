using AiRelay.Api.Auth.Authorization;
using AiRelay.Application.Shared;
using AiRelay.Application.Auth.AppServices;
using AiRelay.Application.Auth.Dtos;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using AiRelay.Api.Auth.Sessions;
using AiRelay.Api.Auth.OpenIddict;
using AiRelay.Application.OpenApplications;
using System.Globalization;
using OpenIddict.Abstractions;

namespace AiRelay.Api.Controllers;

/// <summary>认证控制器。</summary>
[Route("api/v1/auth")]
public sealed class AuthController(
    IAuthAppService authService,
    ICaptchaAppService captchaAppService,
    IEmailVerificationAppService emailVerificationAppService,
    IPasswordResetAppService passwordResetAppService,
    IUserSessionAppService sessionAppService,
    ITwoFactorAppService twoFactorAppService,
    IPasskeyAppService passkeyAppService,
    SessionCookieIssuer sessionCookieIssuer,
    PendingSignInCookie pendingSignIn,
    RememberedDeviceCookie rememberedDeviceCookie) : BaseController
{
    /// <summary>账号密码登录。还要第二步时不下发会话，只写待完成登录的临时 Cookie 并返回可用方式。</summary>
    [AllowAnonymous]
    [HttpPost("session-login")]
    [IgnoreAntiforgeryToken]
    public async Task<SessionLoginOutputDto> SessionLoginAsync([FromBody] LoginInputDto input, CancellationToken cancellationToken)
    {
        var result = await authService.AuthenticateSessionAsync(input, cancellationToken, await rememberedDeviceCookie.ReadAsync(HttpContext));
        return await sessionCookieIssuer.CompleteLoginAsync(HttpContext, result, cancellationToken);
    }

    /// <summary>免口令登录：取断言选项与仪式凭据。</summary>
    [AllowAnonymous]
    [HttpPost("passkey-login/options")]
    [IgnoreAntiforgeryToken]
    public Task<PasskeyOptionsOutputDto> BeginPasskeySignInAsync(CancellationToken cancellationToken)
        => authService.BeginPasskeySignInAsync(cancellationToken);

    /// <summary>免口令登录：交回通行密钥断言，通过即签发会话（不再要求第二步）。</summary>
    [AllowAnonymous]
    [HttpPost("passkey-login")]
    [IgnoreAntiforgeryToken]
    public async Task PasskeySignInAsync([FromBody] PasskeySignInInputDto input, CancellationToken cancellationToken)
    {
        var principal = await authService.CompletePasskeySignInAsync(input, cancellationToken);
        await sessionCookieIssuer.SignInNewSessionAsync(HttpContext, principal, cancellationToken);
    }

    /// <summary>登录第二步的上下文（可用方式、默认方式、打码邮箱），凭待完成登录的临时 Cookie 读取。</summary>
    /// <remarks>第二步页刷新、或从授权端点接回时据此继续；没有有效的待完成登录时以 <c>Auth:TwoFactorChallengeExpired</c> 拒绝并删掉临时 Cookie。</remarks>
    [AllowAnonymous]
    [HttpGet("two-factor")]
    public Task<TwoFactorLoginOutputDto> GetTwoFactorLoginAsync(CancellationToken cancellationToken)
        => pendingSignIn.RunAsync(HttpContext, token => authService.GetTwoFactorLoginAsync(token, cancellationToken));

    /// <summary>登录第二步：取用通行密钥验证的断言选项（本人用通行密钥这种方式时）。</summary>
    [AllowAnonymous]
    [HttpPost("two-factor/passkey-options")]
    [IgnoreAntiforgeryToken]
    public Task<PasskeyOptionsOutputDto> BeginTwoFactorPasskeyAsync(CancellationToken cancellationToken)
        => pendingSignIn.RunAsync(HttpContext, token => authService.BeginTwoFactorPasskeyAsync(token, cancellationToken));

    /// <summary>登录第二步：提交其中一种方式的凭证（通行密钥、身份验证器、邮箱或恢复码）。</summary>
    /// <remarks>通过后先删临时 Cookie 再签发会话。</remarks>
    [AllowAnonymous]
    [HttpPost("two-factor")]
    [IgnoreAntiforgeryToken]
    public async Task TwoFactorLoginAsync([FromBody] TwoFactorLoginInputDto input, CancellationToken cancellationToken)
    {
        var result = await pendingSignIn.RunAsync(
            HttpContext, token => authService.CompleteTwoFactorLoginAsync(token, input, cancellationToken));
        await sessionCookieIssuer.SignInNewSessionAsync(HttpContext, result.Principal, cancellationToken);
        if (result.Device is not null)
            await rememberedDeviceCookie.SignInAsync(HttpContext, result.Device, result.RememberDeviceDays);
    }

    /// <summary>放弃待完成的登录（换账号、返回登录页）：作废挑战并删临时 Cookie。幂等。</summary>
    [AllowAnonymous]
    [HttpPost("two-factor/cancel")]
    [IgnoreAntiforgeryToken]
    public Task CancelTwoFactorLoginAsync(CancellationToken cancellationToken)
        => pendingSignIn.EndAsync(HttpContext, cancellationToken);

    /// <summary>登录第二步：把验证码发到本人的邮箱（本人用邮箱验证码这种方式时）。</summary>
    [AllowAnonymous]
    [HttpPost("two-factor/email-code")]
    [IgnoreAntiforgeryToken]
    public Task<TwoFactorEmailCodeOutputDto> SendTwoFactorEmailCodeAsync(CancellationToken cancellationToken)
        => pendingSignIn.RunAsync(HttpContext, token => authService.SendTwoFactorEmailCodeAsync(token, cancellationToken));

    /// <remarks>
    /// 允许匿名：登出是幂等的 Cookie 清理，不该要求先证明自己有效。挂 [Authorize(Policy = ApiPolicies.CurrentUser)] 时，
    /// 账号一旦被禁用或锁定，本人反而清不掉服务端 Cookie——登不出去。
    /// 未登录调用同样返回成功，不泄漏"这个会话存不存在"。
    /// </remarks>
    [AllowAnonymous]
    [AllowDuringTwoFactorSetup]
    [HttpPost("logout")]
    public async Task LogoutAsync(CancellationToken cancellationToken)
    {
        // 先结束服务端会话再删 Cookie：只删 Cookie 的话，被复制走的那份 Cookie 仍然有效。待完成的登录一并结束
        await sessionAppService.EndCurrentSessionAsync(cancellationToken);
        await HttpContext.SignOutAsync(AuthenticationSchemeNames.SessionCookie);
        await pendingSignIn.EndAsync(HttpContext, cancellationToken);
    }

    /// <summary>二次验证（step-up）：本人此刻能用的第二步方式。敏感操作要求近期验证（<c>Auth:RecentVerificationRequired</c>）、
    /// 或授权端点要求多因素而会话不满足时，页面据此开始。</summary>
    /// <remarks>方式与登录第二步一致；开着第二步却一种都用不了时按登录的原因拒绝。step-up 端点只认会话 Cookie：升级的是这枚 Cookie 的会话。</remarks>
    [Authorize(AuthenticationSchemes = AuthenticationSchemeNames.SessionCookie)]
    [HttpGet("step-up")]
    public Task<TwoFactorLoginOutputDto> GetStepUpAsync(CancellationToken cancellationToken)
        => authService.BeginStepUpAsync(cancellationToken);

    /// <summary>二次验证：取用通行密钥验证的断言选项。</summary>
    [Authorize(AuthenticationSchemes = AuthenticationSchemeNames.SessionCookie)]
    [HttpPost("step-up/passkey-options")]
    public Task<PasskeyOptionsOutputDto> BeginStepUpPasskeyAsync(CancellationToken cancellationToken)
        => authService.BeginStepUpPasskeyAsync(cancellationToken);

    /// <summary>二次验证：把验证码发到本人的邮箱。</summary>
    [Authorize(AuthenticationSchemes = AuthenticationSchemeNames.SessionCookie)]
    [HttpPost("step-up/email-code")]
    public Task<TwoFactorEmailCodeOutputDto> SendStepUpEmailCodeAsync(CancellationToken cancellationToken)
        => authService.SendStepUpEmailCodeAsync(cancellationToken);

    /// <summary>二次验证：提交一种第二因子，通过后当前会话就地升为多因素（认证时刻为此刻），重发原请求即可通过。</summary>
    /// <remarks>只接受第二因子，失败计入登录锁定，与登录第二步一致。</remarks>
    [Authorize(AuthenticationSchemes = AuthenticationSchemeNames.SessionCookie)]
    [HttpPost("step-up")]
    public async Task StepUpAsync([FromBody] TwoFactorLoginInputDto input, CancellationToken cancellationToken)
    {
        await authService.CompleteStepUpAsync(input, cancellationToken);
        await sessionCookieIssuer.UpgradeToMultiFactorAsync(HttpContext, authenticatedNow: true);
    }

    /// <summary>没有第二因子的本人用口令重新验证（<c>Auth:ReauthenticationRequired</c> 之后）：通过后认证时刻改为此刻，会话保持单因素。</summary>
    /// <remarks>只认会话 Cookie 的本人；口令错误计入登录锁定。有第二因子或没有本地口令时以 <c>Auth:ReauthenticationMethodUnavailable</c> 拒绝。</remarks>
    [Authorize(AuthenticationSchemes = AuthenticationSchemeNames.SessionCookie)]
    [HttpPost("me/reauthentication/password")]
    public async Task ReauthenticateWithPasswordAsync([FromBody] ReauthenticatePasswordInputDto input, CancellationToken cancellationToken)
    {
        await authService.ReauthenticateWithPasswordAsync(input, cancellationToken);
        await sessionCookieIssuer.RefreshAuthenticationTimeAsync(HttpContext);
    }

    /// <summary>读取授权请求失效后可返回的已登记应用首页。</summary>
    [AllowAnonymous]
    [HttpGet("interaction-application")]
    public async Task<InteractionApplicationOutputDto?> GetInteractionApplicationAsync(
        [FromQuery] string? clientId,
        [FromServices] IOpenIddictApplicationManager applications,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrEmpty(clientId) ||
            await applications.FindByClientIdAsync(clientId, cancellationToken) is not { } application ||
            OpenApplicationSettings.ReadHomeUrl(await applications.GetPropertiesAsync(application, cancellationToken)) is not { Length: > 0 } homeUrl)
        {
            return null;
        }

        var displayName = await applications.GetLocalizedDisplayNameAsync(application, CultureInfo.CurrentUICulture, cancellationToken) ?? clientId;
        return new InteractionApplicationOutputDto(displayName, homeUrl);
    }

    /// <summary>依赖方发起的退出需要确认时，确认页据此展示发起方并取得防伪令牌。</summary>
    /// <remarks>
    /// 只核对确认凭据与当前会话是否匹配，不结束会话；结束会话在 <c>/connect/logout</c> 的确认 POST 里完成。
    /// 允许匿名：会话已失效时返回无效，由页面提示重新发起，而不是跳去登录。
    /// </remarks>
    [AllowAnonymous]
    [HttpGet("logout-confirmation")]
    public async Task<LogoutConfirmationOutputDto> GetLogoutConfirmationAsync(
        [FromQuery(Name = "request_uri")] string? requestUri,
        [FromQuery] string? confirmation,
        [FromServices] ConnectInteractionProtector interactions,
        [FromServices] IAntiforgery antiforgery,
        [FromServices] IOpenIddictApplicationManager applications,
        CancellationToken cancellationToken)
    {
        var session = await HttpContext.AuthenticateAsync(AuthenticationSchemeNames.SessionCookie);
        if (!session.Succeeded || session.Principal is null ||
            interactions.BindLogout(requestUri, session.Principal) is not { } current ||
            interactions.ReadLogoutConfirmation(confirmation, current) is not { } binding)
        {
            return new LogoutConfirmationOutputDto { IsValid = false };
        }

        var application = binding.ClientId is null ? null : await applications.FindByClientIdAsync(binding.ClientId, cancellationToken);
        var tokens = antiforgery.GetAndStoreTokens(HttpContext);
        return new LogoutConfirmationOutputDto
        {
            IsValid = true,
            ApplicationName = application is null ? binding.ClientId
                : await applications.GetLocalizedDisplayNameAsync(application, cancellationToken) ?? binding.ClientId,
            AntiforgeryFieldName = tokens.FormFieldName,
            AntiforgeryToken = tokens.RequestToken
        };
    }

    [AllowAnonymous]
    [AllowDuringTwoFactorSetup]
    [HttpGet("security-config")]
    public Task<SecurityConfigOutputDto> GetSecurityConfigAsync(CancellationToken cancellationToken)
        => authService.GetSecurityConfigAsync(cancellationToken);

    [AllowAnonymous]
    [HttpGet("captcha")]
    public async Task<CaptchaOutputDto> GetCaptchaAsync(CancellationToken cancellationToken)
    {
        return await captchaAppService.GenerateCaptchaAsync(cancellationToken);
    }

    [AllowAnonymous]
    [HttpPost("send-email-code")]
    public async Task<EmailVerificationChallengeOutputDto> SendEmailCodeAsync(
        [FromBody] SendEmailCodeInputDto input,
        CancellationToken cancellationToken)
    {
        return await emailVerificationAppService.SendEmailCodeAsync(input, cancellationToken);
    }

    /// <summary>忘记口令：发送验证码。不论邮箱是否对应能找回的账号，响应都一样。</summary>
    [AllowAnonymous]
    [HttpPost("password-reset/send-code")]
    public async Task<EmailVerificationChallengeOutputDto> SendPasswordResetCodeAsync(
        [FromBody] SendEmailCodeInputDto input,
        CancellationToken cancellationToken)
    {
        return await passwordResetAppService.SendCodeAsync(input, cancellationToken);
    }

    /// <summary>忘记口令：凭验证码设置新口令，并退出该账号的全部会话。不签发新会话。</summary>
    [AllowAnonymous]
    [HttpPost("password-reset")]
    public async Task ResetPasswordAsync([FromBody] PasswordResetInputDto input, CancellationToken cancellationToken)
    {
        await passwordResetAppService.ResetAsync(input, cancellationToken);
    }

    /// <summary>用户注册。</summary>
    [AllowAnonymous]
    [HttpPost("register")]
    public async Task<UserOutputDto> RegisterAsync([FromBody] RegisterInputDto input, CancellationToken cancellationToken)
    {
        return await authService.RegisterAsync(input, cancellationToken);
    }


    /// <summary>获取当前用户信息。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [AllowDuringTwoFactorSetup]
    [HttpGet("me")]
    public async Task<UserOutputDto> GetCurrentUserAsync(CancellationToken cancellationToken)
    {
        return await authService.GetCurrentUserAsync(cancellationToken);
    }

    /// <summary>更新个人信息。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPut("me")]
    public async Task<UserOutputDto> UpdateCurrentUserAsync([FromBody] UpdateCurrentUserInputDto input, CancellationToken cancellationToken)
    {
        return await authService.UpdateCurrentUserAsync(input, cancellationToken);
    }

    /// <summary>设置或清除自己的头像（图片 data URL；为空即清除）。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPut("me/avatar")]
    public async Task<UserOutputDto> SetCurrentUserAvatarAsync([FromBody] SetAvatarInputDto input, CancellationToken cancellationToken)
    {
        return await authService.SetCurrentUserAvatarAsync(input, cancellationToken);
    }

    /// <summary>给自己当前的邮箱发验证码。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/email-verification")]
    public async Task<EmailVerificationChallengeOutputDto> SendCurrentUserEmailCodeAsync(CancellationToken cancellationToken)
    {
        return await authService.SendCurrentUserEmailCodeAsync(cancellationToken);
    }

    /// <summary>用验证码确认自己当前的邮箱。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/email-verification/confirm")]
    public async Task<UserOutputDto> ConfirmCurrentUserEmailAsync([FromBody] EmailVerificationInputDto input, CancellationToken cancellationToken)
    {
        return await authService.ConfirmCurrentUserEmailAsync(input, cancellationToken);
    }

    /// <summary>自己的登录设备（仍然有效的会话），当前设备在前。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpGet("me/sessions")]
    public Task<IReadOnlyList<UserSessionOutputDto>> GetCurrentUserSessionsAsync(CancellationToken cancellationToken)
        => sessionAppService.GetCurrentUserSessionsAsync(cancellationToken);

    /// <summary>让自己的某台设备退出登录。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpDelete("me/sessions/{id:guid}")]
    public Task RevokeCurrentUserSessionAsync(Guid id, CancellationToken cancellationToken)
        => sessionAppService.RevokeCurrentUserSessionAsync(id, cancellationToken);

    /// <summary>让除当前设备以外的全部设备退出登录。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/sessions/revoke-others")]
    public Task<int> RevokeOtherCurrentUserSessionsAsync(CancellationToken cancellationToken)
        => sessionAppService.RevokeOtherCurrentUserSessionsAsync(cancellationToken);

    /// <summary>自己的两步验证状态。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [AllowDuringTwoFactorSetup]
    [HttpGet("me/two-factor")]
    public Task<TwoFactorStatusOutputDto> GetTwoFactorStatusAsync(CancellationToken cancellationToken)
        => twoFactorAppService.GetStatusAsync(cancellationToken);

    /// <summary>开始设置两步验证：生成待确认的密钥；已启用时为换绑。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [AllowDuringTwoFactorSetup]
    [HttpPost("me/two-factor/setup")]
    public Task<TwoFactorSetupOutputDto> BeginTwoFactorSetupAsync(CancellationToken cancellationToken)
        => twoFactorAppService.BeginSetupAsync(cancellationToken);

    /// <summary>用新验证器上的验证码确认设置（首次启用或换绑），返回新的恢复码。</summary>
    /// <remarks>
    /// 受限会话（组织要求两步验证而此前未启用）启用成功后，下一个请求即不再受限。
    /// 本人刚出示了第二因子：当前会话就地升为多因素（Cookie 不变），由授权请求送来登记时回去即可签发多因素令牌。
    /// </remarks>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [AllowDuringTwoFactorSetup]
    [HttpPost("me/two-factor/enable")]
    public async Task<TwoFactorRecoveryCodesOutputDto> EnableTwoFactorAsync(
        [FromBody] EnableTwoFactorInputDto input,
        CancellationToken cancellationToken)
    {
        var codes = await twoFactorAppService.EnableAsync(input, cancellationToken);
        await sessionCookieIssuer.UpgradeToMultiFactorAsync(HttpContext, authenticatedNow: false);
        return codes;
    }

    /// <summary>停用两步验证（要求近期多因素）。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/two-factor/disable")]
    public Task DisableTwoFactorAsync(CancellationToken cancellationToken)
        => twoFactorAppService.DisableAsync(cancellationToken);

    /// <summary>重新生成恢复码（要求近期多因素）。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/two-factor/recovery-codes")]
    public Task<TwoFactorRecoveryCodesOutputDto> RegenerateRecoveryCodesAsync(CancellationToken cancellationToken)
        => twoFactorAppService.RegenerateRecoveryCodesAsync(cancellationToken);

    /// <summary>开始开启邮箱验证码：近期验证通过后把确认码发到当前邮箱。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/two-factor/email/setup")]
    public Task<EmailVerificationChallengeOutputDto> BeginEmailTwoFactorSetupAsync(CancellationToken cancellationToken)
        => twoFactorAppService.BeginEmailSetupAsync(cancellationToken);

    /// <summary>用发到邮箱的确认码开启邮箱验证码。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/two-factor/email/enable")]
    public Task EnableEmailTwoFactorAsync([FromBody] EmailVerificationInputDto input, CancellationToken cancellationToken)
        => twoFactorAppService.EnableEmailAsync(input, cancellationToken);

    /// <summary>关闭邮箱验证码。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/two-factor/email/disable")]
    public Task DisableEmailTwoFactorAsync(CancellationToken cancellationToken)
        => twoFactorAppService.DisableEmailAsync(cancellationToken);

    /// <summary>开始添加通行密钥：近期验证通过后返回交给浏览器的创建选项。</summary>
    /// <remarks>受限会话（组织要求两步验证而此前没有独立因子）也能添加，添加完即解除限制。</remarks>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [AllowDuringTwoFactorSetup]
    [HttpPost("me/two-factor/passkeys/options")]
    public Task<PasskeyOptionsOutputDto> BeginPasskeyRegistrationAsync(CancellationToken cancellationToken)
        => passkeyAppService.BeginRegistrationAsync(cancellationToken);

    /// <summary>完成添加通行密钥；它是第一个独立因子时一并返回新发的恢复码。当前会话就地升为多因素（同启用身份验证器）。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [AllowDuringTwoFactorSetup]
    [HttpPost("me/two-factor/passkeys")]
    public async Task<PasskeyRegistrationOutputDto> CompletePasskeyRegistrationAsync(
        [FromBody] CompletePasskeyRegistrationInputDto input,
        CancellationToken cancellationToken)
    {
        var result = await passkeyAppService.CompleteRegistrationAsync(input, cancellationToken);
        await sessionCookieIssuer.UpgradeToMultiFactorAsync(HttpContext, authenticatedNow: false);
        return result;
    }

    /// <summary>给通行密钥改名。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPut("me/two-factor/passkeys/{id:guid}/name")]
    public Task<PasskeyOutputDto> RenamePasskeyAsync(Guid id, [FromBody] RenamePasskeyInputDto input, CancellationToken cancellationToken)
        => passkeyAppService.RenameAsync(id, input, cancellationToken);

    /// <summary>删除通行密钥（要求近期多因素）。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/two-factor/passkeys/{id:guid}/remove")]
    public Task RemovePasskeyAsync(Guid id, CancellationToken cancellationToken)
        => passkeyAppService.RemoveAsync(id, cancellationToken);

    /// <summary>指定登录第二步的首选方式。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPut("me/two-factor/preferred-method")]
    public Task SetPreferredTwoFactorMethodAsync(
        [FromBody] SetPreferredTwoFactorMethodInputDto input,
        CancellationToken cancellationToken)
        => twoFactorAppService.SetPreferredMethodAsync(input, cancellationToken);

    /// <summary>修改密码（其他设备随之退出登录）。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("change-password")]
    public async Task ChangePasswordAsync([FromBody] ChangePasswordInputDto input, CancellationToken cancellationToken)
    {
        await authService.ChangePasswordAsync(input, cancellationToken);
    }

    /// <summary>给只经外部登录建立、没有口令的账号设置口令（其他设备随之退出登录）。</summary>
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    [HttpPost("me/password")]
    public Task SetPasswordAsync([FromBody] SetPasswordInputDto input, CancellationToken cancellationToken)
        => authService.SetPasswordAsync(input, cancellationToken);
}
