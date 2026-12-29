import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture } from '@angular/core/testing';
import { Observable, of } from 'rxjs';

import {
  PasskeyOptionsOutputDto,
  TwoFactorLoginOutputDto,
} from '../../../shared/dtos/account-security.dto';
import { TwoFactorMethod } from '../../../shared/dtos/auth.dto';
import { ApplicationHttpError } from '../../errors/application-http-error';

/**
 * 确认身份对话框的测试装配：对话框经 `*hlmDialogPortal` 渲染在 document 上的 CDK 浮层里，
 * 不在调用方的 `fixture.nativeElement` 内，按 id 与 `data-testid` 从 document 上找。
 */
export function reauthenticateForm(): HTMLFormElement | null {
  return document.querySelector<HTMLFormElement>('[data-testid="reauthenticate-form"]');
}

/**
 * 确认身份要用到的 `AuthService` 成员桩：可用方式默认是身份验证器加恢复码，验证、发码与口令确认都直接通过。
 * 调用方把它展开进自己的 `AuthService` 桩里，按需改某个成员的返回值。
 */
export function reauthenticationAuthStub(
  methods: TwoFactorMethod[] = ['authenticator', 'recoveryCode'],
) {
  return {
    getStepUp: vi.fn((): Observable<TwoFactorLoginOutputDto> =>
      of({
        twoFactorMethods: methods,
        defaultTwoFactorMethod: methods[0],
        maskedEmail: 'a***@example.test',
      }),
    ),
    completeStepUp: vi.fn((): Observable<void> => of(undefined)),
    beginStepUpPasskey: vi.fn((): Observable<PasskeyOptionsOutputDto> => of({ options: {} })),
    sendStepUpEmailCode: vi.fn(() => of({ expiresInSeconds: 300, retryAfterSeconds: 60 })),
    verifyPassword: vi.fn((): Observable<void> => of(undefined)),
    signInAgain: vi.fn(),
  };
}

/** 服务端要求确认身份的失败：默认要求近期多因素，没有第二因子的账号是 `Auth:ReauthenticationRequired`。 */
export function reauthenticationRequired(
  code = 'Auth:RecentVerificationRequired',
): ApplicationHttpError {
  return ApplicationHttpError.from(
    new HttpErrorResponse({ status: 403, error: { code, detail: code } }),
  );
}

/** 等对话框关闭并退场（关闭动画结束后才从浮层里移除）；超过约 2 秒仍在时返回 false。 */
export async function reauthenticateClosed(fixture: ComponentFixture<unknown>): Promise<boolean> {
  for (let frame = 0; frame < 120; frame++) {
    await fixture.whenStable();
    if (!reauthenticateForm()) {
      return true;
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  return false;
}

/** 对话框的"取消"按钮；没打开时为 null。 */
export function reauthenticateCancelButton(): HTMLButtonElement | null {
  return (
    reauthenticateForm()?.querySelector<HTMLButtonElement>(
      '[data-testid="reauthenticate-cancel"]',
    ) ?? null
  );
}

/**
 * 对话框当前收哪种凭证：`authenticator`、`passkey`、`email`、`recoveryCode`、`password`、`signInAgain`，
 * 读取可用方式时为 `loading`；没打开时为 null。
 */
export function reauthenticateMethod(): string | null {
  return reauthenticateForm()?.getAttribute('data-method') ?? null;
}

/**
 * 眼下能直接点选的其余方式，按显示顺序：只有一种备选时是底部的「改用…」，两种以上时是展开后的列表
 * （未展开时为空）。
 */
export function reauthenticateAlternatives(): string[] {
  return Array.from(
    reauthenticateForm()?.querySelectorAll<HTMLElement>(
      '[data-testid="reauthenticate-switch"], [data-testid="two-factor-methods"] button',
    ) ?? [],
  ).map((button) => button.dataset['method'] ?? '');
}

/** 对话框里就地显示的拒绝原因（可见的错误元素文字），没有时为空串。 */
export function reauthenticateErrorText(): string {
  const form = reauthenticateForm();
  if (!form) {
    return '';
  }
  return Array.from(form.querySelectorAll<HTMLElement>('hlm-field-error'))
    .filter((element) => !element.hidden)
    .map((element) => element.textContent?.trim() ?? '')
    .join(' ')
    .trim();
}

/** 验证码被拒后"刚用过的码要等新码"的提示文字，没有时为空串。 */
export function reauthenticateCodeReuseHint(): string {
  return (
    reauthenticateForm()
      ?.querySelector<HTMLElement>('[data-testid="reauthenticate-code-reuse-hint"]')
      ?.textContent?.trim() ?? ''
  );
}

/** 切到另一种方式（须在可改用的方式里）：两种以上备选且列表未展开时先点「换一种验证方式」。 */
export async function switchReauthenticationMethod(
  fixture: ComponentFixture<unknown>,
  method: string,
): Promise<void> {
  const form = reauthenticateForm()!;
  form.querySelector<HTMLButtonElement>('[data-testid="reauthenticate-other-methods"]')?.click();
  await fixture.whenStable();
  form
    .querySelector<HTMLButtonElement>(
      `[data-testid="reauthenticate-switch"][data-method="${method}"], ` +
        `[data-testid="two-factor-methods"] button[data-method="${method}"]`,
    )!
    .click();
  await fixture.whenStable();
}

/** 在对话框里输入口令并点"确认"。对话框须处于口令方式。 */
export async function confirmWithPassword(
  fixture: ComponentFixture<unknown>,
  password: string,
): Promise<void> {
  const input = document.getElementById('reauthenticate-password') as HTMLInputElement;
  input.value = password;
  input.dispatchEvent(new Event('input'));
  await fixture.whenStable();
  reauthenticateForm()!
    .querySelector<HTMLButtonElement>('[data-testid="reauthenticate-submit"]')!
    .click();
  await fixture.whenStable();
}

/**
 * 在对话框里输入身份验证器上的验证码；输满 6 位即自动提交。处于其他方式时先切到身份验证器。
 */
export async function confirmWithCode(
  fixture: ComponentFixture<unknown>,
  code: string,
): Promise<void> {
  await fixture.whenStable();
  if (reauthenticateMethod() !== 'authenticator') {
    await switchReauthenticationMethod(fixture, 'authenticator');
  }
  const input = document.getElementById('reauthenticate-code') as HTMLInputElement;
  input.value = code;
  input.dispatchEvent(new Event('input'));
  await fixture.whenStable();
}

/** 在对话框里点"使用通行密钥"（对话框须处于通行密钥方式）；调起浏览器由调用方的确认身份状态负责。 */
export async function confirmWithPasskey(fixture: ComponentFixture<unknown>): Promise<void> {
  reauthenticateForm()!
    .querySelector<HTMLButtonElement>('[data-testid="reauthenticate-submit"]')!
    .click();
  await fixture.whenStable();
}
