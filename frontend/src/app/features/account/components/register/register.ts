import {
  ElementRef,
  computed,
  ChangeDetectionStrategy,
  Component,
  OnInit,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  form,
  required,
  minLength,
  maxLength,
  email as emailValidator,
  pattern,
  FormField,
} from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideEye, lucideEyeOff } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import {
  HlmInputGroup,
  HlmInputGroupInput,
  HlmInputGroupButton,
} from '@spartan-ng/helm/input-group';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { lastValueFrom } from 'rxjs';

import { PasswordLengthMeter } from '../../../../core/components/password-length-meter/password-length-meter';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import { injectFormSubmission } from '../../../../core/validation/form-submission';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../../../../core/validation/password-rule';
import { OtpCodeInput } from '../../../../shared/components/otp-code-input/otp-code-input';
import { resendCountdown } from '../../../../shared/utils/resend-countdown';
import { AccountService } from '../../services/account-service';
import { CaptchaImage } from '../../widgets/captcha-image/captcha-image';
import { ExternalLoginButtons } from '../../widgets/external-login-buttons/external-login-buttons';
import { AuthShell } from '../auth-shell/auth-shell';

@Component({
  selector: 'app-register',
  standalone: true,
  imports: [
    FormField,
    OtpCodeInput,
    RouterModule,
    NgIcon,
    HlmButton,
    HlmInput,
    HlmSpinner,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupButton,
    ...HlmFieldImports,
    TranslocoDirective,
    AuthShell,
    CaptchaImage,
    PasswordLengthMeter,
    ExternalLoginButtons,
  ],
  providers: [
    provideIcons({
      lucideEye,
      lucideEyeOff,
    }),
  ],
  templateUrl: './register.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Register implements OnInit {
  private readonly registerFormRoot =
    viewChild.required<ElementRef<HTMLElement>>('registerFormRoot');
  private readonly submitForm = injectFormSubmission();
  private accountService = inject(AccountService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private readonly transloco = inject(TranslocoService);

  // returnUrl：注册成功后跳转 login 时传递
  returnUrl = this.route.snapshot.queryParamMap.get('returnUrl');

  public readonly isLoading = computed(() => this.registerForm().submitting());

  protected readonly showPassword = signal(false);

  /** 当前租户的注册摘要（登录入口选定的租户）；关闭自助注册时不给表单，只给说明。 */
  private readonly securityConfigService = inject(SecurityConfigService);
  protected readonly registrationOpen = this.securityConfigService.registrationOpen;
  protected readonly securityConfig = this.securityConfigService.config;
  /** 图形验证码可能暂不在页面上，取令牌与换图前先判空。 */
  private readonly captcha = viewChild(CaptchaImage);

  readonly countdown = resendCountdown();
  private readonly emailVerificationChallenge = signal<{
    challengeId: string;
    email: string;
    expiresAt: number;
  } | null>(null);
  private _isSendingEmailCode = signal(false);
  public readonly isSendingEmailCode = this._isSendingEmailCode.asReadonly();
  private readonly emailVerificationEnabled = computed(
    () => this.securityConfig()?.enableEmailVerification === true,
  );
  /**
   * 开启邮箱验证时服务端只在发码时核对图形验证码，注册提交只核对邮件验证码；
   * 所以图形验证码只在要发码（还没发过、换了邮箱、挑战过期或倒计时结束可重发）时出现。
   */
  protected readonly showCaptcha = computed(
    () =>
      !this.emailVerificationEnabled() ||
      !this.emailVerificationChallenge() ||
      this.countdown.remaining() === 0,
  );

  private readonly model = signal({
    email: '',
    username: '',
    captchaCode: '',
    emailVerificationCode: '',
    password: '',
  });

  readonly registerForm = form(this.model, (path) => {
    required(path.email);
    emailValidator(path.email);
    maxLength(path.email, 256);
    required(path.username);
    // 长度与字符集共用一句提示，合成一条规则：分开校验会把同一句话报出几遍
    pattern(path.username, /^[a-zA-Z0-9_]{3,64}$/, { error: { kind: 'usernamePattern' } });
    // 开启邮箱验证时提交不核对图形验证码，发码前由 sendEmailCode 自行检查
    required(path.captchaCode, { when: () => !this.emailVerificationEnabled() });
    maxLength(path.captchaCode, 10, { when: () => !this.emailVerificationEnabled() });
    required(path.emailVerificationCode, {
      when: () => this.securityConfig()?.enableEmailVerification === true,
    });
    pattern(path.emailVerificationCode, /^\d{6}$/, {
      when: () => this.securityConfig()?.enableEmailVerification === true,
      error: { kind: 'otpCode' },
    });
    required(path.password);
    minLength(path.password, PASSWORD_MIN_LENGTH);
    maxLength(path.password, PASSWORD_MAX_LENGTH);
  });

  // 用户名是否被用户手动编辑过（一旦手动改动，停止从邮箱自动推导）
  private usernameManuallyEdited = false;
  // 最近一次自动推导写入的用户名，用于区分用户手动输入
  private lastDerivedUsername = '';

  constructor() {
    // 从邮箱前缀自动推导 username，用户手动改过 username 后停止推导。
    effect(() => {
      const email = this.model().email;
      const challenge = this.emailVerificationChallenge();
      untracked(() => {
        if (challenge && challenge.email !== this.normalizeEmail(email)) {
          this.emailVerificationChallenge.set(null);
          this.model.update((m) => ({ ...m, emailVerificationCode: '' }));
          this.countdown.stop();
        }

        const currentUsername = this.model().username;

        // 用户手动改动了 username（当前值既非空也不等于我们上次自动写入的值）
        if (currentUsername && currentUsername !== this.lastDerivedUsername) {
          this.usernameManuallyEdited = true;
        }

        if (this.usernameManuallyEdited || !email) {
          return;
        }

        const usernamePart = email.split('@')[0];
        if (usernamePart && usernamePart !== currentUsername) {
          this.lastDerivedUsername = usernamePart;
          this.model.update((m) => ({ ...m, username: usernamePart }));
        }
      });
    });
  }

  ngOnInit() {
    // 进入注册页时取当前策略：开关与验证方式可能在别的页面读过之后被管理员改过
    this.securityConfigService.refresh();
  }

  async sendEmailCode() {
    if (this.isSendingEmailCode() || this.countdown.remaining() > 0 || this.isLoading()) return;
    this.model.update((value) => ({ ...value, email: value.email.trim() }));
    const { email, captchaCode } = this.model();
    const captchaToken = this.captcha()?.token();

    if (!email || this.registerForm.email().invalid()) {
      toast.warning(this.transloco.translate('common.notice'), {
        description: this.transloco.translate('account.register.emailRequired'),
      });
      return;
    }

    if (!captchaCode || !captchaToken) {
      toast.warning(this.transloco.translate('common.notice'), {
        description: this.transloco.translate('account.register.captchaRequired'),
      });
      return;
    }

    this._isSendingEmailCode.set(true);
    try {
      const challenge = await lastValueFrom(
        this.accountService.sendEmailCode({
          email,
          captchaCode,
          captchaToken,
        }),
      );
      // 新挑战不能沿用上一轮输入和服务端字段错误。
      this.registerForm.emailVerificationCode().reset('');
      this.emailVerificationChallenge.set({
        challengeId: challenge.challengeId,
        email: this.normalizeEmail(email),
        expiresAt: Date.now() + challenge.expiresInSeconds * 1000,
      });
      toast.success(this.transloco.translate('common.success'), {
        description: this.transloco.translate('account.register.emailCodeSent'),
      });
      this.countdown.start(challenge.retryAfterSeconds);
    } catch (error) {
      this.showRequestError(error);
      void this.captcha()?.reload(); // 令牌只能用一次：失败后换一张
    } finally {
      this._isSendingEmailCode.set(false);
    }
  }

  async onSubmit() {
    this.model.update((value) => ({
      ...value,
      email: value.email.trim(),
      username: value.username.trim(),
    }));
    const aliases = { 'emailVerification.code': this.registerForm.emailVerificationCode };
    await this.submitForm(
      this.registerForm,
      this.registerFormRoot().nativeElement,
      async () => {
        const formValue = this.model();

        const emailVerificationEnabled = this.emailVerificationEnabled();
        const challenge = this.emailVerificationChallenge();
        if (
          emailVerificationEnabled &&
          (!challenge ||
            challenge.email !== this.normalizeEmail(formValue.email) ||
            challenge.expiresAt <= Date.now())
        ) {
          // 挑战失效后只能重新发码：收起挑战让图形验证码与发码按钮回来
          this.emailVerificationChallenge.set(null);
          this.countdown.stop();
          return {
            kind: 'server',
            fieldTree: this.registerForm.emailVerificationCode,
            message: this.transloco.translate('account.register.challengeExpired'),
          };
        }

        // 开启邮箱验证时提交不带图形验证码：它已在发码时核对过
        const captchaToken = emailVerificationEnabled
          ? undefined
          : (this.captcha()?.token() ?? undefined);
        if (!emailVerificationEnabled && !captchaToken) {
          toast.error(this.transloco.translate('common.error'), {
            description: this.transloco.translate('account.register.captchaTokenMissing'),
          });
          return;
        }

        try {
          await lastValueFrom(
            this.accountService.register({
              email: formValue.email,
              username: formValue.username,
              password: formValue.password,
              captchaCode: emailVerificationEnabled ? undefined : formValue.captchaCode,
              captchaToken,
              emailVerification: emailVerificationEnabled
                ? {
                    challengeId: challenge!.challengeId,
                    code: formValue.emailVerificationCode,
                  }
                : undefined,
            }),
          );

          toast.success(this.transloco.translate('account.register.registerSuccess'), {
            description: this.transloco.translate('account.register.registerSuccessDetail'),
          });
          this.router.navigate(['/auth/login'], {
            queryParams: this.returnUrl ? { returnUrl: this.returnUrl } : undefined,
          });
        } catch (error) {
          // 邮件验证码输错可直接重试，不用重新过图形验证码
          if (!emailVerificationEnabled) void this.captcha()?.reload();
          throw error;
        }

        return undefined;
      },
      undefined,
      aliases,
    );
  }

  private showRequestError(error: unknown): void {
    toast.error(this.transloco.translate('common.requestError'), {
      description: applicationErrorMessage(error),
    });
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }
}
