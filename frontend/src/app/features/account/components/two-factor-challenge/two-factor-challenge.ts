import { DOCUMENT } from '@angular/common';
import {
  ElementRef,
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { maxLength, FormField, form, required, pattern } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideFingerprint, lucideShieldCheck } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckbox } from '@spartan-ng/helm/checkbox';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { Observable, lastValueFrom } from 'rxjs';

import { API_ERROR_CODES } from '../../../../core/errors/api-error-codes';
import {
  ApplicationHttpError,
  applicationErrorMessage,
} from '../../../../core/errors/application-http-error';
import { injectFormSubmission } from '../../../../core/validation/form-submission';
import { getPasskey, passkeySupport } from '../../../../core/webauthn/webauthn';
import {
  classifyWebAuthnError,
  isWebAuthnError,
  WebAuthnFailure,
} from '../../../../core/webauthn/webauthn-error';
import { OtpCodeInput } from '../../../../shared/components/otp-code-input/otp-code-input';
import { TwoFactorMethodList } from '../../../../shared/components/two-factor-method-list/two-factor-method-list';
import {
  PasskeyOptionsOutputDto,
  TwoFactorLoginInputDto,
  TwoFactorLoginOutputDto,
} from '../../../../shared/dtos/account-security.dto';
import { TwoFactorMethod } from '../../../../shared/dtos/auth.dto';
import { resendCountdown } from '../../../../shared/utils/resend-countdown';
import { AccountService } from '../../services/account-service';

/**
 * 登录第二步：本人此刻能用的方式与默认方式。待完成的登录本身由服务端的 HttpOnly 临时 Cookie 表明，
 * 页面脚本拿不到、也不需要它。
 */
export interface TwoFactorPrompt {
  rememberDeviceDays?: number;
  /** 能用的方式，按系统顺序，恢复码在最后。 */
  methods: TwoFactorMethod[];
  /** 直接给出的方式。 */
  defaultMethod: TwoFactorMethod;
  /** 邮箱验证码能用时，收码地址的打码形式。 */
  maskedEmail: string | null;
}

/** 从待完成登录的上下文取出第二步。 */
export function twoFactorPromptOf(context: TwoFactorLoginOutputDto): TwoFactorPrompt {
  const methods: TwoFactorMethod[] = context.twoFactorMethods.length
    ? context.twoFactorMethods
    : ['authenticator'];
  return {
    methods,
    defaultMethod: context.defaultTwoFactorMethod ?? methods[0],
    maskedEmail: context.maskedEmail ?? null,
    rememberDeviceDays: context.rememberDeviceDays,
  };
}

/** 第二步的服务端入口：登录第二步与二次验证共用本组件，只是入口不同。 */
export interface TwoFactorChallengeApi {
  /** 提交一种方式的凭证；通过即完成。 */
  complete(input: TwoFactorLoginInputDto): Observable<void>;
  /** 取用通行密钥验证的断言选项。 */
  beginPasskey(): Observable<PasskeyOptionsOutputDto>;
  /** 把验证码发到本人的邮箱。 */
  sendEmailCode(): ReturnType<AccountService['sendTwoFactorEmailCode']>;
}

/**
 * 离开第二步：本人选择返回（`back`）；待完成的登录已到期（`expired`，可能是另一个标签页已经完成了它）；
 * 账号此刻不能登录（`ended`，锁定或停用）。后两种带上服务端给出的原因（已本地化）。
 */
export type TwoFactorExit = { reason: 'back' } | { reason: 'expired' | 'ended'; message: string };

const INPUT_IDS: Record<TwoFactorMethod, string> = {
  passkey: 'two-factor-passkey',
  authenticator: 'two-factor-code',
  email: 'two-factor-email-code',
  recoveryCode: 'two-factor-recovery-code',
};
const ERROR_ID = 'two-factor-error';

/** 这次第二步已经无法继续的错误：遇到它们回到密码那一步，其余就地说明、可以重试。 */
const SECOND_STEP_ENDED: ReadonlySet<string> = new Set([
  API_ERROR_CODES.twoFactorChallengeExpired,
  API_ERROR_CODES.userLockedOut,
  API_ERROR_CODES.userTemporarilyLockedOut,
  API_ERROR_CODES.userDisabled,
]);
const REUSE_HINT_ID = 'two-factor-code-reuse-hint';

