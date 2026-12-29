import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { toDataURL } from 'qrcode';
import { of, Subject, throwError } from 'rxjs';

import {
  confirmWithCode,
  confirmWithPassword,
  reauthenticateCancelButton,
  reauthenticateClosed,
  reauthenticateForm,
  reauthenticateMethod,
  reauthenticationAuthStub,
} from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { ApplicationHttpError } from '../../../../core/errors/application-http-error';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AuthService } from '../../../../core/services/auth-service';
import {
  renderSubmission,
  rejectedField,
} from '../../../../core/validation/form-submission.testing';
import { AccountService } from '../../services/account-service';
import { TwoFactorSetup } from './two-factor-setup';

import type { MockedObject } from 'vitest';

vi.mock('qrcode', { spy: true });

/**
 * 开始设置会在服务端生成待启用的密钥（POST），属于写请求：
 * 只在 `ngOnInit` 发起，构造组件本身不改变服务端状态。
 */
describe('TwoFactorSetup', () => {
  let fixture: ComponentFixture<TwoFactorSetup>;
  let account: Pick<MockedObject<AccountService>, 'beginTwoFactorSetup' | 'enableTwoFactor'>;

  const host = () => fixture.nativeElement as HTMLElement;
  const currentUser = signal<unknown>({ hasPassword: true, isTwoFactorEnabled: false });
  let auth: ReturnType<typeof reauthenticationAuthStub>;

  beforeEach(() => {
    auth = reauthenticationAuthStub();
    account = {
      beginTwoFactorSetup: vi.fn().mockName('AccountService.beginTwoFactorSetup'),
      enableTwoFactor: vi.fn().mockName('AccountService.enableTwoFactor'),
    };
    account.beginTwoFactorSetup.mockReturnValue(
      of({
        setupId: 'setup-1',
        secret: 'JBSWY3DPEHPK3PXP',
        otpAuthUri: 'otpauth://totp/App:alice?secret=JBSWY3DPEHPK3PXP',
      }),
    );
    TestBed.configureTestingModule({
      imports: [TwoFactorSetup],
      // 关闭本地化时只剩一项，prettier 会要求并成一行；条件块不能随形态换折行方式
      // prettier-ignore
      providers: [
        { provide: AccountService, useValue: account },
        { provide: AuthService, useValue: { ...auth, currentUser, loadUser: () => of(undefined) } },
        ...provideTranslocoTesting(['en']),
      ],
    });
    fixture = TestBed.createComponent(TwoFactorSetup);
  });

  it('starts the setup on init, not on construction, and only once', async () => {
    expect(account.beginTwoFactorSetup).not.toHaveBeenCalled();

    fixture.detectChanges();
    await fixture.whenStable();

    expect(account.beginTwoFactorSetup).toHaveBeenCalledOnce();
    expect(host().querySelector('[data-testid="two-factor-secret"]')?.textContent?.trim()).toBe(
      'JBSW Y3DP EHPK 3PXP',
    );
  });

  // 首次加载：骨架占住二维码与密钥的位置，不放居中 spinner
  it('shows a skeleton in place of the key while the setup starts', async () => {
    const pending = new Subject<never>();
    account.beginTwoFactorSetup.mockReturnValue(pending);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(host().querySelector('[data-testid="two-factor-setup-loading"]')).not.toBeNull();
    expect(host().querySelector('hlm-spinner')).toBeNull();
  });

  it('labels the code input through the field label', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    const label = host().querySelector('label[hlmFieldLabel]');
    expect(label?.getAttribute('for')).toBe('two-factor-setup-code');
    expect(host().querySelector('input#two-factor-setup-code')).not.toBeNull();
  });

  it('offers a retry after a failed start and starts again only when asked', async () => {
    account.beginTwoFactorSetup.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })),
    );
    fixture.detectChanges();
    await fixture.whenStable();

    expect(account.beginTwoFactorSetup).toHaveBeenCalledOnce();
    expect(host().querySelector('[data-testid="two-factor-setup"]')).toBeNull();
    const retry = host().querySelector<HTMLButtonElement>('button[variant="link"]');
    expect(retry, 'retry button should be rendered').not.toBeNull();

    retry!.click();
    await fixture.whenStable();

    expect(account.beginTwoFactorSetup).toHaveBeenCalledTimes(2);
    expect(host().querySelector('[data-testid="two-factor-setup"]')).not.toBeNull();
  });

  it('confirms the setup it started, by its id', async () => {
    account.enableTwoFactor.mockReturnValue(of({ recoveryCodes: ['code-1'] }));
    const enabled = vi.fn();
    fixture.componentInstance.enabled.subscribe(enabled);
    fixture.detectChanges();
    await fixture.whenStable();

    await typeCode('123456');
    submitButton().click();
    await fixture.whenStable();

    expect(account.enableTwoFactor).toHaveBeenCalledWith('setup-1', '123456');
    expect(enabled).toHaveBeenCalledWith(['code-1']);
  });

  // 失效的设置再也确认不了：二维码、密钥与已输入的码都不留在页面上，只给"重新开始"
  it('clears the key and the code when the setup expired, and starts a fresh one on request', async () => {
    account.enableTwoFactor.mockReturnValue(
      throwError(() => failure('Auth:TwoFactorSetupExpired')),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    await typeCode('123456');

    submitButton().click();
    await fixture.whenStable();

    expect(host().querySelector('[data-testid="two-factor-secret"]')).toBeNull();
    expect(host().querySelector('[data-testid="two-factor-qr"]')).toBeNull();
    expect(host().querySelector('input#two-factor-setup-code')).toBeNull();
    // 不只是不显示：作废的密钥与已输入的码也不留在组件状态里
    expect(fixture.componentInstance['secret']()).toBeNull();
    expect(fixture.componentInstance['qrDataUrl']()).toBeNull();
    expect(fixture.componentInstance['code']()).toBe('');
    const restart = host().querySelector<HTMLButtonElement>(
      '[data-testid="two-factor-setup-restart"]',
    );
    expect(restart, 'restart button should be rendered').not.toBeNull();

    restart!.click();
    await fixture.whenStable();

    expect(account.beginTwoFactorSetup).toHaveBeenCalledTimes(2);
    expect(host().querySelector('[data-testid="two-factor-secret"]')).not.toBeNull();
    expect((host().querySelector('input#two-factor-setup-code') as HTMLInputElement).value).toBe(
      '',
    );
  });

  // 二维码异步生成：设置失效之后才算完的那一份，不能再写回组件，也不能盖住重新开始后的新二维码
  it('drops a QR code that finishes after its setup expired', async () => {
    let finishOld!: (value: string) => void;
    vi.mocked(toDataURL)
      .mockImplementationOnce(() => new Promise<string>((resolve) => (finishOld = resolve)))
      .mockImplementationOnce(() => Promise.resolve('data:image/png;base64,fresh'));
    account.enableTwoFactor.mockReturnValue(
      throwError(() => failure('Auth:TwoFactorSetupExpired')),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    await typeCode('123456');
    submitButton().click();
    await fixture.whenStable();

    const image = () => host().querySelector<HTMLImageElement>('[data-testid="two-factor-qr"]');
    expect(image()).toBeNull();
    host().querySelector<HTMLButtonElement>('[data-testid="two-factor-setup-restart"]')!.click();
    await expect.poll(() => image()?.getAttribute('src')).toBe('data:image/png;base64,fresh');

    finishOld('data:image/png;base64,stale');
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(image()?.getAttribute('src')).toBe('data:image/png;base64,fresh');
  });

  // 会话不满足近期验证：弹出确认身份，验证后重新开始；确认之前不显示任何密钥
  it('confirms identity when required and restarts the setup after verifying', async () => {
    account.beginTwoFactorSetup.mockReturnValueOnce(
      throwError(() => failure('Auth:RecentVerificationRequired')),
    );
    fixture.componentRef.setInput('replacing', true);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(account.beginTwoFactorSetup).toHaveBeenCalledExactlyOnceWith();
    expect(reauthenticateMethod()).toBe('authenticator');
    expect(host().querySelector('[data-testid="two-factor-setup-reauth"]')).not.toBeNull();
    expect(host().querySelector('[data-testid="two-factor-secret"]')).toBeNull();

    await confirmWithCode(fixture, '123456');

    expect(auth.completeStepUp).toHaveBeenCalledExactlyOnceWith({ code: '123456' });
    expect(account.beginTwoFactorSetup).toHaveBeenCalledTimes(2);
    expect(host().querySelector('[data-testid="two-factor-secret"]')).not.toBeNull();
    expect(await reauthenticateClosed(fixture)).toBe(true);
  });

  // 没有第二因子、超出有效期：只给口令，确认后重新开始
  it('confirms with the password when the account has no second factor yet', async () => {
    account.beginTwoFactorSetup.mockReturnValueOnce(
      throwError(() => failure('Auth:ReauthenticationRequired')),
    );
    fixture.detectChanges();
    await fixture.whenStable();

    expect(reauthenticateMethod()).toBe('password');
    await confirmWithPassword(fixture, 'current-password');

    expect(auth.verifyPassword).toHaveBeenCalledExactlyOnceWith('current-password');
    expect(host().querySelector('[data-testid="two-factor-secret"]')).not.toBeNull();
  });

  // 个人设置里关掉对话框视同取消，回到两步验证一节
  it('cancels the setup when the identity prompt is dismissed', async () => {
    account.beginTwoFactorSetup.mockReturnValueOnce(
      throwError(() => failure('Auth:RecentVerificationRequired')),
    );
    const cancelled = vi.fn();
    fixture.componentInstance.cancelled.subscribe(cancelled);
    fixture.detectChanges();
    await fixture.whenStable();

    reauthenticateCancelButton()!.click();
    await fixture.whenStable();

    expect(cancelled).toHaveBeenCalledOnce();
  });

  // 强制设置页没有退路：关掉对话框后留下重新打开的入口
  it('offers to confirm again on the required setup page after the prompt is dismissed', async () => {
    fixture.componentRef.setInput('cancellable', false);
    account.beginTwoFactorSetup.mockReturnValueOnce(
      throwError(() => failure('Auth:RecentVerificationRequired')),
    );
    fixture.detectChanges();
    await fixture.whenStable();

    reauthenticateCancelButton()!.click();
    await fixture.whenStable();
    const reopen = host().querySelector<HTMLButtonElement>(
      '[data-testid="two-factor-setup-reauth-open"]',
    );
    expect(reopen).not.toBeNull();

    reopen!.click();
    await fixture.whenStable();

    expect(account.beginTwoFactorSetup).toHaveBeenCalledTimes(2);
    expect(host().querySelector('[data-testid="two-factor-secret"]')).not.toBeNull();
  });

  // 登记第一个因子而会话已超出有效期（或没有可出示的凭证）：对话框只给"重新登录"，不再自动重试
  it('asks to sign in again when the enrollment session is too old', async () => {
    account.beginTwoFactorSetup.mockReturnValueOnce(
      throwError(() => failure('Auth:SignInAgainRequired')),
    );
    fixture.detectChanges();
    await fixture.whenStable();

    expect(reauthenticateMethod()).toBe('signInAgain');
    reauthenticateForm()!
      .querySelector<HTMLButtonElement>('[data-testid="reauthenticate-sign-in-again-submit"]')!
      .click();
    await fixture.whenStable();

    expect(auth.signInAgain).toHaveBeenCalledOnce();
    expect(account.beginTwoFactorSetup).toHaveBeenCalledOnce();
  });

  // 已有因子时添加或换绑：扫码期间跨过了有效期，确认这一步要求近期多因素，验证后重发同一份确认
  it('confirms identity when confirming the setup requires it and sends the same confirmation again', async () => {
    account.enableTwoFactor
      .mockReturnValueOnce(throwError(() => failure('Auth:RecentVerificationRequired')))
      .mockReturnValue(of({ recoveryCodes: ['code-1'] }));
    const enabled = vi.fn();
    fixture.componentInstance.enabled.subscribe(enabled);
    fixture.componentRef.setInput('replacing', true);
    fixture.detectChanges();
    await fixture.whenStable();

    await typeCode('123456');
    submitButton().click();
    await vi.waitFor(() => expect(reauthenticateMethod()).toBe('authenticator'));
    await confirmWithCode(fixture, '654321');
    await vi.waitFor(() => expect(enabled).toHaveBeenCalledWith(['code-1']));

    expect(auth.completeStepUp).toHaveBeenCalledExactlyOnceWith({ code: '654321' });
    expect(account.enableTwoFactor).toHaveBeenCalledTimes(2);
    expect(account.enableTwoFactor).toHaveBeenLastCalledWith('setup-1', '123456');
    expect(await reauthenticateClosed(fixture)).toBe(true);
  });

  // 登记第一个因子、扫码期间跨过了有效期：确认这一步给出"重新登录"；登录回来重新开始，登记完成
  it('asks to sign in again when confirming the first factor too late, then completes after signing in', async () => {
    account.enableTwoFactor.mockReturnValueOnce(
      throwError(() => failure('Auth:SignInAgainRequired')),
    );
    fixture.detectChanges();
    await fixture.whenStable();

    await typeCode('123456');
    submitButton().click();
    await vi.waitFor(() => expect(reauthenticateMethod()).toBe('signInAgain'));
    reauthenticateForm()!
      .querySelector<HTMLButtonElement>('[data-testid="reauthenticate-sign-in-again-submit"]')!
      .click();
    await fixture.whenStable();

    expect(auth.signInAgain).toHaveBeenCalledOnce();
    expect(account.enableTwoFactor).toHaveBeenCalledOnce();

    // 重新登录后回到设置页：组件重新创建，开始新的一次设置并确认
    fixture.destroy();
    account.beginTwoFactorSetup.mockReturnValue(
      of({
        setupId: 'setup-2',
        secret: 'JBSWY3DPEHPK3PXP',
        otpAuthUri: 'otpauth://totp/App:alice?secret=JBSWY3DPEHPK3PXP',
      }),
    );
    account.enableTwoFactor.mockReturnValue(of({ recoveryCodes: ['code-1'] }));
    fixture = TestBed.createComponent(TwoFactorSetup);
    const enabled = vi.fn();
    fixture.componentInstance.enabled.subscribe(enabled);
    fixture.detectChanges();
    await fixture.whenStable();

    await typeCode('234567');
    submitButton().click();
    await vi.waitFor(() => expect(enabled).toHaveBeenCalledWith(['code-1']));
    expect(account.enableTwoFactor).toHaveBeenLastCalledWith('setup-2', '234567');
  });

  function submitButton(): HTMLButtonElement {
    return host().querySelector<HTMLButtonElement>('[data-testid="two-factor-enable"]')!;
  }

  async function typeCode(code: string): Promise<void> {
    const input = host().querySelector<HTMLInputElement>('input#two-factor-setup-code')!;
    input.value = code;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
  }

  function failure(code: string, detail = code): ApplicationHttpError {
    return ApplicationHttpError.from(
      new HttpErrorResponse({ status: 400, error: { code, detail } }),
    );
  }

  it('review R1 focuses local and server OTP errors in setup', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    const panel = fixture.componentInstance;
    await renderSubmission(fixture, () => panel['submit']());
    expect(document.activeElement?.id).toBe('two-factor-setup-code');
    panel.verificationForm.code().value.set('123456');
    account.enableTwoFactor.mockReturnValue(throwError(() => rejectedField('Code')));
    await renderSubmission(fixture, () => panel['submit']());
    expect(document.activeElement?.id).toBe('two-factor-setup-code');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'Server rejected this field',
    );
  });
});
