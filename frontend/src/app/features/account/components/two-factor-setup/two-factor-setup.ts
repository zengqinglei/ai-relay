import {
  viewChild,
  ElementRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { FormField, form, required, pattern } from '@angular/forms/signals';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCheck, lucideCopy } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { toDataURL } from 'qrcode';
import { firstValueFrom } from 'rxjs';

import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { injectReauthentication } from '../../../../core/components/reauthenticate-dialog/reauthentication';
import { API_ERROR_CODES } from '../../../../core/errors/api-error-codes';
import {
  ApplicationHttpError,
  applicationErrorMessage,
} from '../../../../core/errors/application-http-error';
import { injectFormSubmission } from '../../../../core/validation/form-submission';
import { OtpCodeInput } from '../../../../shared/components/otp-code-input/otp-code-input';
import { injectCopyToClipboard } from '../../../../shared/utils/clipboard';
import { AccountService } from '../../services/account-service';

/**
 * 设置两步验证：添加密钥到身份验证器后输入验证码确认。个人设置、换绑与"组织要求启用"的强制页共用；
 * 确认后发出恢复码，二维码在浏览器里生成，密钥不经过第三方服务。
 *
 * 服务端要求近期验证：登记第一个因子只看认证时刻，换绑要求近期多因素（验证器丢了可在确认身份里用恢复码）。
 * 会话不满足时弹出确认身份的对话框，验证后重新开始。这一次设置失效（过期、别处重新开始、凭据变过）时清掉二维码、密钥与已输入的码，请本人重新开始。
 */
