import {
  viewChild,
  ElementRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { FormField, form, required, pattern } from '@angular/forms/signals';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideMail } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { firstValueFrom } from 'rxjs';
import { finalize, map } from 'rxjs/operators';

import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { injectReauthentication } from '../../../../core/components/reauthenticate-dialog/reauthentication';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { injectFormSubmission } from '../../../../core/validation/form-submission';
import { OtpCodeInput } from '../../../../shared/components/otp-code-input/otp-code-input';
import { StatusBadge } from '../../../../shared/components/status-badge/status-badge';
import { TwoFactorStatusOutputDto } from '../../../../shared/dtos/account-security.dto';
import { resendCountdown } from '../../../../shared/utils/resend-countdown';
import { AccountService } from '../../services/account-service';
import { canChooseDefault } from '../../utils/two-factor-methods';

const CODE_INPUT_ID = 'two-factor-email-code';

/**
 * 「账户与安全」面板的一节：邮箱验证码作为登录第二步的开关；两种方式都能用时，标出默认的那一种或给"设为默认"。
 *
 * 邮箱验证码只作补充：组织要求两步验证时它不算满足，组织也可以不允许它。开启先确认是本人，
 * 再输入发到当前邮箱的确认码；开启、关闭都会让本人其他设备退出，面板据 {@link sessionsChanged} 刷新设备列表。
 * 用不了时（组织未允许、邮箱未验证、部署发不了码）写明原因，不给开启按钮。
 */
@Component({
  selector: 'app-two-factor-email-settings',
  // prettier-ignore
  imports: [FormField,
    NgIcon,
    HlmBadge,
    HlmButton,
    ...HlmFieldImports,
    HlmSpinner,
    HlmSkeleton,
    OtpCodeInput,
    ReauthenticateDialog,
    StatusBadge,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideMail })],
  templateUrl: './two-factor-email-settings.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TwoFactorEmailSettings {
  private readonly verificationRoot =
    viewChild.required<ElementRef<HTMLElement>>('verificationRoot');
  private readonly accountService = inject(AccountService);
  private readonly confirmService = inject(ConfirmService);
  private readonly transloco = inject(TranslocoService);

  /** 本人的其他会话被服务端撤销了（开启、关闭邮箱验证码时）。 */
  readonly sessionsChanged = output<void>();
  /** 登录默认方式变了（这一节里"设为默认"）：面板据此刷新身份验证器一节。 */
  readonly defaultChanged = output<void>();

  protected readonly reauth = injectReauthentication();
  protected readonly resend = resendCountdown();
  protected readonly status = signal<TwoFactorStatusOutputDto | null>(null);
  protected readonly loadFailed = signal(false);
  /** 读取在途：无数据时显示骨架，有数据时淡化并标忙。 */
  protected readonly loading = signal(false);
  protected readonly reloading = computed(() => this.loading() && this.status() !== null);
  private readonly operationBusy = signal(false);
  protected readonly busy = computed(
    () => this.operationBusy() || this.verificationForm().submitting(),
  );
  /** 开启中：确认码已发出，等本人输入的挑战 Id。 */
  protected readonly challengeId = signal<string | null>(null);
  private readonly submitForm = injectFormSubmission();
  private readonly verificationModel = signal({ code: '' });
  readonly verificationForm = form(this.verificationModel, (path) => {
    required(path.code);
    pattern(path.code, /^\d{6}$/, { error: { kind: 'otpCode' } });
  });
  protected readonly code = this.verificationForm.code().value;
  protected readonly codeInputId = CODE_INPUT_ID;
  /** 邮箱验证码能用、还有别的方式可选（通行密钥、身份验证器）：才有"默认"可言。 */
  protected readonly defaultChoice = computed(() => canChooseDefault(this.status(), 'email'));

  constructor() {
    this.reload();
  }

  /** 重新读取状态；身份验证器那一节启用、停用后由面板调用。 */
  reload(): void {
    this.loadFailed.set(false);
    this.loading.set(true);
    this.accountService
      .getTwoFactorStatus()
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (status) => this.status.set(status),
        // 失败一律清空，原位显示失败与重试
        error: () => {
          this.status.set(null);
          this.loadFailed.set(true);
        },
      });
  }

  /** 开始开启：会话不满足近期验证时先确认是本人，再发确认码；取消则不开启。 */
  protected begin(): void {
    this.operationBusy.set(true);
    this.reauth
      .execute(() => this.accountService.beginEmailTwoFactorSetup())
      .pipe(finalize(() => this.operationBusy.set(false)))
      .subscribe({
        next: (challenge) => {
          this.code.set('');
          this.challengeId.set(challenge.challengeId);
          this.resend.start(challenge.retryAfterSeconds);
        },
        error: (error) => this.showError(error),
      });
  }

  protected async confirm(): Promise<void> {
    await this.submitForm(
      this.verificationForm,
      this.verificationRoot().nativeElement,
      async () => {
        const challengeId = this.challengeId();
        if (!challengeId) {
          return;
        }

        const code = this.code().trim();
        // 收信期间可能跨过了有效期：服务端在确认时再判一次，确认身份（或重新登录）后重发
        const enabled = await firstValueFrom(
          this.reauth
            .execute(() => this.accountService.enableEmailTwoFactor({ challengeId, code }))
            .pipe(map(() => true)),
          { defaultValue: false },
        );
        // 本人关掉了确认身份的对话框：验证码留在框里，可以再提交
        if (!enabled) {
          return;
        }
        this.cancel();
        this.reload();
        this.sessionsChanged.emit();
        this.showSuccess('account.twoFactorEmail.enabledToast');
      },
    );
  }

  protected cancel(): void {
    this.challengeId.set(null);
    this.code.set('');
    this.resend.stop();
  }

  protected async turnOff(): Promise<void> {
    if (this.busy()) return;
    this.operationBusy.set(true);
    let submitted = false;
    try {
      const confirmed = await this.confirmService.open({
        message: this.transloco.translate('account.twoFactorEmail.turnOffConfirm'),
        confirmText: this.transloco.translate('account.twoFactorEmail.turnOff'),
        variant: 'destructive',
      });
      if (confirmed) {
        this.disable();
        submitted = true;
      }
    } finally {
      if (!submitted) this.operationBusy.set(false);
    }
  }

  /** 登录时默认先给邮箱验证码；不增减方式，不要求确认身份。 */
  protected setAsDefault(): void {
    if (this.busy()) {
      return;
    }

    this.operationBusy.set(true);
    this.accountService
      .setPreferredTwoFactorMethod('email')
      .pipe(finalize(() => this.operationBusy.set(false)))
      .subscribe({
        next: () => {
          this.reload();
          this.defaultChanged.emit();
          this.showSuccess('account.twoFactor.defaultToast');
        },
        error: (error) => this.showError(error),
      });
  }

  private disable(): void {
    this.operationBusy.set(true);
    this.reauth
      .execute(() => this.accountService.disableEmailTwoFactor())
      .pipe(finalize(() => this.operationBusy.set(false)))
      .subscribe({
        next: () => {
          this.reload();
          this.sessionsChanged.emit();
          this.showSuccess('account.twoFactorEmail.disabledToast');
        },
        error: (error) => this.showError(error),
      });
  }

  private showSuccess(key: string): void {
    toast.success(this.transloco.translate(key));
  }

  private showError(error: unknown): void {
    toast.error(this.transloco.translate('common.requestError'), {
      description: applicationErrorMessage(error),
    });
  }
}
