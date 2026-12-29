import { DOCUMENT } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideFingerprint, lucideShieldCheck } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { lastValueFrom } from 'rxjs';

import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { FullPageNavigationService } from '../../../../core/routing/full-page-navigation-service';
import { ReturnUrlService } from '../../../../core/routing/return-url-service';
import { AuthService } from '../../../../core/services/auth-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import { SessionContextService } from '../../../../core/services/session-context-service';
import { passkeySupport } from '../../../../core/webauthn/webauthn';
import { PasskeyRegistrationOutputDto } from '../../dtos/account.dto';
import { injectPasskeyRegistration } from '../../utils/passkey-registration';
import { AuthShell } from '../auth-shell/auth-shell';
import { RecoveryCodes } from '../recovery-codes/recovery-codes';
import { TwoFactorSetup } from '../two-factor-setup/two-factor-setup';

/**
 * 组织要求两步验证而本人尚未启用时的设置页：受限会话调不了设置之外的接口，因此不进主布局；
 * 启用后同一个会话即不再受限，重建会话上下文后回到原目标（`returnUrl`），没有可接续的目标时按权限进入应用。
 *
 * 部署配了通行密钥、浏览器也支持时，首选"创建通行密钥"（一步完成、抗钓鱼，满足组织要求），
 * 也可以改用身份验证器；否则只给身份验证器的设置。两条路都在第一个独立因子时发下恢复码，先展示再离开。
 */
@Component({
  selector: 'app-two-factor-required',
  // prettier-ignore
  imports: [
    NgIcon,
    ...HlmAlertImports,
    HlmButton,
    HlmSpinner,
    AuthShell,
    ReauthenticateDialog,
    RecoveryCodes,
    TwoFactorSetup,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideFingerprint, lucideShieldCheck })],
  templateUrl: './two-factor-required.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TwoFactorRequired {
  private readonly authService = inject(AuthService);
  private readonly authorizationService = inject(AuthorizationService);
  private readonly sessionContext = inject(SessionContextService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly returnUrls = inject(ReturnUrlService);
  private readonly fullPage = inject(FullPageNavigationService);
  private readonly securityConfig = inject(SecurityConfigService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly transloco = inject(TranslocoService);

  /** 组织强制的受限会话（守卫进入前已重新读过当前用户）；否则是授权请求要求多因素而送来登记。 */
  protected readonly restricted = computed(
    () => this.authService.currentUser()?.twoFactorSetupRequired === true,
  );

  /** 启用成功后的恢复码；为 null 时还在设置那一步。 */
  protected readonly codes = signal<string[] | null>(null);

  /** 部署配了通行密钥的依赖方，浏览器也能用：首选创建通行密钥。 */
  protected readonly passkeyOffered = computed(
    () =>
      passkeySupport() === 'supported' && this.securityConfig.config()?.passkeysAvailable === true,
  );
  /** 本人改用身份验证器。 */
  protected readonly useAuthenticator = signal(false);
  protected readonly method = computed(() =>
    this.passkeyOffered() && !this.useAuthenticator() ? 'passkey' : 'authenticator',
  );

  protected readonly registration = injectPasskeyRegistration({
    text: (key) => this.text(key),
    registered: (result) => this.onPasskeyRegistered(result),
    failed: (error) => this.showError(error),
    awaitingGesture: () =>
      afterNextRender(() => this.document.getElementById('two-factor-required-passkey')?.focus(), {
        injector: this.injector,
      }),
  });

  /**
   * 登记途中只能重新登录时（跨过了有效期），登录后回到原目标而不是设置页本身：设置页地址会被回跳过滤掉，
   * 内层目标（例如授权请求）随之丢失。没有可接续的目标时用默认（当前页面），登录后由守卫按需送回这里。
   */
  protected get signInAgainReturnUrl(): string | undefined {
    return this.returnUrls.resolve(this.route.snapshot.queryParamMap.get('returnUrl')) ?? undefined;
  }

  constructor() {
    // 取当前部署是否配了通行密钥；取不到时按没配处理，只给身份验证器
    this.securityConfig.refresh();
  }

  /** 首选创建通行密钥：确认身份之后停在"创建"这一步，本人再点一次。 */
  protected createPasskey(): void {
    if (this.registration.awaitingGesture()) {
      this.registration.continue();
      return;
    }
    this.registration.start();
  }

  protected switchMethod(useAuthenticator: boolean): void {
    this.registration.cancel();
    this.useAuthenticator.set(useAuthenticator);
  }

  // 第一个独立因子一定带着恢复码；万一没有就直接继续，不展示一个空的恢复码页
  private onPasskeyRegistered(result: PasskeyRegistrationOutputDto): void {
    if (result.recoveryCodes.length > 0) {
      this.codes.set(result.recoveryCodes);
      return;
    }
    void this.continue();
  }

  /** 恢复码已保存：回授权端点时直接整页离开；否则刷新当前用户、权限与设置，再回到原目标或按权限进入应用。 */
  protected async continue(): Promise<void> {
    const returnUrl = this.route.snapshot.queryParamMap.get('returnUrl');
    // 回到授权端点是整页离开：服务端会重新校验会话是否仍受限，离开前不必刷新当前用户与会话上下文
    if (this.returnUrls.isServerPage(returnUrl)) {
      this.fullPage.replace(returnUrl);
      return;
    }
    try {
      await lastValueFrom(this.authService.loadUser());
      await this.sessionContext.enter(() =>
        this.returnUrls.navigate(returnUrl, () =>
          this.router.navigate([
            this.authorizationService.canAccessPlatform() ? '/platform' : '/workspace',
          ]),
        ),
      );
    } catch (error) {
      this.showError(error);
    }
  }

  private showError(error: unknown): void {
    toast.error(this.text('common.requestError'), { description: applicationErrorMessage(error) });
  }

  private text(key: string): string {
    return this.transloco.translate(key);
  }

  protected logout(): void {
    this.authService.logout();
  }
}
