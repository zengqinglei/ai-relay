import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

// prettier-ignore
import {
  PasskeyOptionsOutputDto,
  PasskeyOutputDto,
  TwoFactorEmailCodeOutputDto,
  TwoFactorLoginInputDto,
  TwoFactorLoginOutputDto,
  TwoFactorStatusOutputDto,
  UserSessionOutputDto,
} from '../../../shared/dtos/account-security.dto';
// prettier-ignore
import {
  SessionLoginOutputDto,
  TwoFactorMethod,
  UserOutputDto,
} from '../../../shared/dtos/auth.dto';
import {
  ChangePasswordInputDto,
  ExternalLoginProvidersOutputDto,
  ExternalLoginsOutputDto,
  SetPasswordInputDto,
  RegisterInputDto,
  SetAvatarInputDto,
  UpdateCurrentUserInputDto,
  EmailVerificationInputDto,
  CaptchaOutputDto,
  SendEmailCodeInputDto,
  EmailVerificationChallengeOutputDto,
  ResetPasswordInputDto,
  CompletePasskeyRegistrationInputDto,
  PasskeyRegistrationOutputDto,
  PasskeySignInInputDto,
  TwoFactorRecoveryCodesOutputDto,
  TwoFactorSetupOutputDto,
  InteractionApplicationOutputDto,
  LogoutConfirmationOutputDto,
} from '../dtos/account.dto';

@Injectable({ providedIn: 'root' })
export class AccountService {
  private http = inject(HttpClient);

  /** 授权请求失效后可返回的应用首页，由 Identity 查登记信息。 */
  getInteractionApplication(clientId: string): Observable<InteractionApplicationOutputDto | null> {
    return this.http.get<InteractionApplicationOutputDto | null>(
      '/api/v1/auth/interaction-application',
      { params: { clientId } },
    );
  }

  /** 依赖方发起的退出需要确认时，核对确认凭据并取得确认表单的防伪令牌。 */
  getLogoutConfirmation(
    requestUri: string,
    confirmation: string,
  ): Observable<LogoutConfirmationOutputDto> {
    return this.http.get<LogoutConfirmationOutputDto>('/api/v1/auth/logout-confirmation', {
      params: { request_uri: requestUri, confirmation },
    });
  }

  getCaptcha(): Observable<CaptchaOutputDto> {
    return this.http.get<CaptchaOutputDto>('/api/v1/auth/captcha');
  }

  sendEmailCode(data: SendEmailCodeInputDto): Observable<EmailVerificationChallengeOutputDto> {
    return this.http.post<EmailVerificationChallengeOutputDto>(
      '/api/v1/auth/send-email-code',
      data,
    );
  }

  /** 忘记密码发码：不论邮箱是否对应账号，响应都一样。 */
  sendPasswordResetCode(
    data: SendEmailCodeInputDto,
  ): Observable<EmailVerificationChallengeOutputDto> {
    return this.http.post<EmailVerificationChallengeOutputDto>(
      '/api/v1/auth/password-reset/send-code',
      data,
    );
  }

  resetPassword(data: ResetPasswordInputDto): Observable<void> {
    return this.http.post('/api/v1/auth/password-reset', data).pipe(map(() => undefined));
  }

  register(data: RegisterInputDto): Observable<void> {
    return this.http.post('/api/v1/auth/register', data).pipe(map(() => undefined));
  }

  /** 更新自己的资料，返回服务端保存后的资料；写回当前用户由调用方负责。 */
  updateCurrentUser(data: UpdateCurrentUserInputDto): Observable<UserOutputDto> {
    return this.http.put<UserOutputDto>('/api/v1/auth/me', data);
  }

  /** 设置或清除自己的头像，返回的资料里头像地址带新的版本号；写回当前用户由调用方负责。 */
  setAvatar(data: SetAvatarInputDto): Observable<UserOutputDto> {
    return this.http.put<UserOutputDto>('/api/v1/auth/me/avatar', data);
  }

  sendCurrentEmailCode(): Observable<EmailVerificationChallengeOutputDto> {
    return this.http.post<EmailVerificationChallengeOutputDto>(
      '/api/v1/auth/me/email-verification',
      {},
    );
  }

  /** 用验证码确认自己当前的邮箱，返回确认后的资料；写回当前用户由调用方负责。 */
  confirmCurrentEmail(data: EmailVerificationInputDto): Observable<UserOutputDto> {
    return this.http.post<UserOutputDto>('/api/v1/auth/me/email-verification/confirm', data);
  }

  changePassword(data: ChangePasswordInputDto): Observable<void> {
    return this.http.post('/api/v1/auth/change-password', data).pipe(map(() => undefined));
  }

