import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
// prettier-ignore
import {
  of,
  throwError,
} from 'rxjs';

import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import {
  renderSubmission,
  rejectedField,
} from '../../../../core/validation/form-submission.testing';
import { AccountService } from '../../services/account-service';
import { ForgotPassword } from './forgot-password';

import type { MockedObject } from 'vitest';

/**
 * 忘记密码：两步在同一页，先发码再填码与新口令；发码后的说明不承认邮箱是否对应账号。
 * 不含邮件或部署缺验证码前提时只给"请管理员重置"的说明。
 */
describe('ForgotPassword', () => {
  let fixture: ComponentFixture<ForgotPassword>;
  let host: HTMLElement;
  let router: Router;
  let queryParams: Record<string, string>;
  let component: ForgotPassword;
  let account: Pick<
    MockedObject<AccountService>,
    'getCaptcha' | 'sendPasswordResetCode' | 'resetPassword'
  >;
  let available: boolean;
  let navigationState: { email?: string } | undefined;

  async function setUp(): Promise<void> {
    account = {
      getCaptcha: vi.fn().mockName('AccountService.getCaptcha'),
      sendPasswordResetCode: vi.fn().mockName('AccountService.sendPasswordResetCode'),
      resetPassword: vi.fn().mockName('AccountService.resetPassword'),
    };
    account.getCaptcha.mockReturnValue(
      of({ captchaToken: 'captcha-token', captchaImageBase64: 'data:image/png;base64,' }),
    );
    account.sendPasswordResetCode.mockReturnValue(
      of({
        challengeId: '11111111-1111-1111-1111-111111111111',
        expiresInSeconds: 300,
        retryAfterSeconds: 37,
      }),
    );
    account.resetPassword.mockReturnValue(of(undefined));

    await TestBed.configureTestingModule({
      imports: [ForgotPassword],
      // prettier-ignore
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(queryParams) } },
        },
        ...provideTranslocoTesting(['en']),
        { provide: AccountService, useValue: account },
        {
          provide: SecurityConfigService,
          useValue: {
            config: signal({
              registrationEnabled: true,
              enableEmailVerification: false,
              emailVerificationAvailable: available,
            }),
            refresh: vi.fn(),
          },
        },
      ],
    }).compileComponents();

    router = TestBed.inject(Router);
    if (navigationState) {
      vi.spyOn(router, 'currentNavigation').mockReturnValue({
        extras: { state: navigationState },
      } as never);
    }
    vi.spyOn(router, 'navigate').mockResolvedValue(true);
    fixture = TestBed.createComponent(ForgotPassword);
    component = fixture.componentInstance;
    host = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    queryParams = {};
    available = true;
    navigationState = undefined;
  });

  async function sendCode(): Promise<void> {
    component.sendForm.email().value.set('someone@example.test');
    component.sendForm.captchaCode().value.set('AB12');
    await component.sendCode();
    fixture.detectChanges();
  }

  it('takes the email entered on the sign-in page', async () => {
    navigationState = { email: 'someone@example.test' };
    await setUp();

    expect(component.sendForm.email().value()).toBe('someone@example.test');
  });

  it('does not send a code until the email and captcha are filled', async () => {
    await setUp();

    await component.sendCode();

    expect(account.sendPasswordResetCode).not.toHaveBeenCalled();
    expect(component.sendForm().touched()).toBe(true);
  });

  // 说明不承认邮箱是否对应账号；重发要等服务端给的间隔
  it('moves to the second step with a neutral note and the server countdown', async () => {
    await setUp();

    await sendCode();

    expect(account.sendPasswordResetCode).toHaveBeenCalledWith({
      email: 'someone@example.test',
      captchaToken: 'captcha-token',
      captchaCode: 'AB12',
    });
    expect(host.querySelector('[data-testid="forgot-sent"]')!.textContent).toContain(
      'account.forgotPassword.sent',
    );
    expect(host.querySelector('#code')).not.toBeNull();
    expect(component.countdown.remaining()).toBe(37);
    expect(host.querySelector('[data-testid="resend-reset-code"]')).toBeNull();
  });

  // 图形验证码令牌只能用一次：发码失败后换一张
  it('stays on the first step and loads a new captcha when sending fails', async () => {
    await setUp();
    account.sendPasswordResetCode.mockReturnValue(throwError(() => new Error('captcha')));
    account.getCaptcha.mockClear();

    await sendCode();

    expect(host.querySelector('#code')).toBeNull();
    expect(account.getCaptcha).toHaveBeenCalledOnce();
    expect(component.isLoading()).toBe(false);
  });

  it('goes back to the first step with the email kept to send again', async () => {
    await setUp();
    await sendCode();
    component.countdown.stop();
    fixture.detectChanges();

    host.querySelector<HTMLButtonElement>('[data-testid="resend-reset-code"]')!.click();
    fixture.detectChanges();

    expect(host.querySelector('#code')).toBeNull();
    expect(component.sendForm.email().value()).toBe('someone@example.test');
  });

  // 不自动登录：开着两步验证的账号仍要走第二步，统一回登录页
  it('resets with the challenge and returns to the sign-in page', async () => {
    await setUp();
    await sendCode();
    component.resetForm.code().value.set(' 123456 ');
    component.resetForm.newPassword().value.set('ForgotSpec!Pw1');

    await component.reset();

    expect(account.resetPassword).toHaveBeenCalledWith({
      email: 'someone@example.test',
      challengeId: '11111111-1111-1111-1111-111111111111',
      code: '123456',
      newPassword: 'ForgotSpec!Pw1',
    });
    expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], { queryParams: undefined });
  });

  // 由授权端点或业务深链进入时，找回后回到登录页仍要接续原目标；是否可接续由登录页判定
  it('hands the return address back to the sign-in page', async () => {
    queryParams = { returnUrl: '/platform/users?tab=roles' };
    await setUp();
    await sendCode();
    component.resetForm.code().value.set('123456');
    component.resetForm.newPassword().value.set('ForgotSpec!Pw1');

    await component.reset();

    expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], {
      queryParams: { returnUrl: '/platform/users?tab=roles' },
    });
    expect(host.querySelector('[data-testid="back-to-login"]')!.getAttribute('href')).toBe(
      '/auth/login?returnUrl=%2Fplatform%2Fusers%3Ftab%3Droles',
    );
  });

  it('stays on the second step when the reset is rejected', async () => {
    await setUp();
    await sendCode();
    account.resetPassword.mockReturnValue(throwError(() => new Error('invalid code')));
    component.resetForm.code().value.set('000000');
    component.resetForm.newPassword().value.set('ForgotSpec!Pw1');

    await component.reset();

    expect(router.navigate).not.toHaveBeenCalled();
    expect(component.isLoading()).toBe(false);
  });

  // 服务端要求恰好 6 位数字：不合格的码在本地拦下，不发请求
  it.each(['12345', '1234567', '12a456', 'abcdef'])(
    'does not send a reset with an invalid code %s',
    async (code) => {
      await setUp();
      await sendCode();
      component.resetForm.code().value.set(code);
      component.resetForm.newPassword().value.set('ForgotSpec!Pw1');

      await component.reset();

      expect(account.resetPassword).not.toHaveBeenCalled();
      const kinds = component.resetForm
        .code()
        .errors()
        .map((error) => error.kind);
      expect(kinds).toContain('otpCode');
    },
  );

  it.each([
    ['012345', '012345'],
    [' 012345 ', '012345'],
  ])('keeps leading zeros and trims surrounding whitespace in %j', async (code, sent) => {
    await setUp();
    await sendCode();
    component.resetForm.code().value.set(code);
    component.resetForm.newPassword().value.set('ForgotSpec!Pw1');

    await component.reset();

    expect(account.resetPassword.mock.calls[0][0].code).toBe(sent);
  });

  // 与其他验证码输入同一控件：一次性验证码自动填充，粘贴带分隔的码只留数字
  it('uses the shared one-time code input and keeps only digits from a paste', async () => {
    await setUp();
    await sendCode();
    const input = host.querySelector<HTMLInputElement>('#code')!;

    expect(input.getAttribute('autocomplete')).toBe('one-time-code');
    expect(input.getAttribute('inputmode')).toBe('numeric');
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', ' 012 345 ');
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.resetForm.code().value()).toBe('012345');
  });

  // 多一位的粘贴不能截成另一组 6 位码去提交
  it('rejects a pasted code with too many digits instead of truncating it', async () => {
    await setUp();
    await sendCode();
    const input = host.querySelector<HTMLInputElement>('#code')!;
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '1234567');
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData }));
    await fixture.whenStable();
    component.resetForm.newPassword().value.set('ValidPassword!2026');

    await component.reset();

    expect(component.resetForm.code().value()).toBe('');
    expect(account.resetPassword).not.toHaveBeenCalled();
  });

  it('does not submit a new password shorter than the policy', async () => {
    await setUp();
    await sendCode();
    component.resetForm.code().value.set('123456');
    component.resetForm.newPassword().value.set('short');

    await component.reset();

    expect(account.resetPassword).not.toHaveBeenCalled();
  });

  // 部署缺验证码前提：给表单只会得到暂不可用
  it('only explains when the deployment cannot send codes', async () => {
    available = false;
    await setUp();

    expect(host.querySelector('[data-testid="forgot-unavailable"]')).not.toBeNull();
    expect(host.querySelector('form')).toBeNull();
    expect(host.querySelector('[data-testid="back-to-login"]')).not.toBeNull();
  });

  it('review R1 focuses send and reset errors, trims email and preserves the new password', async () => {
    await setUp();
    await renderSubmission(fixture, () => component.sendCode());
    expect(document.activeElement?.id).toBe('email');
    component.sendForm.email().value.set('  alice@example.com  ');
    component.sendForm.captchaCode().value.set('abcd');
    account.sendPasswordResetCode.mockReturnValueOnce(throwError(() => rejectedField('Email')));
    await renderSubmission(fixture, () => component.sendCode());
    expect(document.activeElement?.id).toBe('email');
    expect(account.sendPasswordResetCode.mock.calls[0][0].email).toBe('alice@example.com');
    await sendCode();
    await renderSubmission(fixture, () => component.reset());
    expect(document.activeElement?.id).toBe('code');
    expect(host.querySelector('[data-testid="resend-reset-code"]')).toBeNull();
    component.resetForm.code().value.set('123456');
    component.resetForm.newPassword().value.set(' Password123! strong ');
    account.resetPassword.mockReturnValue(throwError(() => rejectedField('NewPassword')));
    await renderSubmission(fixture, () => component.reset());
    expect(document.activeElement?.id).toBe('newPassword');
    expect(account.resetPassword.mock.calls[0][0].newPassword).toBe(' Password123! strong ');
  });
});