/**
 * 登录第二步：直接给出默认方式（本人首选，否则按 通行密钥 → 身份验证器 → 邮箱验证码 的顺序），不先让本人选；
 * 通过后由宿主页（第二步页）建立会话上下文；待完成的登录到期或次数用完时交给宿主页处理。
 *
 * 换方式的入口在下方：只有一种备选时直接写明（如"改用恢复码"），两种以上时折叠成"换一种验证方式"，
 * 展开后列出其余方式，恢复码在最后。邮箱验证码在用到时才发：默认就是它，或本人切换过来。
 *
 * 通行密钥只给一个按钮，本人点了才调起浏览器（不自动弹出：浏览器要求用户手势，也不该一进来就弹系统对话框）；
 * 每次点击重新取一份断言选项。没通过、本人取消或这次仪式已失效时就地说明，可以再点一次或换一种方式。
 *
 * 码不对时就地说明（服务端给出的原因，例如同一个码刚用过、要等下一个），清空输入并把焦点放回去；
 * 说明留到本人开始重输。输满 6 位自动提交，同一个码只交一次。
 */
@Component({
  selector: 'app-two-factor-challenge',
  // prettier-ignore
  imports: [FormField,
    NgIcon,
    HlmButton,
    HlmCheckbox,
    ...HlmFieldImports,
    HlmInput,
    HlmSpinner,
    OtpCodeInput,
    TwoFactorMethodList,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideFingerprint, lucideShieldCheck })],
  templateUrl: './two-factor-challenge.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TwoFactorChallenge {
  private readonly verificationRoot =
    viewChild.required<ElementRef<HTMLElement>>('verificationRoot');
  private readonly accountService = inject(AccountService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly codeInput = viewChild(OtpCodeInput);

  /** 待完成登录的可用方式。 */
  readonly prompt = input.required<TwoFactorPrompt>();
  /** 服务端入口；默认是登录第二步（凭临时 Cookie），二次验证页换成自己的入口。 */
  readonly api = input<TwoFactorChallengeApi>({
    complete: (value) => this.accountService.completeTwoFactorLogin(value),
    beginPasskey: () => this.accountService.beginTwoFactorPasskey(),
    sendEmailCode: () => this.accountService.sendTwoFactorEmailCode(),
  });
  /**
   * 宿主页正在收尾（读当前用户、建立会话上下文或整页离开）。`completed` 不等收尾完成：
   * 本组件的验证请求一回来就复位，没有这一项的话，按钮会在页面跳走前恢复可点。
   */
  readonly finishing = input(false);
  /** 第二步通过，会话已下发。 */
  readonly completed = output<void>();
  /** 离开第二步（本人选择返回，或这次第二步已经无法继续），带上原因。 */
  readonly cancelled = output<TwoFactorExit>();

  /** 当前用的方式；换了一次第二步时回到它的默认方式。 */
  protected readonly method = linkedSignal(() => this.prompt().defaultMethod);
  protected readonly rememberDevice = signal(false);
  protected readonly rememberDeviceDays = computed(() => {
    const method = this.method();
    return method === 'authenticator' || method === 'passkey'
      ? (this.prompt().rememberDeviceDays ?? 0)
      : 0;
  });
  private readonly rememberDeviceInput = computed(() =>
    this.rememberDeviceDays() > 0 && this.rememberDevice() ? { rememberDevice: true } : {},
  );
  /** 其余能换的方式，按系统顺序。 */
  protected readonly alternatives = computed(() =>
    this.prompt().methods.filter((method) => method !== this.method()),
  );
  /** 两种以上备选时，"换一种验证方式"列表是否展开。 */
  protected readonly showAlternatives = signal(false);
  private readonly submitForm = injectFormSubmission();
  private readonly verificationModel = signal({ value: '' });
  readonly verificationForm = form(this.verificationModel, (path) => {
    maxLength(path.value, 64);
    required(path.value);
    pattern(path.value, /^\d{6}$/, {
      when: () => this.method() !== 'recoveryCode',
      error: { kind: 'otpCode' },
    });
  });
  protected readonly value = this.verificationForm.value().value;
  /** 本组件的验证请求在途。 */
  protected readonly submitting = signal(false);
  /** 验证请求在途或登录页收尾中：提交入口禁用并显示加载。 */
  protected readonly busy = computed(
    () => this.submitting() || this.verificationForm().submitting() || this.finishing(),
  );
  /** 码被拒或发不出码的原因（服务端已本地化），显示在输入框下方。 */
  protected readonly error = signal<string | null>(null);
  /** 被拒的是码本身（不是方式不能用）。 */
  protected readonly codeRejected = signal(false);
  /** 最近提交过的值：输满自动提交与回车同时到达时只交一次，改动输入后才允许再交。 */
  private submittedValue: string | null = null;
  /** 这一次第二步是否已经发过邮箱验证码。 */
  protected readonly emailSent = signal(false);
  protected readonly sendingEmail = signal(false);
  protected readonly resend = resendCountdown();

  /** 通行密钥在浏览器这一侧没成（本人取消或认证器失败）：按归类给出说明，不显示浏览器原文。 */
  protected readonly passkeyFailure = signal<WebAuthnFailure | null>(null);
  /** 浏览器此刻能不能用通行密钥（不支持或不在安全上下文时按钮不可用，并说明原因）。 */
  protected readonly passkeySupport = passkeySupport();

  protected readonly inputIds = INPUT_IDS;
  protected readonly errorId = ERROR_ID;
  protected readonly reuseHintId = REUSE_HINT_ID;

  /** 身份验证器的码被拒：同一个码只能用一次，提示刚用过的要等新码（邮箱验证码与恢复码不会这样）。 */
  protected readonly showReuseHint = computed(
    () => this.codeRejected() && this.method() === 'authenticator',
  );
  protected readonly codeDescribedBy = computed(() => {
    if (!this.error()) {
      return null;
    }
    return this.showReuseHint() ? `${ERROR_ID} ${REUSE_HINT_ID}` : ERROR_ID;
  });

  constructor() {
    // 默认就是邮箱验证码：进来即发，不用本人再点一次（首次渲染之后输入已就位）
    afterNextRender(() => {
      if (this.method() === 'email') {
        void this.sendEmailCode();
      }
    });
  }

  /** 换到另一种方式：清掉输入与说明，收起列表，焦点落到新方式的输入框。 */
  protected selectMethod(method: TwoFactorMethod): void {
    this.method.set(method);
    this.showAlternatives.set(false);
    this.setValue('');
    this.error.set(null);
    this.codeRejected.set(false);
    this.passkeyFailure.set(null);
    if (method === 'email' && !this.emailSent()) {
      void this.sendEmailCode();
    }
    this.focusInput();
  }

  protected onValueChange(value: string): void {
    this.submittedValue = null;
    // 清空不算改动：被拒后由本组件清空，说明要留到本人开始重输
    if (value.length > 0) {
      this.error.set(null);
      this.codeRejected.set(false);
    }
  }

  /** 把验证码发到本人的邮箱；发码间隔内重发由倒计时挡住，服务端也会拒绝。 */
  protected async sendEmailCode(): Promise<void> {
    if (this.sendingEmail() || this.resend.remaining() > 0) {
      return;
    }

    this.sendingEmail.set(true);
    this.error.set(null);
    try {
      const result = await lastValueFrom(this.api().sendEmailCode());
      this.emailSent.set(true);
      this.resend.start(result.retryAfterSeconds);
    } catch (error) {
      // 只有这次第二步已经无法继续（凭据过期、账号锁定或停用）才回到密码那一步；
      // 发信失败、发得太频繁、方式此刻不能用都不作废挑战：就地说明，本人可以稍后重发或换一种方式
      if (error instanceof ApplicationHttpError && SECOND_STEP_ENDED.has(error.code ?? '')) {
        this.leave(error);
        return;
      }
      this.error.set(applicationErrorMessage(error));
    } finally {
      this.sendingEmail.set(false);
    }
  }

  protected async submit(): Promise<void> {
    await this.submitForm(
      this.verificationForm,
      this.verificationRoot().nativeElement,
      async () => {
        if (this.finishing() || this.submitting() || this.value() === this.submittedValue) {
          return;
        }

        this.submittedValue = this.value();
        try {
          await lastValueFrom(this.api().complete(this.loginInput()));
          this.completed.emit();
        } catch (error) {
          const code = error instanceof ApplicationHttpError ? error.code : undefined;
          // 只有这次第二步已经无法继续（凭据过期、账号锁定或停用）才回到密码那一步
          if (code !== undefined && SECOND_STEP_ENDED.has(code)) {
            this.leave(error);
            return;
          }

          // 凭据拒绝仍清空重输；其余可定位字段交共同入口，且允许用同一码重试。
          if (
            code !== API_ERROR_CODES.twoFactorCodeInvalid &&
            error instanceof ApplicationHttpError &&
            error.details.some((item) => item.field && item.detail)
          ) {
            this.submittedValue = null;
            throw error;
          }
          this.error.set(applicationErrorMessage(error));
          if (code === API_ERROR_CODES.twoFactorCodeInvalid) {
            // 码不对：清空重输
            this.codeRejected.set(true);
            this.setValue('');
            this.focusInput();
            return;
          }

          // 方式此刻不能用、邮箱码已失效、网络错误或服务端故障：挑战仍有效，就地说明，同一个码也可以再提交一次
          this.submittedValue = null;
          this.focusInput();
        }
      },
      undefined,
      { code: this.verificationForm.value, recoveryCode: this.verificationForm.value },
    );
  }

  /** 用通行密钥完成第二步：本人点击后取断言选项、调起浏览器，再交回断言。 */
  protected async verifyWithPasskey(): Promise<void> {
    if (this.busy() || this.passkeySupport !== 'supported') {
      return;
    }

    this.submitting.set(true);
    this.error.set(null);
    this.passkeyFailure.set(null);
    try {
      const { options } = await lastValueFrom(this.api().beginPasskey());
      const passkey = await getPasskey(options);
      await lastValueFrom(this.api().complete({ passkey, ...this.rememberDeviceInput() }));
      this.completed.emit();
    } catch (error) {
      const code = error instanceof ApplicationHttpError ? error.code : undefined;
      if (code !== undefined && SECOND_STEP_ENDED.has(code)) {
        this.leave(error);
        return;
      }
      if (isWebAuthnError(error)) {
        this.passkeyFailure.set(classifyWebAuthnError(error));
      } else {
        // 没通过、这次仪式已失效（再点一次即换一份选项）、方式此刻不能用、网络问题：挑战仍有效，就地说明
        this.error.set(applicationErrorMessage(error));
      }
      this.focusInput();
    } finally {
      this.submitting.set(false);
    }
  }

  private loginInput(): TwoFactorLoginInputDto {
    const value = this.value();
    switch (this.method()) {
      case 'recoveryCode':
        return { recoveryCode: value };
      case 'email':
        return { emailCode: value.replace(/\s/g, '') };
      default:
        return { code: value.replace(/\s/g, ''), ...this.rememberDeviceInput() };
    }
  }

  // 待完成的登录已到期（含次数用完）或账号被锁：这一步已经无法继续，交给宿主页决定去哪里并提示原因。
  // 到期可能是另一个标签页已经完成了这次登录，宿主页先确认是否已登录
  private leave(error: unknown): void {
    const expired =
      error instanceof ApplicationHttpError &&
      error.code === API_ERROR_CODES.twoFactorChallengeExpired;
    this.cancelled.emit({
      reason: expired ? 'expired' : 'ended',
      message: applicationErrorMessage(error),
    });
  }

  private setValue(value: string): void {
    this.value.set(value);
    // 被拒可能与本次输入发生在同一轮变更检测之内：绑定看不出值变过，直接清空输入组件本身
    if (value === '') {
      this.codeInput()?.value.set('');
    }
    this.submittedValue = null;
  }

  // 切换方式或输错清空后，焦点回到当前的真实输入框
  private focusInput(): void {
    const id = INPUT_IDS[this.method()];
    afterNextRender(() => this.document.getElementById(id)?.focus(), {
      injector: this.injector,
    });
  }
}