@Component({
  selector: 'app-two-factor-setup',
  // prettier-ignore
  imports: [FormField,
    NgIcon,
    HlmButton,
    ...HlmFieldImports,
    HlmSkeleton,
    HlmSpinner,
    OtpCodeInput,
    ReauthenticateDialog,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideCheck, lucideCopy })],
  templateUrl: './two-factor-setup.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TwoFactorSetup implements OnInit {
  private readonly verificationRoot =
    viewChild.required<ElementRef<HTMLElement>>('verificationRoot');
  private readonly accountService = inject(AccountService);
  private readonly clipboard = injectCopyToClipboard();
  private readonly transloco = inject(TranslocoService);

  /** 确认后发出恢复码（明文只有这一次）。 */
  readonly enabled = output<string[]>();
  /** 是否提供"取消"：组织要求启用时没有退路，不给这个按钮。 */
  readonly cancellable = input(true);
  readonly cancelled = output<void>();
  /** 换绑：本人已启用身份验证器，确认后替换现有的那一个（要求近期多因素验证）。 */
  readonly replacing = input(false);
  /**
   * 确认身份只能重新登录时，登录后回到的站内地址；默认当前页面。强制设置页传入它自己的原目标：
   * 设置页地址本身会被回跳过滤掉，内层目标（例如授权请求）随之丢失。
   */
  readonly signInAgainReturnUrl = input<string | undefined>(undefined);

  /**
   * 设置所处的阶段：加载中、等本人确认身份、可扫码确认、已失效、启动失败。
   * 已失效时二维码与密钥已清掉，只能重新开始。
   */
  protected readonly stage = signal<'loading' | 'reauth' | 'ready' | 'expired' | 'failed'>(
    'loading',
  );
  protected readonly secret = signal<string | null>(null);
  protected readonly qrDataUrl = signal<string | null>(null);
  private readonly submitForm = injectFormSubmission();
  private readonly verificationModel = signal({ code: '' });
  readonly verificationForm = form(this.verificationModel, (path) => {
    required(path.code);
    pattern(path.code, /^\d{6}$/, { error: { kind: 'otpCode' } });
  });
  protected readonly code = this.verificationForm.code().value;
  protected readonly submitting = computed(() => this.verificationForm().submitting());
  /** 会话不满足近期验证：确认身份后重新开始。 */
  protected readonly reauth = injectReauthentication();
  /** 对话框打开期间背后显示"等确认身份"，不闪成加载中。 */
  protected readonly shownStage = computed(() =>
    this.reauth.visible() && this.stage() === 'loading' ? 'reauth' : this.stage(),
  );
  protected readonly copied = this.clipboard.copied;

  private setupId: string | null = null;
  // 二维码异步生成：重新开始或失效之后，上一轮晚到的结果不能再画上去
  private generation = 0;

  /** 按 4 位一组显示密钥，照抄时不容易看串行。 */
  protected readonly groupedSecret = computed(
    () =>
      this.secret()
        ?.match(/.{1,4}/g)
        ?.join(' ') ?? '',
  );

  // 生成待启用密钥是写请求，不放构造函数：组件实例化（含测试装配）不应改变服务端状态。
  ngOnInit(): void {
    this.start();
  }

  /**
   * 开始（或重新开始）一次设置。会话不满足近期验证时服务端要求确认身份，对话框打开期间背后保持
   * "等确认身份"；本人取消时个人设置里视同取消，强制设置页留下重新打开的入口。
   */
  protected start(): void {
    const generation = ++this.generation;
    this.clearSetup();
    this.stage.set('loading');
    let started = false;
    this.reauth
      .execute(() => this.accountService.beginTwoFactorSetup())
      .subscribe({
        next: async (setup) => {
          if (generation !== this.generation) {
            return;
          }
          started = true;
          this.setupId = setup.setupId;
          this.secret.set(setup.secret);
          this.stage.set('ready');
          try {
            const qr = await this.renderQrCode(setup.otpAuthUri);
            if (generation === this.generation) {
              this.qrDataUrl.set(qr);
            }
          } catch {
            // 二维码生成失败时仍可手动输入密钥
          }
        },
        complete: () => {
          if (generation !== this.generation || started) {
            return;
          }
          // 本人关掉了确认身份的对话框
          this.stage.set('reauth');
          if (this.cancellable()) {
            this.cancelled.emit();
          }
        },
        error: (error: unknown) => {
          if (generation !== this.generation) {
            return;
          }
          this.showError(error);
          this.stage.set('failed');
        },
      });
  }

  /** 强制设置页上重新打开确认身份：重新开始，由服务端决定是否仍需确认。 */
  protected retryReauthentication(): void {
    this.start();
  }

  // 剪贴板不可用（非安全上下文等）时用户仍能手动选中复制
  protected copySecret(): void {
    const secret = this.secret();
    if (secret) {
      void this.clipboard.copy(secret);
    }
  }

  protected async submit(): Promise<void> {
    await this.submitForm(
      this.verificationForm,
      this.verificationRoot().nativeElement,
      async () => {
        const setupId = this.setupId;
        if (setupId === null) {
          return;
        }

        const code = this.code().replace(/\s/g, '');
        try {
          // 扫码期间可能跨过了有效期：服务端在确认时再判一次，确认身份（或重新登录）后重发
          const result = await firstValueFrom(
            this.reauth.execute(() => this.accountService.enableTwoFactor(setupId, code)),
            { defaultValue: null },
          );
          // 本人关掉了确认身份的对话框：验证码留在框里，可以再提交
          if (result === null) {
            return;
          }
          this.enabled.emit(result.recoveryCodes);
        } catch (error) {
          if (errorCode(error) === API_ERROR_CODES.twoFactorSetupExpired) {
            // 这一份密钥再也确认不了：不留在页面上，请本人重新开始
            this.generation++;
            this.clearSetup();
            this.stage.set('expired');
            return;
          }
          throw error;
        }
      },
    );
  }

  /** 在浏览器里生成二维码，密钥不经过第三方服务。 */
  protected renderQrCode(otpAuthUri: string): Promise<string> {
    return toDataURL(otpAuthUri, { margin: 1, width: 192 });
  }

  private clearSetup(): void {
    this.setupId = null;
    this.secret.set(null);
    this.qrDataUrl.set(null);
    this.code.set('');
  }

  private showError(error: unknown): void {
    toast.error(this.transloco.translate('common.requestError'), {
      description: applicationErrorMessage(error),
    });
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof ApplicationHttpError ? error.code : undefined;
}
