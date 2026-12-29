import {
  viewChild,
  ElementRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  OnInit,
  signal,
  untracked,
} from '@angular/core';
import { form, minLength, maxLength, required, FormField } from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideBuilding2,
  lucideCircleAlert,
  lucideFingerprint,
  lucideInfo,
  lucideEye,
  lucideEyeOff,
} from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckbox } from '@spartan-ng/helm/checkbox';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import {
  HlmInputGroup,
  HlmInputGroupInput,
  HlmInputGroupButton,
} from '@spartan-ng/helm/input-group';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { lastValueFrom } from 'rxjs';

import { API_ERROR_CODES } from '../../../../core/errors/api-error-codes';
import {
  ApplicationHttpError,
  applicationErrorMessage,
} from '../../../../core/errors/application-http-error';
import { PREVIEW_ACCOUNT } from '../../../../core/mock/preview-account';
import { ReturnUrlService } from '../../../../core/routing/return-url-service';
import { AuthService } from '../../../../core/services/auth-service';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import { SessionContextService } from '../../../../core/services/session-context-service';
import { injectFormSubmission } from '../../../../core/validation/form-submission';
import { PASSWORD_MAX_LENGTH } from '../../../../core/validation/password-rule';
import {
  getPasskey,
  isConditionalMediationAvailable,
  passkeySupport,
} from '../../../../core/webauthn/webauthn';
import {
  classifyWebAuthnError,
  isWebAuthnError,
  WebAuthnFailure,
} from '../../../../core/webauthn/webauthn-error';
import { ImeGuard } from '../../../../shared/directives/ime-guard';
import { WebAuthnJson } from '../../../../shared/dtos/account-security.dto';
import { AccountService } from '../../services/account-service';
import { injectLoginCompletion } from '../../utils/login-completion';
import { ExternalLoginButtons } from '../../widgets/external-login-buttons/external-login-buttons';
import { AuthShell } from '../auth-shell/auth-shell';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [
    ImeGuard,
    FormField,
    RouterModule,
    NgIcon,
    ...HlmAlertImports,
    HlmButton,
    HlmCheckbox,
    HlmInput,
    HlmSkeleton,
    HlmSpinner,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupButton,
    ...HlmFieldImports,
    TranslocoDirective,
    AuthShell,
    ExternalLoginButtons,
  ],
  // prettier-ignore
  providers: [
    provideIcons({
      lucideBuilding2,
      lucideCircleAlert,
      lucideFingerprint,
      lucideInfo,
      lucideEye,
      lucideEyeOff,
    }),
  ],
  templateUrl: './login.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Login implements OnInit {
  private readonly loginFormRoot = viewChild.required<ElementRef<HTMLElement>>('loginFormRoot');
  private readonly submitForm = injectFormSubmission();
  private authService = inject(AuthService);
  private readonly sessionContext = inject(SessionContextService);
  private readonly completeLogin = injectLoginCompletion();
  /** 租户关闭自助注册时不给注册入口。 */
  private readonly securityConfig = inject(SecurityConfigService);
  protected readonly registrationOpen = this.securityConfig.registrationOpen;
  protected readonly allowKeepSignedIn = computed(
    () => this.securityConfig.config()?.allowKeepSignedIn === true,
  );
  protected readonly keepSignedIn = signal(false);
  protected readonly wantsKeepSignedIn = computed(
    () => this.allowKeepSignedIn() && this.keepSignedIn(),
  );
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private readonly returnUrls = inject(ReturnUrlService);
  private readonly transloco = inject(TranslocoService);

  private _isLoading = signal(false);
  public readonly isLoading = computed(() => this._isLoading() || this.loginForm().submitting());

  protected readonly showPassword = signal(false);

  /**
   * 凭据被拒（用户名或密码不对、账号已锁定等）时服务端给出的原因，就地显示在"登录"按钮上方；
   * 改动任一输入即清掉。连不上服务器这类全局问题仍用 toast。
   */
  protected readonly loginError = signal<string | null>(null);

  protected readonly preview = inject(PREVIEW_ACCOUNT, { optional: true });

  protected get previewLabel(): string | undefined {
    return this.preview?.label[this.transloco.getActiveLang()];
  }

  protected async signInDemo(): Promise<void> {
    if (this.preview) {
      const { usernameOrEmail, password } = this.preview;
      this.model.set({ usernameOrEmail, password });
      await this.onSubmit();
    }
  }


  /**
   * 登录完成后回到的地址（OIDC 授权回跳等）。外部登录与去找回页都原样带上它，找回后回到登录页仍能接续；
   * 是否可接续只在登录完成时由 ReturnUrlService 判定。
   */
  protected readonly returnUrl = this.route.snapshot.queryParamMap.get('returnUrl');

  private readonly model = signal({
    usernameOrEmail: '',
    password: '',
  });

  readonly loginForm = form(this.model, (path) => {
    required(path.usernameOrEmail);
    minLength(path.usernameOrEmail, 3);
    maxLength(path.usernameOrEmail, 256);
    required(path.password);
    // 登录只设防滥用上限，不校验口令策略：策略生效前设置的旧口令也必须能登录。
    maxLength(path.password, PASSWORD_MAX_LENGTH);
  });

  /**
   * 带去找回页的预填：填的是邮箱就带上，省得再输一遍。走导航状态而不是查询串：邮箱不进地址栏，
   * 也不随地址进 Referer（导航状态本身会写入 history.state）。
   */
  protected readonly forgotPasswordState = computed(() => {
    const value = this.model().usernameOrEmail.trim();
    return value.includes('@') ? { email: value } : {};
  });

  private readonly accountService = inject(AccountService);
  private readonly destroyRef = inject(DestroyRef);
  /**
   * 页面已离开（如在途时转去找回密码）：认证结果不再由它收尾，不记住租户、不导航，
   * 以免旧响应写入新页面上改过的租户、把用户从别处拉去第二步。
   */
  private destroyed = false;

  /** 这一次收到 `Auth:PasskeyUnavailable`（部署此刻没配）：收起通行密钥的入口。 */
  private readonly passkeyWithdrawn = signal(false);
  /**
   * 给出"用通行密钥登录"与用户名框里的条件式自动填充：部署配了依赖方（注册摘要的 `passkeysAvailable`），
   * 且浏览器支持、在安全上下文里。取回摘要前不给，免得给了又收；那段时间由 {@link passkeyPending} 占位。
   */
  protected readonly showPasskey = computed(
    () =>
      passkeySupport() === 'supported' &&
      this.securityConfig.config()?.passkeysAvailable === true &&
      !this.passkeyWithdrawn(),
  );
  /**
   * 摘要还没回来（`undefined`）而浏览器能用通行密钥：先占住按钮的位置，回来后等高换成按钮，
   * 下方的外部登录与注册入口不跳动。取不到（`null`）、部署没配或浏览器不支持时不占位。
   */
  protected readonly passkeyPending = computed(
    () => passkeySupport() === 'supported' && this.securityConfig.config() === undefined,
  );
  /** 通行密钥登录在途（按钮发起，或从自动填充选中后提交断言）。 */
  protected readonly passkeyBusy = signal(false);
  /** 通行密钥在浏览器这一侧没成：按归类就地说明，不显示浏览器原文；改动输入或再试时清掉。 */
  protected readonly passkeyFailure = signal<WebAuthnFailure | null>(null);
  private conditionalRenewal: ReturnType<typeof setTimeout> | undefined;
  /** 进行中的条件式请求；换成按钮发起或离开页面时中止。 */
  private conditionalRequest: AbortController | null = null;

  constructor() {
    // 进入登录页时取当前注册策略，决定是否给出注册入口与通行密钥
    this.securityConfig.refresh();

    // 条件式界面：用户名框在场、入口可用、没有别的通行密钥请求在途时挂一个请求，等本人在自动填充里选中。
    // 仪式在取选项时绑定租户，换了租户就重新挂
    effect(() => {
      const ready = this.showPasskey() && !this.authBlocked() && !this.passkeyBusy();
      untracked(() => {
        this.stopConditionalRequest();
        if (ready) {
          void this.startConditionalRequest();
        }
      });
    });
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.stopConditionalRequest();
    });
  }

  ngOnInit(): void {
    // 普通登录清理旧主体；重新认证保留当前上下文并始终显示表单，凭据成功后再替换。
    // 清理会话属于改变会话状态的流程，不放构造函数。
    if (this.route.snapshot.queryParamMap.get('reauthenticate') !== 'true') {
      this.sessionContext.clear();
    }
  }

  async onSubmit() {
    this.model.update((value) => ({ ...value, usernameOrEmail: value.usernameOrEmail.trim() }));
    await this.submitForm(this.loginForm, this.loginFormRoot().nativeElement, async () => {
      // 租户上下文没定案就不发认证请求。按钮已经禁用，这里再挡一次是因为回车提交、
      // 以及探测在"表单填完、按钮刚点下"之间才失败的时序都绕不过表单事件。
      if (this.authBlocked()) {
        return;
      }

      this._isLoading.set(true);
      this.loginError.set(null);
      // 已发起整页离开时不复位加载态：旧页面要等一会儿才卸载，复位会让按钮在离开前先恢复一下
      let left = false;

      try {
        const { usernameOrEmail, password } = this.model();

        const loginInput = {
          usernameOrEmail,
          password,
          ...(this.wantsKeepSignedIn() ? { keepSignedIn: true } : {}),
        };
        const returnUrl = this.route.snapshot.queryParamMap.get('returnUrl');

        const result = await lastValueFrom(this.authService.login(loginInput));
        if (this.destroyed) {
          return;
        }
        if (result?.requiresTwoFactor) {
          // 还要第二步：服务端只写了待完成登录的临时 Cookie，第二步在独立页面完成，刷新也能接着做
          await this.router.navigateByUrl(this.returnUrls.twoFactorLogin(returnUrl));
          return;
        }

        left = (await this.completeLogin(returnUrl)) === 'left';
      } catch (error) {
        if (isRejection(error)) {
          this.loginError.set(applicationErrorMessage(error));
          return;
        }
        toast.error(this.transloco.translate('account.login.loginFailed'), {
          description: applicationErrorMessage(error),
        });
      } finally {
        if (!left) {
          this._isLoading.set(false);
        }
      }
    });
  }

  /**
   * 免口令登录通过、会话已下发：接着收尾。
   * @returns 是否已发起整页离开（离开时加载态不复位，原因见 {@link onSubmit}）。
   */
  private async onSignedIn(): Promise<boolean> {
    if (this.destroyed) {
      return false;
    }
    this._isLoading.set(true);
    let left = false;
    try {
      left =
        (await this.completeLogin(this.route.snapshot.queryParamMap.get('returnUrl'))) === 'left';
    } catch (error) {
      toast.error(this.transloco.translate('account.login.loginFailed'), {
        description: applicationErrorMessage(error),
      });
    } finally {
      if (!left) {
        this._isLoading.set(false);
      }
    }
    return left;
  }

  /** 改动任一输入：上一次被拒的原因不再对应当前填写的内容。 */
  protected clearLoginError(): void {
    this.loginError.set(null);
    this.passkeyFailure.set(null);
  }

  /** 本人点"用通行密钥登录"：先中止条件式请求（浏览器同一时刻只认一个），再取选项、调起浏览器。 */
  protected async signInWithPasskey(): Promise<void> {
    if (this.passkeyBusy() || this.isLoading() || this.authBlocked()) {
      return;
    }

    this.stopConditionalRequest();
    this.passkeyBusy.set(true);
    this.loginError.set(null);
    this.passkeyFailure.set(null);
    // 已发起整页离开时保持忙碌，见 onSubmit
    let left = false;
    try {
      const { options, ceremony } = await lastValueFrom(this.accountService.beginPasskeySignIn());
      const credential = await getPasskey(options);
      left = await this.completePasskeySignIn(ceremony ?? '', credential);
    } catch (error) {
      this.showPasskeyError(error);
    } finally {
      if (!left) {
        this.passkeyBusy.set(false);
      }
    }
  }

  private async startConditionalRequest(): Promise<void> {
    const controller = new AbortController();
    this.conditionalRequest = controller;
    if (!(await isConditionalMediationAvailable()) || controller.signal.aborted) {
      return;
    }

    let ceremony: string;
    let credential: WebAuthnJson;
    try {
      const result = await lastValueFrom(this.accountService.beginPasskeySignIn());
      if (controller.signal.aborted) {
        return;
      }
      ceremony = result.ceremony ?? '';
      // 服务端仪式五分钟到期；自动填充可能久挂，提前重挂避免本人白做一次验证。
      this.conditionalRenewal = setTimeout(() => {
        this.stopConditionalRequest();
        void this.startConditionalRequest();
      }, 270_000);
      credential = await getPasskey(result.options, {
        mediation: 'conditional',
        signal: controller.signal,
      });
    } catch (error) {
      // 自动填充只是捷径：取不到选项、浏览器失败都不打扰本人，按钮照样可用；部署没配时收起入口
      if (!controller.signal.aborted && this.isPasskeyUnavailable(error)) {
        this.passkeyWithdrawn.set(true);
      }
      return;
    } finally {
      if (this.conditionalRequest === controller) {
        clearTimeout(this.conditionalRenewal);
        this.conditionalRenewal = undefined;
      }
    }
    if (this.conditionalRequest === controller) {
      this.conditionalRequest = null;
    }

    this.passkeyBusy.set(true);
    this.loginError.set(null);
    this.passkeyFailure.set(null);
    let left = false;
    try {
      left = await this.completePasskeySignIn(ceremony, credential);
    } catch (error) {
      this.showPasskeyError(error);
    } finally {
      if (!left) {
        this.passkeyBusy.set(false);
      }
    }
  }

  private stopConditionalRequest(): void {
    clearTimeout(this.conditionalRenewal);
    this.conditionalRenewal = undefined;
    this.conditionalRequest?.abort();
    this.conditionalRequest = null;
  }

  /**
   * 交回断言；通过即下发会话，之后与口令登录同一条收尾（不再要求第二步）。
   * @returns 是否已发起整页离开。
   */
  private async completePasskeySignIn(
    ceremony: string,
    credential: WebAuthnJson,
  ): Promise<boolean> {
    await lastValueFrom(
      this.accountService.completePasskeySignIn({
        ceremony,
        credential,
        ...(this.wantsKeepSignedIn() ? { keepSignedIn: true } : {}),
      }),
    );
    return this.onSignedIn();
  }

  private showPasskeyError(error: unknown): void {
    if (isWebAuthnError(error)) {
      this.passkeyFailure.set(classifyWebAuthnError(error));
      return;
    }
    if (this.isPasskeyUnavailable(error)) {
      this.passkeyWithdrawn.set(true);
    }
    if (isRejection(error)) {
      this.loginError.set(applicationErrorMessage(error));
      return;
    }
    toast.error(this.transloco.translate('account.login.loginFailed'), {
      description: applicationErrorMessage(error),
    });
  }

  private isPasskeyUnavailable(error: unknown): boolean {
    return (
      error instanceof ApplicationHttpError && error.code === API_ERROR_CODES.passkeyUnavailable
    );
  }

  readonly authBlocked = signal(false);
}
/**
 * 服务端以 Problem Details 拒绝了这次填写（登录是写请求，5xx 已归为 `uncertain`，`problem` 只剩按内容拒绝）：
 * 原因就地显示；断网、服务故障与无法识别的响应不在此列。
 */
function isRejection(error: unknown): error is ApplicationHttpError {
  return error instanceof ApplicationHttpError && error.category === 'problem';
}
