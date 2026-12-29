import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, UrlTree, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';

import {
  confirmWithCode,
  reauthenticateCancelButton,
  reauthenticateForm,
  reauthenticationAuthStub,
  reauthenticationRequired,
} from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { ApplicationHttpError } from '../../../../core/errors/application-http-error';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { FullPageNavigationService } from '../../../../core/routing/full-page-navigation-service';
import { AuthService } from '../../../../core/services/auth-service';
import { SessionContextService } from '../../../../core/services/session-context-service';
import { AccountService } from '../../services/account-service';
import { ExternalAuthCallback } from './external-auth-callback';

/** 外部登录回调的接线：会话上下文须在导航之前建立；业务拒绝展示服务端下发的原因。 */
describe('ExternalAuthCallback', () => {
  let fixture: ComponentFixture<ExternalAuthCallback>;
  let calls: string[];
  let accountService: {
    externalLoginCallback: ReturnType<typeof vi.fn>;
    linkExternalLogin: ReturnType<typeof vi.fn>;
  };
  let authService: ReturnType<typeof reauthenticationAuthStub> & {
    loadUser: ReturnType<typeof vi.fn>;
    currentUser: never;
  };

  beforeEach(async () => {
    calls = [];

    accountService = {
      externalLoginCallback: vi.fn().mockName('AccountService.externalLoginCallback'),
      linkExternalLogin: vi.fn().mockName('AccountService.linkExternalLogin'),
    };
    accountService.externalLoginCallback.mockReturnValue(of(undefined) as never);

    authService = {
      ...reauthenticationAuthStub(),
      loadUser: vi.fn().mockName('AuthService.loadUser'),
      currentUser: signal({ hasPassword: false, isTwoFactorEnabled: true }) as never,
    };
    authService.loadUser.mockReturnValue(of(undefined) as never);

    const sessionContext = {
      enter: async (navigate: () => Promise<unknown>) => {
        await sessionContext.establish();
        return navigate();
      },
      establish: vi
        .fn()
        .mockName('establish')
        .mockImplementation(async () => {
          calls.push('establish');
        }),
    };

    await TestBed.configureTestingModule({
      imports: [ExternalAuthCallback],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en']),
        { provide: AccountService, useValue: accountService },
        { provide: AuthService, useValue: authService },
        { provide: SessionContextService, useValue: sessionContext },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: convertToParamMap({ intent: 'login' }),
              paramMap: convertToParamMap({ provider: 'github' }),
            },
          },
        },
      ],
    }).compileComponents();

    vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(async () => {
      calls.push('navigate');
      return true;
    });

    fixture = TestBed.createComponent(ExternalAuthCallback);
  });

  it('establishes the session before navigating', async () => {
    fixture.detectChanges();
    await expect.poll(() => calls).toContain('navigate');
    expect(calls.indexOf('establish')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('establish')).toBeLessThan(calls.indexOf('navigate'));
  });

  // 还要第二步：服务端只写了临时 Cookie，去第二步页（它凭 Cookie 读可用方式），受保护的原目标随之带过去
  it('goes to the second step page with the protected return address', async () => {
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    accountService.externalLoginCallback.mockReturnValue(
      of({
        requiresTwoFactor: true,
        twoFactorMethods: ['authenticator', 'recoveryCode'],
        defaultTwoFactorMethod: 'authenticator',
        returnUrl: '/workspace/settings/security',
      }),
    );
    fixture.detectChanges();
    await expect.poll(() => navigate.mock.calls.length).toBe(1);
    const [target, extras] = navigate.mock.calls[0]!;
    expect(typeof target === 'string' ? target : router.serializeUrl(target)).toBe(
      '/auth/two-factor?returnUrl=%2Fworkspace%2Fsettings%2Fsecurity',
    );
    expect(extras).toEqual({ replaceUrl: true });
    expect(calls).not.toContain('establish');
  });

  it.each(['loadUser', 'establish', 'navigate'])(
    'offers a usable exit when %s fails',
    async (step) => {
      vi.spyOn(console, 'error').mockReturnValue(undefined);
      const error = new Error('Preparation failed');
      if (step === 'loadUser') authService.loadUser.mockReturnValue(throwError(() => error));
      if (step === 'establish')
        vi.mocked(TestBed.inject(SessionContextService).establish).mockRejectedValue(error);
      if (step === 'navigate') vi.mocked(TestBed.inject(Router).navigate).mockRejectedValue(error);
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      await expect.poll(() => host.querySelector('a')?.getAttribute('href')).toBe('/auth/login');
    },
  );

  it('uses the protected return address after establishing a session', async () => {
    accountService.externalLoginCallback.mockReturnValue(
      of({ returnUrl: '/workspace/settings/security' }),
    );
    const navigate = vi
      .spyOn(TestBed.inject(Router), 'navigateByUrl')
      .mockImplementation(async () => {
        calls.push('navigate-return');
        return true;
      });
    fixture.detectChanges();
    await expect.poll(() => navigate.mock.calls).toContainEqual(['/workspace/settings/security']);
    expect(calls.indexOf('establish')).toBeLessThan(calls.indexOf('navigate-return'));
  });

  // 组织要求两步验证而本人未启用：先去设置页，受保护的原目标随之带过去
  it('takes a restricted session to the setup page together with the protected return address', async () => {
    (authService.currentUser as unknown as WritableSignal<object>).set({
      hasPassword: false,
      isTwoFactorEnabled: false,
      twoFactorSetupRequired: true,
    });
    accountService.externalLoginCallback.mockReturnValue(
      of({ returnUrl: '/workspace/settings/security' }),
    );
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    fixture.detectChanges();
    await expect.poll(() => navigate.mock.calls.length).toBe(1);
    expect(TestBed.inject(Router).serializeUrl(navigate.mock.calls[0][0] as UrlTree)).toBe(
      '/auth/two-factor-setup?returnUrl=%2Fworkspace%2Fsettings%2Fsecurity',
    );
    expect(calls).not.toContain('establish');
  });

  // 完成端点刚下发会话：授权端点会重新校验会话与首绑要求，离开前不读当前用户、不建立会话上下文
  it('continues an authorization request with a full page load', async () => {
    const target = '/connect/authorize?client_id=resource&request_uri=urn%3Aabc';
    accountService.externalLoginCallback.mockReturnValue(of({ returnUrl: target }));
    const leave = vi
      .spyOn(TestBed.inject(FullPageNavigationService), 'replace')
      .mockImplementation(() => undefined);
    fixture.detectChanges();
    await expect.poll(() => leave.mock.calls).toEqual([[target]]);
    expect(authService.loadUser).not.toHaveBeenCalled();
    expect(calls).not.toContain('establish');
  });

  it('shows the server reason when the sign-in is rejected', async () => {
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    const reason = 'An account with this email already exists.';
    accountService.externalLoginCallback.mockReturnValue(
      throwError(() =>
        ApplicationHttpError.from(
          new HttpErrorResponse({
            status: 409,
            error: { code: 'ExternalAuth:AccountExistsSignInToLink', detail: reason },
          }),
          { method: 'POST' },
        ),
      ),
    );

    fixture.detectChanges();
    await expect.poll(() => fixture.nativeElement.textContent).toContain(reason);
    expect(calls).not.toContain('navigate');
  });

  // 完成端点是写请求：拦截器带上 POST，5xx 归为结果不确定，不展示服务端正文
  it('shows a generic message when the server fails', async () => {
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    const detail = 'Internal failure detail';
    accountService.externalLoginCallback.mockReturnValue(
      throwError(() =>
        ApplicationHttpError.from(new HttpErrorResponse({ status: 500, error: { detail } }), {
          method: 'POST',
        }),
      ),
    );

    fixture.detectChanges();
    await expect
      .poll(() => (fixture.nativeElement as HTMLElement).querySelector('a[href="/auth/login"]'))
      .not.toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain(detail);
  });

  // 提供商处取消或协议失败：后端带原因码回到这里，页面不得再调用完成端点，并要给出回去的路。
  function returnWith(params: Record<string, string>): void {
    (
      TestBed.inject(ActivatedRoute).snapshot as unknown as { queryParamMap: unknown }
    ).queryParamMap = convertToParamMap(params);
  }

  it('shows the cancellation without completing and offers a way back to sign in', async () => {
    returnWith({ intent: 'login', error: 'cancelled' });
    authService.loadUser.mockReturnValue(
      throwError(() => ApplicationHttpError.from(new HttpErrorResponse({ status: 401 }))),
    );

    fixture.detectChanges();
    await expect
      .poll(() => (fixture.nativeElement as HTMLElement).querySelector('a[href="/auth/login"]'))
      .not.toBeNull();
    expect(accountService.externalLoginCallback).not.toHaveBeenCalled();
    expect(calls).not.toContain('navigate');
  });

  it('returns a cancelled link to the security settings without completing it', async () => {
    returnWith({ intent: 'link', error: 'cancelled' });

    fixture.detectChanges();
    await expect
      .poll(() => vi.mocked(TestBed.inject(Router).navigate).mock.calls)
      .toContainEqual([['/workspace/settings/security']]);
    expect(accountService.linkExternalLogin).not.toHaveBeenCalled();
  });

  // 绑定时会话不满足近期验证：票据没被消费，留在回调页请本人确认身份，先验证、再重发同一次绑定
  it('asks to confirm identity, verifies, then replays the link', async () => {
    returnWith({ intent: 'link' });
    accountService.linkExternalLogin
      .mockReturnValueOnce(throwError(() => reauthenticationRequired()))
      .mockReturnValueOnce(of(undefined));
    const navigate = TestBed.inject(Router).navigate;

    fixture.detectChanges();
    await expect.poll(reauthenticateForm).not.toBeNull();

    expect(accountService.linkExternalLogin).toHaveBeenCalledExactlyOnceWith('github');
    expect(navigate).not.toHaveBeenCalled();

    await confirmWithCode(fixture, '123456');
    await expect
      .poll(() => vi.mocked(navigate).mock.calls)
      .toContainEqual([['/workspace/settings/security']]);

    expect(authService.completeStepUp).toHaveBeenCalledExactlyOnceWith({ code: '123456' });
    expect(accountService.linkExternalLogin).toHaveBeenCalledTimes(2);
    expect(authService.completeStepUp.mock.invocationCallOrder[0]).toBeLessThan(
      accountService.linkExternalLogin.mock.invocationCallOrder[1],
    );
  });

  // 用不了身份验证器：重新登录后回到账户与安全重新发起绑定，不回到这张票据的回调页
  it('signs in again back to the security settings, not to the callback', async () => {
    returnWith({ intent: 'link' });
    accountService.linkExternalLogin.mockReturnValueOnce(
      throwError(() => reauthenticationRequired()),
    );

    fixture.detectChanges();
    await expect.poll(reauthenticateForm).not.toBeNull();
    reauthenticateForm()!
      .querySelector<HTMLButtonElement>('[data-testid="reauthenticate-sign-in-again-link"]')!
      .click();
    await fixture.whenStable();

    expect(authService.signInAgain).toHaveBeenCalledExactlyOnceWith('/workspace/settings/security');
    expect(accountService.linkExternalLogin).toHaveBeenCalledOnce();
  });

  // 关掉确认身份的对话框：放弃这次绑定，回到账户与安全
  it('returns to the security settings when the identity prompt is dismissed', async () => {
    returnWith({ intent: 'link' });
    accountService.linkExternalLogin.mockReturnValueOnce(
      throwError(() => reauthenticationRequired()),
    );

    fixture.detectChanges();
    await expect.poll(reauthenticateCancelButton).not.toBeNull();
    reauthenticateCancelButton()!.click();
    await expect
      .poll(() => vi.mocked(TestBed.inject(Router).navigate).mock.calls)
      .toContainEqual([['/workspace/settings/security']]);

    expect(accountService.linkExternalLogin).toHaveBeenCalledOnce();
  });

  // 后退键重放旧回调：会话仍在时直接回到应用，而不是对已登录用户显示"登录失败"。
  it('enters the application when a replayed callback fails but the session is still valid', async () => {
    returnWith({ intent: 'login', error: 'failed' });

    fixture.detectChanges();
    await expect
      .poll(() => (fixture.nativeElement as HTMLElement).querySelector('a[href="/auth/login"]'))
      .not.toBeNull();

    expect(accountService.externalLoginCallback).not.toHaveBeenCalled();
    // 没有本次下发会话的结果：先读当前用户探测会话，再进入应用
    expect(authService.loadUser).toHaveBeenCalledOnce();
    expect(calls).toEqual(['establish', 'navigate']);
  });
});
