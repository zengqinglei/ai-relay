import { inject, Signal, signal, WritableSignal } from '@angular/core';
import { Router } from '@angular/router';
import { lastValueFrom, Observable, Subscription } from 'rxjs';

import { TwoFactorLoginOutputDto } from '../../../shared/dtos/account-security.dto';
import { resendCountdown } from '../../../shared/utils/resend-countdown';
import { API_ERROR_CODES } from '../../errors/api-error-codes';
import { ApplicationHttpError, applicationErrorMessage } from '../../errors/application-http-error';
import { AuthService } from '../../services/auth-service';
import { getPasskey } from '../../webauthn/webauthn';
import {
  classifyWebAuthnError,
  isWebAuthnError,
  WebAuthnFailure,
} from '../../webauthn/webauthn-error';
import { ReauthenticationMethod, ReauthenticationProof } from './reauthenticate-dialog';

/** 验证方式变了（本人在别处停用了因子、组织关了邮箱验证码）：重新取一次可用方式。 */
const METHODS_CHANGED: ReadonlySet<string> = new Set([
  API_ERROR_CODES.twoFactorMethodUnavailable,
  API_ERROR_CODES.passkeyUnavailable,
]);

/**
 * 一个调用方的确认身份状态：对话框的开关、可用方式、在途与就地错误，以及验证通过后要重发的那一次操作。
 * 由 {@link injectReauthentication} 在调用方组件里创建，随组件销毁；对话框经 `[reauth]` 读写它。
 */
export interface Reauthentication {
  /**
   * 发出原请求；服务端要求确认身份时打开对话框，验证通过后原样重发。收到成功值（先于交给订阅方）时关闭对话框，
   * 本人取消时完成而不发出值。
   */
  execute<T>(request: () => Observable<T>): Observable<T>;
  readonly visible: Signal<boolean>;
  /** 验证或重发在途：不再交出新的凭证。 */
  readonly saving: Signal<boolean>;
  /** 正在读取本人此刻可用的第二步方式。 */
  readonly loading: Signal<boolean>;
  /**
   * 本人此刻能用的方式，默认方式在前：要求多因素时是第二步方式（与 OIDC 二次验证页同一组，含恢复码），
   * 没有第二因子的账号只有口令；为空表示只能重新登录。
   */
  readonly methods: Signal<readonly ReauthenticationMethod[]>;
  /** 邮箱验证码能用时，收码地址的打码形式。 */
  readonly maskedEmail: Signal<string | null>;
  /** 对话框里就地显示的原因；对话框在本人改动输入时清掉它。 */
  readonly error: WritableSignal<string | null>;
  /** 就地显示的原因是身份验证器的码不对：可能是刚用过的码，对话框据此提示等待新码。 */
  readonly codeRejected: Signal<boolean>;
  /** 通行密钥在浏览器这一侧没成（本人取消、认证器失败）：对话框按归类给出本地化说明。 */
  readonly passkeyFailure: WritableSignal<WebAuthnFailure | null>;
  /** 这一次确认是否已经发过邮箱验证码。 */
  readonly emailSent: Signal<boolean>;
  readonly sendingEmail: Signal<boolean>;
  /** 距可以重发还剩的秒数。 */
  readonly resendRemaining: Signal<number>;
  /** 把验证码发到本人的邮箱；默认方式是邮箱验证码时打开即发。 */
  sendEmailCode(): void;

  /**
   * 处理一次失败。服务端要求确认身份时打开对话框、按要求给出方式并记下 `retry`；返回 `false` 表示与确认身份无关，
   * 由调用方照常处理，此时对话框已关闭。
   */
  handleError(error: unknown, retry: () => void): boolean;
  /** 对话框交出凭证：验证通过后重发挂起的操作；没通过时原因留在对话框里。 */
  confirm(proof: ReauthenticationProof): void;
  /** 本人选择用通行密钥验证（须在点击里调用，浏览器要求用户手势）。 */
  confirmWithPasskey(): void;
  /** 操作成功：关闭对话框，清掉挂起的重发。 */
  complete(): void;
  /** 对话框开关变化；本人关掉时放弃挂起的操作。 */
  setVisible(visible: boolean): void;
  /** 本人选择重新登录：退出后回到登录页，登录成功回到 `returnUrl`（默认当前页面）。 */
  signInAgain(returnUrl?: string): void;
}

