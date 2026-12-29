// prettier-ignore
import {
  ChangeDetectionStrategy, Component, inject,
  ElementRef, computed, signal, viewChild,
} from '@angular/core';
import {
  form,
  required,
  minLength,
  maxLength,
  email,
  pattern,
  FormField,
} from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
// prettier-ignore
import {
  TranslocoDirective,
  TranslocoService,
} from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
// prettier-ignore
import {
  lucideArrowLeft,
  lucideEye,
  lucideEyeOff,
} from '@ng-icons/lucide';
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
import { AuthShell } from '../auth-shell/auth-shell';

/**
 * 忘记密码：凭已验证邮箱上的验证码设置新口令。两步在同一页：先过图形验证码发码，再填码与新口令。
 * 不论邮箱是否对应账号，发码的响应都一样，页面也不据此区分；不含邮件或部署缺验证码前提时只给说明。
 */
@Component({
  selector: 'app-forgot-password',
  standalone: true,
  // prettier-ignore
  imports: [
    RouterModule,
    NgIcon,
    FormField,
    OtpCodeInput,
    HlmButton,
    HlmInput,
    HlmSpinner,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupButton,
    ...HlmFieldImports,
    CaptchaImage,
    PasswordLengthMeter,
    TranslocoDirective,
    AuthShell,
  ],
  // prettier-ignore
  providers: [
    provideIcons({
      lucideArrowLeft,
      lucideEye,
      lucideEyeOff,
    }),
  ],
  templateUrl: './forgot-password.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ForgotPassword {
  private readonly resetFormRoot = viewChild.required<ElementRef<HTMLElement>>('resetFormRoot');
  private readonly sendFormRoot = viewChild.required<ElementRef<HTMLElement>>('sendFormRoot');
  private readonly submitForm = injectFormSubmission();
  /** 登录完成后要接续的地址：原样转交给登录页，是否可接续由登录页判定。 */
  protected readonly returnUrl = inject(ActivatedRoute).snapshot.queryParamMap.get('returnUrl');
  private readonly accountService = inject(AccountService);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  protected readonly tenantBlocked = () => false;
  private readonly securityConfig = inject(SecurityConfigService);

  /** 部署具备发验证码的前提；读到之前按可用处理，免得表单先闪一下说明。 */
  protected readonly available = computed(
    () => this.securityConfig.config()?.emailVerificationAvailable ?? true,
  );

  readonly isLoading = computed(
    () => this.sendForm().submitting() || this.resetForm().submitting(),
  );
  protected readonly showPassword = signal(false);
  private readonly captcha = viewChild(CaptchaImage);
  readonly countdown = resendCountdown();

  /** 已发出的挑战；有值即第二步。 */
  protected readonly challenge = signal<{ challengeId: string; email: string } | null>(null);

  private readonly sendModel = signal({
    // 登录页填的是邮箱时经导航状态带来
    email:
      (this.router.currentNavigation()?.extras.state as { email?: string } | undefined)?.email ??
      '',
    captchaCode: '',
  });

  readonly sendForm = form(this.sendModel, (path) => {
    required(path.email);
    email(path.email);
    maxLength(path.email, 256);
    required(path.captchaCode);
    maxLength(path.captchaCode, 10);
  });

  private readonly resetModel = signal({ code: '', newPassword: '' });

  readonly resetForm = form(this.resetModel, (path) => {
    required(path.code);
    // 与服务端一致：恰好 6 位数字，不合格不发请求
    pattern(path.code, /^\s*\d{6}\s*$/, { error: { kind: 'otpCode' } });
    required(path.newPassword);
    minLength(path.newPassword, PASSWORD_MIN_LENGTH);
    maxLength(path.newPassword, PASSWORD_MAX_LENGTH);
  });

  constructor() {
    this.securityConfig.refresh();
  }

  async sendCode(): Promise<void> {
    this.sendModel.update((value) => ({ ...value, email: value.email.trim() }));
    await this.submitForm(this.sendForm, this.sendFormRoot().nativeElement, async () => {
      const captchaToken = this.captcha()?.token();
      if (this.tenantBlocked()) {
        return;
      }
      if (!captchaToken) {
        this.sendForm().markAsTouched();
        return;
      }

      try {
        const { email: address, captchaCode } = this.sendModel();
        const result = await lastValueFrom(
          this.accountService.sendPasswordResetCode({
            email: address.trim(),
            captchaToken,
            captchaCode,
          }),
        );
        this.challenge.set({ challengeId: result.challengeId, email: address.trim() });
        this.resetModel.set({ code: '', newPassword: '' });
        this.countdown.start(result.retryAfterSeconds);
      } catch (error) {
        void this.captcha()?.reload(); // 令牌只能用一次：失败后换一张
        throw error;
      }
    });
  }

  /** 回到发码一步：换邮箱或重发都要重新过图形验证码（回到这一步时验证码图片重新创建，自带一张新图）。 */
  backToSend(): void {
    this.challenge.set(null);
  }

  async reset(): Promise<void> {
    await this.submitForm(this.resetForm, this.resetFormRoot().nativeElement, async () => {
      const challenge = this.challenge();
      if (!challenge) {
        this.resetForm().markAsTouched();
        return;
      }

      const { code, newPassword } = this.resetModel();
      await lastValueFrom(
        this.accountService.resetPassword({
          email: challenge.email,
          challengeId: challenge.challengeId,
          code: code.trim(),
          newPassword,
        }),
      );
      // 不自动登录：开着两步验证的账号仍要走第二步，统一回登录页
      toast.success(this.transloco.translate('account.forgotPassword.done'), {
        description: this.transloco.translate('account.forgotPassword.doneDetail'),
      });
      await this.router.navigate(['/auth/login'], {
        queryParams: this.returnUrl ? { returnUrl: this.returnUrl } : undefined,
      });
    });
  }
}