  /** 没有本地口令的账号设置第一个口令；写回当前用户与外部绑定列表由调用方负责。 */
  setPassword(data: SetPasswordInputDto): Observable<void> {
    return this.http.post('/api/v1/auth/me/password', data).pipe(map(() => undefined));
  }

  /**
   * 登录第二步的上下文（可用方式、默认方式、打码邮箱），凭待完成登录的临时 Cookie 读取；
   * 没有待完成的登录时以 `Auth:TwoFactorChallengeExpired` 拒绝。
   */
  getTwoFactorLogin(): Observable<TwoFactorLoginOutputDto> {
    return this.http.get<TwoFactorLoginOutputDto>('/api/v1/auth/two-factor');
  }

  /** 登录第二步：提交其中一种方式的码，通过后下发会话。 */
  completeTwoFactorLogin(data: TwoFactorLoginInputDto): Observable<void> {
    return this.http.post('/api/v1/auth/two-factor', data).pipe(map(() => undefined));
  }

  /** 放弃待完成的登录（返回登录页、换账号）：服务端作废挑战并删临时 Cookie。幂等。 */
  cancelTwoFactorLogin(): Observable<void> {
    return this.http.post('/api/v1/auth/two-factor/cancel', {}).pipe(map(() => undefined));
  }

  /** 登录第二步：取用通行密钥验证的断言选项；每取一次换一份，之前给的随之不再被认。 */
  beginTwoFactorPasskey(): Observable<PasskeyOptionsOutputDto> {
    return this.http.post<PasskeyOptionsOutputDto>('/api/v1/auth/two-factor/passkey-options', {});
  }

  /** 免口令登录：取断言选项与仪式凭据；部署没配通行密钥时以 `Auth:PasskeyUnavailable` 拒绝。 */
  beginPasskeySignIn(): Observable<PasskeyOptionsOutputDto> {
    return this.http.post<PasskeyOptionsOutputDto>('/api/v1/auth/passkey-login/options', {});
  }

  /** 免口令登录：交回断言，通过即下发会话（不再要求第二步）。 */
  completePasskeySignIn(data: PasskeySignInInputDto): Observable<void> {
    return this.http.post('/api/v1/auth/passkey-login', data).pipe(map(() => undefined));
  }

  /** 登录第二步：把验证码发到本人的邮箱。 */
  sendTwoFactorEmailCode(): Observable<TwoFactorEmailCodeOutputDto> {
    return this.http.post<TwoFactorEmailCodeOutputDto>('/api/v1/auth/two-factor/email-code', {});
  }

  getTwoFactorStatus(): Observable<TwoFactorStatusOutputDto> {
    return this.http.get<TwoFactorStatusOutputDto>('/api/v1/auth/me/two-factor');
  }

  /**
   * 开始设置：生成待确认的密钥（几分钟内有效）；已启用时是换绑。会话不满足近期验证时服务端要求确认身份
   * （登记第一个因子只看认证时刻，换绑要求近期多因素）。
   */
  beginTwoFactorSetup(): Observable<TwoFactorSetupOutputDto> {
    return this.http.post<TwoFactorSetupOutputDto>('/api/v1/auth/me/two-factor/setup', {});
  }

  /** 用新验证器上的验证码确认这一次设置（首次启用或换绑），返回一次性展示的恢复码。 */
  enableTwoFactor(setupId: string, code: string): Observable<TwoFactorRecoveryCodesOutputDto> {
    return this.http.post<TwoFactorRecoveryCodesOutputDto>('/api/v1/auth/me/two-factor/enable', {
      setupId,
      code,
    });
  }

  /** 停用身份验证器；要求近期多因素验证。 */
  disableTwoFactor(): Observable<void> {
    return this.http.post('/api/v1/auth/me/two-factor/disable', {}).pipe(map(() => undefined));
  }

  /** 重新生成恢复码，旧的一组随即作废；要求近期多因素验证。 */
  regenerateRecoveryCodes(): Observable<TwoFactorRecoveryCodesOutputDto> {
    return this.http.post<TwoFactorRecoveryCodesOutputDto>(
      '/api/v1/auth/me/two-factor/recovery-codes',
      {},
    );
  }

  /** 开始添加通行密钥：返回交给浏览器的创建选项；会话不满足近期验证时服务端要求确认身份。 */
  beginPasskeyRegistration(): Observable<PasskeyOptionsOutputDto> {
    return this.http.post<PasskeyOptionsOutputDto>(
      '/api/v1/auth/me/two-factor/passkeys/options',
      {},
    );
  }

