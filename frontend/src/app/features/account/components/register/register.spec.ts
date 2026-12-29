import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';

import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import {
  renderSubmission,
  rejectedField,
} from '../../../../core/validation/form-submission.testing';
import { AccountService } from '../../services/account-service';
import { Register } from './register';

import type { MockedObject } from 'vitest';

/** 注册提交路径：唯一匿名可达的写接口，覆盖表单校验、验证码令牌与失败后刷新验证码。 */
describe('Register', () => {
  let fixture: ComponentFixture<Register>;
  let component: Register;
  let router: Router;
  let accountService: Pick<
    MockedObject<AccountService>,
    'register' | 'getCaptcha' | 'sendEmailCode'
  >;
  let externalAuth: Pick<
    MockedObject<AccountService>,
    'getExternalLoginProviders' | 'getExternalLoginUrl'
  >;
  let queryParams: Record<string, string>;
  /** 验证码图片接口的应答；个别用例在建组件前换成失败。 */
  let captchaResponse: () => ReturnType<AccountService['getCaptcha']>;

  async function setUp(enableEmailVerification = false, registrationEnabled = true): Promise<void> {
    accountService = {
      register: vi.fn().mockName('AccountService.register'),
      getCaptcha: vi.fn().mockName('AccountService.getCaptcha'),
      sendEmailCode: vi.fn().mockName('AccountService.sendEmailCode'),
    };
    accountService.register.mockReturnValue(of(undefined));
    accountService.getCaptcha.mockImplementation(captchaResponse);
    accountService.sendEmailCode.mockReturnValue(
      of({
        challengeId: '11111111-1111-1111-1111-111111111111',
        expiresInSeconds: 300,
        retryAfterSeconds: 37,
      }) as never,
    );
    externalAuth = {
      getExternalLoginProviders: vi.fn().mockReturnValue(of({ providers: ['github'] })),
      getExternalLoginUrl: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [Register],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en']),
        { provide: AccountService, useValue: { ...accountService, ...externalAuth } },
        {
          provide: SecurityConfigService,
          useValue: {
            config: signal({
              registrationEnabled,
              enableEmailVerification,
              emailVerificationAvailable: true,
            }),
            registrationOpen: signal(registrationEnabled),
            refresh: vi.fn(),
          },
        },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(queryParams) } },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(Register);
    component = fixture.componentInstance;
    router = TestBed.inject(Router);

    vi.spyOn(router, 'navigate').mockResolvedValue(true);
    fixture.detectChanges();
  }

  function fillValidForm(): void {
    component.registerForm.email().value.set('someone@example.test');
    component.registerForm.username().value.set('someone');
    component.registerForm.captchaCode().value.set('1234');
    component.registerForm.password().value.set('RegisterSpec!Pw1');
  }

  async function render(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function captchaInput(): HTMLInputElement | null {
    return (fixture.nativeElement as HTMLElement).querySelector('#captchaCode');
  }

  beforeEach(() => {
    queryParams = {};
    captchaResponse = () =>
      of({ captchaToken: 'token-1', captchaImageBase64: 'data:image/png;base64,' });
  });

  it('keeps registration errors hidden on blur and reveals them on submission', async () => {
    await setUp();
    const host = fixture.nativeElement as HTMLElement;
    const input = host.querySelector<HTMLInputElement>('input')!;
    input.focus();
    input.blur();
    await fixture.whenStable();
    const errors = () =>
      Array.from(host.querySelectorAll<HTMLElement>('hlm-field-error')).filter(
        (error) => !error.hidden,
      );
    expect(errors()).toHaveLength(0);
    await renderSubmission(fixture, () => component.onSubmit());
    expect(errors().length).toBeGreaterThan(0);
    expect(accountService.register).not.toHaveBeenCalled();
  });

  it('does not submit the registration request when the form is invalid', async () => {
    await setUp();

    await component.onSubmit();

    expect(accountService.register).not.toHaveBeenCalled();
    expect(component.registerForm().touched()).toBe(true);
    expect(component.isLoading()).toBe(false);
  });

  // 新口令标成 new-password：浏览器据此生成强口令并在注册后保存，而不是填入别处的旧口令
  it('marks the account fields for password managers', async () => {
    await setUp();
    const autocomplete = (id: string) =>
      (fixture.nativeElement as HTMLElement).querySelector(`#${id}`)?.getAttribute('autocomplete');

    expect(autocomplete('email')).toBe('email');
    expect(autocomplete('username')).toBe('username');
    expect(autocomplete('password')).toBe('new-password');
  });

  // 图形验证码紧挨提交；不再要求第二遍输入密码，由密码框的显隐切换代替
  it('orders the fields so the image captcha comes right before submitting', async () => {
    await setUp();
    const ids = [...(fixture.nativeElement as HTMLElement).querySelectorAll('form input[id]')].map(
      (input) => input.id,
    );

    expect(ids).toEqual(['email', 'username', 'password', 'captchaCode']);
  });

  // 获取邮件验证码前要先填图形验证码，所以邮件验证码排在它后面
  it('puts the email code after the image captcha when email verification is on', async () => {
    await setUp(true);
    // 安全配置随首帧异步取回：再渲染一次，邮件验证码字段才出现
    fixture.detectChanges();
    await fixture.whenStable();
    const ids = [...(fixture.nativeElement as HTMLElement).querySelectorAll('form input[id]')].map(
      (input) => input.id,
    );

    expect(ids).toEqual(['email', 'username', 'password', 'captchaCode', 'emailVerificationCode']);
  });

  // 首次外部登录即建账号：注册页给同一组入口，回跳地址与本页一致
  it('offers the configured external providers and passes the return address', async () => {
    queryParams = { returnUrl: '/connect/authorize?client_id=resource' };
    await setUp();
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    externalAuth.getExternalLoginUrl.mockImplementation(() => {
      // 停在整页导航前，验证传给导航地址构造器的参数
      throw new Error('Stop before browser navigation');
    });

    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[data-testid="external-login-github"]')!
      .click();

    expect(externalAuth.getExternalLoginUrl).toHaveBeenCalledWith(
      'github',
      '/connect/authorize?client_id=resource',
    );
  });

  // 与登录页同一顺序：表单在前，外部注册作为替代放在注册按钮之后
  it('puts the external providers after the submit button', async () => {
    await setUp();
    await fixture.whenStable();
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const divider = host.querySelector('[data-testid="external-divider"]')!;
    const following = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

    expect(following(host.querySelector('button[type="submit"]')!, divider)).toBe(true);
    expect(following(divider, host.querySelector('[data-testid="external-login-github"]')!)).toBe(
      true,
    );
  });

  it('does not submit without a captcha token and resets loading', async () => {
    captchaResponse = () => throwError(() => new Error('captcha unavailable'));
    await setUp();
    fillValidForm();

    await component.onSubmit();

    // 没有令牌就提交，服务端必然拒绝；本地先拦下来才不会白跑一趟并把按钮卡在加载态。
    expect(accountService.register).not.toHaveBeenCalled();
    expect(component.isLoading()).toBe(false);
  });

  it('navigates to the login page with returnUrl after a successful registration', async () => {
    queryParams = { returnUrl: '/platform/users' };
    await setUp();
    fillValidForm();

    await component.onSubmit();

    expect(accountService.register).toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], {
      queryParams: { returnUrl: '/platform/users' },
    });
  });

  it('omits empty query params when there is no returnUrl', async () => {
    await setUp();
    fillValidForm();

    await component.onSubmit();

    expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], { queryParams: undefined });
  });

  it('refreshes the captcha and resets loading without navigating on failure', async () => {
    await setUp();
    fillValidForm();
    accountService.register.mockReturnValue(throwError(() => new Error('captcha mismatch')));
    accountService.getCaptcha.mockClear();

    await component.onSubmit();

    // 验证码是一次性的：失败后不换一张，用户只能一直提交同一个必然失败的组合。
    expect(accountService.getCaptcha).toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(component.isLoading()).toBe(false);
  });

  it('keeps the challenge and uses the server countdown after sending the email code', async () => {
    await setUp(true);
    fillValidForm();

    await component.sendEmailCode();

    expect(component.countdown.remaining()).toBe(37);
  });

  it('submits the nested challenge contract when email verification is on', async () => {
    await setUp(true);
    fillValidForm();
    await component.sendEmailCode();
    component.registerForm.emailVerificationCode().value.set('123456');

    await component.onSubmit();

    expect(accountService.register).toHaveBeenCalledWith(
      expect.objectContaining({
        emailVerification: {
          challengeId: '11111111-1111-1111-1111-111111111111',
          code: '123456',
        },
      }),
    );
  });

  it('invalidates the challenge and blocks submit when the email changes afterwards', async () => {
    await setUp(true);
    fillValidForm();
    await component.sendEmailCode();
    component.registerForm.emailVerificationCode().value.set('123456');

    component.registerForm.email().value.set('changed@example.test');
    fixture.detectChanges();
    await fixture.whenStable();
    await component.onSubmit();

    expect(accountService.register).not.toHaveBeenCalled();
  });

  // 开启邮箱验证时服务端只在发码时核对图形验证码：发码后收起它，提交只要邮件验证码
  it('submits with only the email code once the code has been sent', async () => {
    await setUp(true);
    fillValidForm();
    await component.sendEmailCode();
    await render();
    component.registerForm.captchaCode().value.set('');
    component.registerForm.emailVerificationCode().value.set('123456');

    expect(captchaInput()).toBeNull();
    await component.onSubmit();

    const body = accountService.register.mock.calls[0][0];
    expect(body.captchaCode).toBeUndefined();
    expect(body.captchaToken).toBeUndefined();
    expect(body.emailVerification?.code).toBe('123456');
  });

  it('retries a wrong email code without asking for the image captcha again', async () => {
    await setUp(true);
    fillValidForm();
    await component.sendEmailCode();
    await render();
    component.registerForm.emailVerificationCode().value.set('000000');
    accountService.register.mockReturnValueOnce(throwError(() => new Error('wrong code')));
    accountService.getCaptcha.mockClear();

    await component.onSubmit();
    await render();
    component.registerForm.emailVerificationCode().value.set('123456');
    await component.onSubmit();

    expect(accountService.getCaptcha).not.toHaveBeenCalled();
    expect(captchaInput()).toBeNull();
    expect(accountService.register).toHaveBeenCalledTimes(2);
    expect(accountService.register.mock.calls[1][0].emailVerification?.code).toBe('123456');
    expect(router.navigate).toHaveBeenCalled();
  });

  it('asks for the image captcha again before resending to a changed email', async () => {
    await setUp(true);
    fillValidForm();
    await component.sendEmailCode();
    await render();

    component.registerForm.email().value.set('changed@example.test');
    await render();
    component.registerForm.captchaCode().value.set('');
    accountService.sendEmailCode.mockClear();
    await component.sendEmailCode();

    expect(captchaInput()).not.toBeNull();
    expect(accountService.sendEmailCode).not.toHaveBeenCalled();
  });

  it('shows the image captcha again after the challenge expires at submit', async () => {
    await setUp(true);
    fillValidForm();
    await component.sendEmailCode();
    await render();
    component['emailVerificationChallenge'].update((challenge) => ({
      ...challenge!,
      expiresAt: Date.now() - 1,
    }));
    component.registerForm.emailVerificationCode().value.set('123456');

    await component.onSubmit();
    await render();
    accountService.sendEmailCode.mockClear();
    await component.sendEmailCode();

    expect(accountService.register).not.toHaveBeenCalled();
    expect(captchaInput()).not.toBeNull();
    // 重新出现的验证码是新图，输入已清空：不填不发码
    expect(accountService.sendEmailCode).not.toHaveBeenCalled();
  });

  // 未开启邮箱验证（或不含邮件）时注册提交本身核对图形验证码
  it('requires the image captcha at submit without email verification', async () => {
    await setUp();
    fillValidForm();
    component.registerForm.captchaCode().value.set('');

    await component.onSubmit();

    expect(accountService.register).not.toHaveBeenCalled();
    component.registerForm.captchaCode().value.set('1234');
    await component.onSubmit();
    expect(accountService.register).toHaveBeenCalledWith(
      expect.objectContaining({ captchaCode: '1234', captchaToken: 'token-1' }),
    );
  });

  // 租户关闭了自助注册：不给表单，只说明去处（提交也会被后端拒绝）
  it('explains instead of showing the form when self sign-up is closed', async () => {
    await setUp(false, false);
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('[data-testid="registration-closed"]')).not.toBeNull();
    expect(host.querySelector('form')).toBeNull();
    // 关闭时去登录是唯一去处
    expect(host.querySelector('[data-testid="login-prompt"]')).not.toBeNull();
  });

  // 去登录是次要入口，排在注册按钮之后；提示语与链接之间不多出空白，并带上返回地址
  it('puts the sign-in prompt after the form and carries the return address', async () => {
    queryParams = { returnUrl: '/dashboard' };
    await setUp();
    await fixture.whenStable();
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const prompt = host.querySelector('[data-testid="login-prompt"]')!;
    const following = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

    // 测试不加载词条，显示的是键：两键直接相连即模板里没有多出的空白
    expect(prompt.textContent!.trim()).toBe(
      'account.register.haveAccountaccount.register.loginNow',
    );
    expect(prompt.querySelector('a')!.getAttribute('href')).toBe(
      '/auth/login?returnUrl=%2Fdashboard',
    );
    expect(following(host.querySelector('button[type="submit"]')!, prompt)).toBe(true);
    expect(following(host.querySelector('[data-testid="external-login-github"]')!, prompt)).toBe(
      true,
    );
  });

  it('review R1 focuses local and server registration fields after trimming', async () => {
    await setUp();
    await renderSubmission(fixture, () => component.onSubmit());
    expect(document.activeElement?.id).toBe('email');
    component.registerForm.email().value.set('  alice@example.com  ');
    component.registerForm.username().value.set('  alice  ');
    component.registerForm.password().value.set(' Password123! strong ');
    component.registerForm.captchaCode().value.set('abcd');
    accountService.register.mockReturnValue(throwError(() => rejectedField('Email')));
    await renderSubmission(fixture, () => component.onSubmit());
    expect(accountService.register.mock.calls[0][0]).toMatchObject({
      email: 'alice@example.com',
      username: 'alice',
      password: ' Password123! strong ',
    });
    expect(document.activeElement?.id).toBe('email');
  });
  it.each(['missing', 'expired'])(
    'review R1 shows and focuses a %s registration challenge',
    async (state) => {
      await setUp(true);
      component.registerForm.email().value.set('alice@example.com');
      component.registerForm.username().value.set('alice');
      component.registerForm.password().value.set('Password123! strong');
      component.registerForm.captchaCode().value.set('abcd');
      component.registerForm.emailVerificationCode().value.set('123456');
      if (state === 'expired')
        component['emailVerificationChallenge'].set({
          challengeId: 'expired',
          email: 'alice@example.com',
          expiresAt: Date.now() - 1,
        });
      await renderSubmission(fixture, () => component.onSubmit());
      expect(accountService.register).not.toHaveBeenCalled();
      expect(document.activeElement?.id).toBe('emailVerificationCode');
      expect(component.registerForm.emailVerificationCode().errors()[0].message).toBeTruthy();
      expect(
        (
          document
            .getElementById('emailVerificationCode')!
            .closest('[data-slot="field"]') as HTMLElement
        ).textContent,
      ).toContain(component.registerForm.emailVerificationCode().errors()[0].message);
    },
  );
});
