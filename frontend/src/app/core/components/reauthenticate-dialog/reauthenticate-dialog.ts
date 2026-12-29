import { DOCUMENT } from '@angular/common';
import {
  ElementRef,
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { pattern, form, FormField, maxLength, required, validate } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideFingerprint } from '@ng-icons/lucide';
import { BrnDialogState } from '@spartan-ng/brain/dialog';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';

import { OtpCodeInput } from '../../../shared/components/otp-code-input/otp-code-input';
import { TwoFactorMethodList } from '../../../shared/components/two-factor-method-list/two-factor-method-list';
import { ImeGuard } from '../../../shared/directives/ime-guard';
import { TwoFactorMethod } from '../../../shared/dtos/auth.dto';
import { injectFormSubmission } from '../../validation/form-submission';
import { PASSWORD_MAX_LENGTH } from '../../validation/password-rule';
import { isSubmittedInvalid } from '../../validation/submit-error-state-matcher';
import { DialogClose } from '../dialog-close/dialog-close';

import type { Reauthentication } from './reauthentication';

/** 确认是本人的方式：第二步方式（与登录第二步、OIDC 二次验证页同一组），或没有第二因子时的口令。 */
export type ReauthenticationMethod = TwoFactorMethod | 'password';

/** 对话框交出的凭证：恰好一种。通行密钥由确认身份状态在点击里调起浏览器，不经这里。 */
// prettier-ignore
export type ReauthenticationProof =
  | { readonly password: string }
  | { readonly code: string }
  | { readonly emailCode: string }
  | { readonly recoveryCode: string };

/** 对话框当前收哪种凭证；`signInAgain` 表示没有可在页面内出示的凭证，只能重新登录。 */
type Method = ReauthenticationMethod | 'signInAgain';

const CODE_PATTERN = /^\d{6}$/;
const INPUT_IDS: Record<ReauthenticationMethod, string> = {
  password: 'reauthenticate-password',
  authenticator: 'reauthenticate-code',
  email: 'reauthenticate-email-code',
  recoveryCode: 'reauthenticate-recovery-code',
  passkey: 'reauthenticate-passkey',
};
const CODE_DESCRIPTION_ID = 'reauthenticate-code-description';
const ERROR_ID = 'reauthenticate-error';
const CODE_REUSE_HINT_ID = 'reauthenticate-code-reuse-hint';

/**
 * 「确认是你本人」：敏感操作在会话不满足近期验证时由服务端要求，调用方经 `injectReauthentication` 打开它，
 * 验证通过后原请求自动重发。
 *
 * 方式由服务端决定（{@link Reauthentication.methods}）：要求多因素时是本人已有的第二步方式——身份验证器、通行密钥、
 * 邮箱验证码（先发再填）、恢复码，默认方式直接给出；换方式与登录第二步同一规则：只有一种备选时直接写明，
 * 两种以上时收成「换一种验证方式」，展开后列出其余方式。没有第二因子的账号只给口令；
 * 都没有时只能重新登录。验证码不对、锁定等原因就地显示，对话框保持打开；切换方式、关闭或成功后清掉已输入的内容。
 */