  /** 完成添加；它是第一个独立因子时一并返回一次性展示的恢复码。 */
  completePasskeyRegistration(
    data: CompletePasskeyRegistrationInputDto,
  ): Observable<PasskeyRegistrationOutputDto> {
    return this.http.post<PasskeyRegistrationOutputDto>(
      '/api/v1/auth/me/two-factor/passkeys',
      data,
    );
  }

  renamePasskey(id: string, name: string): Observable<PasskeyOutputDto> {
    return this.http.put<PasskeyOutputDto>(`/api/v1/auth/me/two-factor/passkeys/${id}/name`, {
      name,
    });
  }

  /** 删除通行密钥；要求近期多因素验证。 */
  removePasskey(id: string): Observable<void> {
    return this.http
      .post(`/api/v1/auth/me/two-factor/passkeys/${id}/remove`, {})
      .pipe(map(() => undefined));
  }

  /** 指定登录第二步的首选方式。 */
  setPreferredTwoFactorMethod(method: TwoFactorMethod): Observable<void> {
    return this.http
      .put('/api/v1/auth/me/two-factor/preferred-method', { method })
      .pipe(map(() => undefined));
  }

  /** 开始开启邮箱验证码：把确认码发到当前邮箱；会话不满足近期验证时服务端要求确认身份。 */
  beginEmailTwoFactorSetup(): Observable<EmailVerificationChallengeOutputDto> {
    return this.http.post<EmailVerificationChallengeOutputDto>(
      '/api/v1/auth/me/two-factor/email/setup',
      {},
    );
  }

  /** 用发到邮箱的确认码开启邮箱验证码。 */
  enableEmailTwoFactor(data: EmailVerificationInputDto): Observable<void> {
    return this.http
      .post('/api/v1/auth/me/two-factor/email/enable', data)
      .pipe(map(() => undefined));
  }

  /** 关闭邮箱验证码；要求近期多因素验证。 */
  disableEmailTwoFactor(): Observable<void> {
    return this.http
      .post('/api/v1/auth/me/two-factor/email/disable', {})
      .pipe(map(() => undefined));
  }

  /** 自己仍然有效的登录会话，当前设备在前。 */
  getSessions(): Observable<UserSessionOutputDto[]> {
    return this.http.get<UserSessionOutputDto[]>('/api/v1/auth/me/sessions');
  }

  revokeSession(id: string): Observable<void> {
    return this.http.delete(`/api/v1/auth/me/sessions/${id}`).pipe(map(() => undefined));
  }

  /** 让除当前设备以外的全部设备退出登录，返回退出的个数。 */
  revokeOtherSessions(): Observable<number> {
    return this.http.post<number>('/api/v1/auth/me/sessions/revoke-others', {});
  }

  /** 部署已配置的外部登录提供商；登录页据此决定显示哪些入口。 */
  getExternalLoginProviders(): Observable<ExternalLoginProvidersOutputDto> {
    return this.http.get<ExternalLoginProvidersOutputDto>('/api/v1/auth/external/providers');
  }

  getExternalLogins(): Observable<ExternalLoginsOutputDto> {
    return this.http.get<ExternalLoginsOutputDto>('/api/v1/auth/external/links');
  }

  /** "绑定外部账号"的授权地址（与登录用的互不通用）。 */
  getExternalLinkUrl(provider: string): string {
    return `/api/v1/auth/external/${encodeURIComponent(provider)}/link/challenge`;
  }

  /**
   * 外部授权回来后完成绑定。会话不满足近期验证时服务端要求确认身份且不消费票据，验证后重发同一个请求即可。
   */
  linkExternalLogin(provider: string): Observable<void> {
    return this.http
      .post(`/api/v1/auth/external/${provider}/link/complete`, {})
      .pipe(map(() => undefined));
  }

  /** 解绑；要求近期验证。 */
  unlinkExternalLogin(id: string): Observable<void> {
    return this.http.delete(`/api/v1/auth/external/links/${id}`).pipe(map(() => undefined));
  }

  getExternalLoginUrl(
    provider: 'github' | 'google',
    returnUrl?: string | null,
    keepSignedIn = false,
  ): string {
    const query = new URLSearchParams();
    if (returnUrl) query.set('returnUrl', returnUrl);
    if (keepSignedIn) query.set('keepSignedIn', 'true');
    return `/api/v1/auth/external/${provider}/challenge${query.size ? `?${query}` : ''}`;
  }

  /** 外部登录回调；还要第二步时不下发会话，只写待完成登录的临时 Cookie 并返回可用方式。 */
  externalLoginCallback(provider: string): Observable<SessionLoginOutputDto> {
    return this.http.post<SessionLoginOutputDto>(`/api/v1/auth/external/${provider}/complete`, {});
  }
}