/**
 * 确认身份的调用约定：先照常提交原操作，服务端以下面三种码要求确认身份时才打开对话框，验证通过后原样重发：
 * - `Auth:RecentVerificationRequired`：要求近期多因素，对话框取本人可用的第二步方式
 *   （`GET /api/v1/auth/step-up`），验证经 `POST /api/v1/auth/step-up` 把当前会话就地升为多因素；
 * - `Auth:ReauthenticationRequired`：没有第二因子的账号超出有效期，对话框只给口令；
 * - `Auth:SignInAgainRequired`：没有可在页面内出示的凭证，只能重新登录。
 *
 * 请求体不带任何证明：验证改变的是会话本身，有效期内的后续敏感操作不再询问。
 */
export function injectReauthentication(): Reauthentication {
  const authService = inject(AuthService);
  const router = inject(Router);

  const visible = signal(false);
  const saving = signal(false);
  const loading = signal(false);
  const methods = signal<readonly ReauthenticationMethod[]>([]);
  const maskedEmail = signal<string | null>(null);
  const error = signal<string | null>(null);
  const codeRejected = signal(false);
  const passkeyFailure = signal<WebAuthnFailure | null>(null);
  const emailSent = signal(false);
  const sendingEmail = signal(false);
  const resend = resendCountdown();
  let cancelRequest: (() => void) | null = null;
  let pending: (() => void) | null = null;
  // 每打开（或关闭）一次加一：上一次晚到的方式、验证与发码结果作废
  let session = 0;

  const clearError = (): void => {
    error.set(null);
    codeRejected.set(false);
    passkeyFailure.set(null);
  };

  const showFailure = (failure: unknown): void => {
    error.set(applicationErrorMessage(failure));
  };

  const reset = (): void => {
    session++;
    pending = null;
    saving.set(false);
    loading.set(false);
    clearError();
    emailSent.set(false);
    sendingEmail.set(false);
    resend.stop();
  };

  const complete = (): void => {
    reset();
    visible.set(false);
  };

  const sendEmailCode = (): void => {
    if (sendingEmail() || resend.remaining() > 0) {
      return;
    }
    const current = session;
    sendingEmail.set(true);
    error.set(null);
    authService.sendStepUpEmailCode().subscribe({
      next: (result) => {
        if (current !== session) return;
        sendingEmail.set(false);
        emailSent.set(true);
        resend.start(result.retryAfterSeconds);
      },
      error: (failure: unknown) => {
        if (current !== session) return;
        sendingEmail.set(false);
        showFailure(failure);
      },
    });
  };

  // 默认方式在前，其余按系统顺序（恢复码在最后）
  const applyStepUp = (context: TwoFactorLoginOutputDto): void => {
    const available = context.twoFactorMethods;
    const preferred = available.includes(context.defaultTwoFactorMethod)
      ? context.defaultTwoFactorMethod
      : available[0];
    methods.set(preferred ? [preferred, ...available.filter((item) => item !== preferred)] : []);
    maskedEmail.set(context.maskedEmail ?? null);
    if (preferred === 'email' && !emailSent()) {
      sendEmailCode();
    }
  };

  const loadStepUp = (): void => {
    const current = session;
    loading.set(true);
    authService.getStepUp().subscribe({
      next: (context) => {
        if (current !== session) return;
        loading.set(false);
        applyStepUp(context);
      },
      error: (failure: unknown) => {
        if (current !== session) return;
        // 开着第二步却此刻都用不了（锁定等）：就地说明原因，只留重新登录
        loading.set(false);
        methods.set([]);
        showFailure(failure);
      },
    });
  };

  // 验证通过：会话已刷新，重发原操作；结果由原操作的订阅方处理
  const verified = (current: number): void => {
    if (current !== session || !pending) {
      return;
    }
    pending();
  };

  const rejected = (current: number, failure: unknown, codeProof: boolean): void => {
    if (current !== session) {
      return;
    }
    saving.set(false);
    showFailure(failure);
    const code = failure instanceof ApplicationHttpError ? failure.code : undefined;
    codeRejected.set(codeProof && code === API_ERROR_CODES.twoFactorCodeInvalid);
    if (code !== undefined && METHODS_CHANGED.has(code)) {
      loadStepUp();
    }
  };

  const handleError = (failure: unknown, retry: () => void): boolean => {
    saving.set(false);
    const code = failure instanceof ApplicationHttpError ? failure.code : undefined;
    if (
      code !== API_ERROR_CODES.recentVerificationRequired &&
      code !== API_ERROR_CODES.reauthenticationRequired &&
      code !== API_ERROR_CODES.signInAgainRequired
    ) {
      complete();
      return false;
    }

    reset();
    pending = retry;
    methods.set(code === API_ERROR_CODES.reauthenticationRequired ? ['password'] : []);
    maskedEmail.set(null);
    visible.set(true);
    if (code === API_ERROR_CODES.recentVerificationRequired) {
      loadStepUp();
    }
    return true;
  };

  return {
    visible: visible.asReadonly(),
    saving: saving.asReadonly(),
    loading: loading.asReadonly(),
    methods: methods.asReadonly(),
    maskedEmail: maskedEmail.asReadonly(),
    error,
    codeRejected: codeRejected.asReadonly(),
    passkeyFailure,
    emailSent: emailSent.asReadonly(),
    sendingEmail: sendingEmail.asReadonly(),
    resendRemaining: resend.remaining,
    sendEmailCode,

    execute<T>(request: () => Observable<T>): Observable<T> {
      return new Observable<T>((subscriber) => {
        const subscriptions = new Subscription();
        const cancel = () => subscriber.complete();
        cancelRequest = cancel;
        const attempt = () => {
          subscriptions.add(
            request().subscribe({
              // 先收起对话框再交出值：`firstValueFrom` 等调用方收到第一个值就同步退订，等不到 complete
              next: (value) => {
                complete();
                subscriber.next(value);
              },
              complete: () => {
                complete();
                subscriber.complete();
              },
              error: (failure) => {
                if (!handleError(failure, attempt)) subscriber.error(failure);
              },
            }),
          );
        };
        attempt();
        return () => {
          subscriptions.unsubscribe();
          if (cancelRequest === cancel) cancelRequest = null;
        };
      });
    },

    handleError,

    confirm(proof) {
      if (!pending || saving()) {
        return;
      }
      const current = session;
      saving.set(true);
      clearError();
      const verification =
        'password' in proof
          ? authService.verifyPassword(proof.password)
          : authService.completeStepUp(proof);
      verification.subscribe({
        next: () => verified(current),
        error: (failure: unknown) => rejected(current, failure, 'code' in proof),
      });
    },

    confirmWithPasskey() {
      if (!pending || saving()) {
        return;
      }
      const current = session;
      saving.set(true);
      clearError();
      void (async () => {
        try {
          const { options } = await lastValueFrom(authService.beginStepUpPasskey());
          const passkey = await getPasskey(options);
          await lastValueFrom(authService.completeStepUp({ passkey }));
        } catch (failure) {
          if (isWebAuthnError(failure)) {
            if (current === session) {
              saving.set(false);
              passkeyFailure.set(classifyWebAuthnError(failure));
            }
            return;
          }
          rejected(current, failure, false);
          return;
        }
        verified(current);
      })();
    },

    complete,

    setVisible(value) {
      if (!value) {
        cancelRequest?.();
        reset();
      }
      visible.set(value);
    },

    signInAgain(returnUrl = router.url) {
      pending = null;
      authService.signInAgain(returnUrl);
    },
  };
}