@Component({
  selector: 'app-reauthenticate-dialog',
  // 内容经浮层渲染在 body 上，宿主本身不占位：放在 gap 布局里（如账户与安全页的各节之间）不多出一道间距
  host: { class: 'hidden' },
  // prettier-ignore
  imports: [ImeGuard, DialogClose,
    FormField,
    HlmButton,
    HlmInput,
    HlmSkeleton,
    HlmSpinner,
    NgIcon,
    OtpCodeInput,
    TwoFactorMethodList,
    ...HlmDialogImports,
    ...HlmFieldImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideFingerprint })],
  templateUrl: './reauthenticate-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReauthenticateDialog {
  private readonly reauthFormRoot = viewChild<ElementRef<HTMLElement>>('reauthFormRoot');
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  /** 调用方的确认身份状态（`injectReauthentication()`）：开关、方式、在途与错误都从这里读。 */
  readonly reauth = input.required<Reauthentication>();
  /** 针对具体操作的说明；留空时用通用说明。 */
  readonly description = input('');
  /** 选择重新登录后回到的站内地址；默认当前页面。 */
  readonly signInAgainReturnUrl = input<string | undefined>(undefined);
  /** 本人关掉了对话框（取消或 Esc）：挂起的操作已放弃。 */
  readonly dismissed = output<void>();

  protected readonly visible = computed(() => this.reauth().visible());
  protected readonly saving = computed(() => this.reauth().saving());
  protected readonly loading = computed(() => this.reauth().loading());
  protected readonly error = computed(() => this.reauth().error());
  protected readonly passkeyFailure = computed(() => this.reauth().passkeyFailure());
  protected readonly maskedEmail = computed(() => this.reauth().maskedEmail());

  /** 本人改选的方式；不在可选方式里（方式重新取过）时回到默认。 */
  private readonly chosen = signal<ReauthenticationMethod | null>(null);

  protected readonly method = computed<Method>(() => {
    const methods = this.reauth().methods();
    const chosen = this.chosen();
    return chosen && methods.includes(chosen) ? chosen : (methods[0] ?? 'signInAgain');
  });

  /** 可以改用的其余方式，按服务端给出的顺序。 */
  protected readonly alternatives = computed(() =>
    this.reauth()
      .methods()
      .filter((method) => method !== this.method()),
  );

  /**
   * 展开列表里的方式：列表占住正文，含当前方式以便原路返回；
   * 口令只在账号没有第二因子时单独出现，不会与其他方式并列。
   */
  protected readonly listedMethods = computed(() =>
    this.reauth()
      .methods()
      .filter((method): method is TwoFactorMethod => method !== 'password'),
  );
  /** 能换方式（读取中按可换处理，读到后不再跳高）时定高，只有一种方式时高度随内容。 */
  protected readonly switchable = computed(
    () => this.loading() || this.reauth().methods().length > 1,
  );
  /** 两种以上备选时，方式列表是否展开。 */
  protected readonly showAlternatives = signal(false);

  /** 第二步方式都用不了时可以重新登录（重新登录也要过第二步）；只给口令时不给这条后路。 */
  protected readonly offerSignInAgain = computed(
    () => this.method() !== 'signInAgain' && this.method() !== 'password',
  );

  private readonly submitForm = injectFormSubmission();
  private readonly formModel = signal({ password: '', code: '', recoveryCode: '' });
  // 只做必填与长度的快速反馈；凭证对不对由服务端判定，被拒的原因作为该字段的错误显示
  protected readonly reauthForm = form(this.formModel, (path) => {
    required(path.password, { when: () => this.method() === 'password' });
    maxLength(path.password, PASSWORD_MAX_LENGTH);
    validate(path.password, () => {
      const message = this.error();
      return message ? { kind: 'credentialRejected', message } : null;
    });
    required(path.code, { when: () => this.isCode() });
    pattern(path.code, CODE_PATTERN, { when: () => this.isCode(), error: { kind: 'otpCode' } });
    required(path.recoveryCode, { when: () => this.method() === 'recoveryCode' });
    maxLength(path.recoveryCode, 64);
  });

  protected readonly code = this.reauthForm.code().value;
  private readonly codeInput = viewChild(OtpCodeInput);
  /** 最近交出的验证码：输满自动提交与回车提交同时到达时只交一次，改动输入后才允许再交。 */
  private submittedCode: string | null = null;

  protected readonly inputIds = INPUT_IDS;
  protected readonly codeDescriptionId = CODE_DESCRIPTION_ID;
  protected readonly errorId = ERROR_ID;
  protected readonly codeReuseHintId = CODE_REUSE_HINT_ID;
  protected readonly showCodeReuseHint = computed(
    () => !!this.error() && this.reauth().codeRejected() && this.method() === 'authenticator',
  );
  protected readonly codeDescribedBy = computed(() => {
    if (!this.error()) {
      return isSubmittedInvalid(this.reauthForm.code) ? null : CODE_DESCRIPTION_ID;
    }
    return this.showCodeReuseHint() ? `${ERROR_ID} ${CODE_REUSE_HINT_ID}` : ERROR_ID;
  });

  constructor() {
    // 方式变了（本人切换，或服务端重新给出）：清掉另一种已输入的内容
    effect(() => {
      this.method();
      untracked(() => {
        this.clearInputs();
        this.presentError();
      });
    });
    // 凭证被拒：口令留着让本人改，验证码清空重输；错误不随清空消失，焦点回到输入框
    effect(() => {
      if (this.error()) {
        untracked(() => this.presentError());
      }
    });
  }

  /** 桥接 hlm-dialog 声明式 state；关闭时清掉已输入的内容与本人的选择。 */
  protected onDialogStateChange(state: BrnDialogState): void {
    if (state !== 'open') {
      this.chosen.set(null);
      this.showAlternatives.set(false);
      this.clearInputs();
    }
  }

  protected dismiss(): void {
    this.reauth().setVisible(false);
    this.dismissed.emit();
  }

  protected selectMethod(method: ReauthenticationMethod): void {
    const reauth = this.reauth();
    this.chosen.set(method);
    this.showAlternatives.set(false);
    reauth.error.set(null);
    reauth.passkeyFailure.set(null);
    if (method === 'email' && !reauth.emailSent()) {
      reauth.sendEmailCode();
    }
    this.focus(INPUT_IDS[method]);
  }

  protected signInAgain(): void {
    this.reauth().signInAgain(this.signInAgainReturnUrl());
  }

  protected clearError(): void {
    this.reauth().error.set(null);
  }

  protected onCodeChange(value: string): void {
    this.submittedCode = null;
    // 清空不算改动：被拒后由本组件清空验证码，错误要留到本人开始重输
    if (value.length > 0) {
      this.clearError();
    }
  }

  protected confirm(): void {
    switch (this.method()) {
      case 'password':
        void this.submit(() => ({ password: this.formModel().password }));
        return;
      case 'recoveryCode':
        void this.submit(() => ({ recoveryCode: this.formModel().recoveryCode.trim() }));
        return;
      case 'authenticator':
      case 'email':
        void this.submitCode();
        return;
      case 'passkey':
        if (!this.saving()) {
          this.reauth().passkeyFailure.set(null);
          this.reauth().confirmWithPasskey();
        }
        return;
      case 'signInAgain':
        this.signInAgain();
        return;
    }
  }

  protected async submitCode(): Promise<void> {
    if (this.code() === this.submittedCode) return;
    await this.submit(() => {
      const code = this.code();
      this.submittedCode = code;
      if (this.method() === 'email') {
        return { emailCode: code };
      }
      return { code };
    });
  }

  private async submit(proof: () => ReauthenticationProof): Promise<void> {
    const root = this.reauthFormRoot()?.nativeElement;
    if (this.saving() || !root) return;
    await this.submitForm(this.reauthForm, root, async () => {
      this.reauth().confirm(proof());
    });
  }

  private isCode(): boolean {
    const method = this.method();
    return method === 'authenticator' || method === 'email';
  }

  private presentError(): void {
    if (!this.error()) {
      return;
    }
    const method = this.method();
    if (method === 'signInAgain') {
      return;
    }
    if (method === 'password') {
      this.reauthForm().markAsTouched();
    } else if (this.isCode()) {
      this.clearCode();
    }
    this.focus(INPUT_IDS[method]);
  }

  private clearInputs(): void {
    this.formModel.set({ password: '', code: '', recoveryCode: '' });
    this.reauthForm().reset();
    this.clearCode();
  }

  // 被拒可能与本次输入发生在同一轮变更检测之内：绑定看不出值变过，直接清空输入组件本身
  private clearCode(): void {
    this.code.set('');
    this.codeInput()?.value.set('');
    this.submittedCode = null;
  }

  // 对话框内容渲染在浮层里，按 id 找真实输入框；渲染完成后再聚焦
  private focus(id: string): void {
    afterNextRender(() => this.document.getElementById(id)?.focus(), {
      injector: this.injector,
    });
  }
}
