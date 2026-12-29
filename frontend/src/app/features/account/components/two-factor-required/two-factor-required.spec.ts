import { HttpErrorResponse } from '@angular/common/http';
import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { toast } from '@spartan-ng/brain/sonner';
import { EMPTY, of, throwError } from 'rxjs';

// prettier-ignore
import {
  confirmWithPassword,
  reauthenticateForm,
  reauthenticateMethod,
  reauthenticationAuthStub,
} from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { ApplicationHttpError } from '../../../../core/errors/application-http-error';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { FullPageNavigationService } from '../../../../core/routing/full-page-navigation-service';
import { ReturnUrlService } from '../../../../core/routing/return-url-service';
import { AuthService } from '../../../../core/services/auth-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import { SessionContextService } from '../../../../core/services/session-context-service';
import { CREATION_OPTIONS, fakeAttestation } from '../../../../core/webauthn/webauthn.testing';
import { SecurityConfigOutputDto } from '../../../../shared/dtos/account-security.dto';
import { AccountService } from '../../services/account-service';
import { RecoveryCodes } from '../recovery-codes/recovery-codes';
import { TwoFactorSetup } from '../two-factor-setup/two-factor-setup';
import { TwoFactorRequired } from './two-factor-required';

import type { Mock } from 'vitest';

/** 组织强制两步验证时的受限会话页：设置完成 → 展示恢复码 → 刷新会话上下文后回到原目标或进入应用。 */
describe('TwoFactorRequired', () => {
  let fixture: ComponentFixture<TwoFactorRequired>;
  let auth: ReturnType<typeof reauthenticationAuthStub> & {
    loadUser: Mock;
    logout: Mock;
    currentUser: () => unknown;
  };
  let establish: Mock<() => Promise<void>>;
  let canAccessPlatform: Mock<() => boolean>;
  let navigate: Mock;
  let navigateByUrl: Mock;
  /** 设置页地址上的查询参数；页面在离开时才读，用例可以在那之前设定。 */
  let queryParams: Record<string, string>;
  /** 注册摘要：默认部署没配通行密钥，页面只给身份验证器（与改造前一致）。 */
  let config: WritableSignal<SecurityConfigOutputDto | null | undefined>;
  let account: {
    beginTwoFactorSetup: Mock;
    enableTwoFactor: Mock;
    beginPasskeyRegistration: Mock;
    completePasskeyRegistration: Mock;
  };

  function setup(): TwoFactorSetup | undefined {
    return fixture.debugElement.query(By.directive(TwoFactorSetup))?.componentInstance as
      TwoFactorSetup | undefined;
  }

  function recoveryCodes(): RecoveryCodes | undefined {
    return fixture.debugElement.query(By.directive(RecoveryCodes))?.componentInstance as
      RecoveryCodes | undefined;
  }

  /** 走到恢复码那一步：由真实的设置组件发出启用结果。 */
  async function enable(): Promise<void> {
    setup()!.enabled.emit(['code-1', 'code-2']);
    await fixture.whenStable();
  }

  async function confirmCodesSaved(): Promise<void> {
    recoveryCodes()!.done.emit();
    await fixture.whenStable();
  }

  beforeEach(async () => {
    auth = {
      ...reauthenticationAuthStub(),
      loadUser: vi.fn(() => of(undefined)),
      logout: vi.fn(),
      currentUser: () => ({ hasPassword: true, isTwoFactorEnabled: false }),
    };
    establish = vi.fn(async () => undefined);
    canAccessPlatform = vi.fn(() => false);
    queryParams = {};
    config = signal<SecurityConfigOutputDto | null | undefined>({
      registrationEnabled: true,
      passkeysAvailable: false,
    } as SecurityConfigOutputDto);
    account = {
      beginTwoFactorSetup: vi.fn(() => EMPTY),
      enableTwoFactor: vi.fn(),
      beginPasskeyRegistration: vi.fn(() => of({ options: CREATION_OPTIONS })),
      completePasskeyRegistration: vi.fn(() =>
        of({ passkey: { id: 'passkey-1' }, recoveryCodes: ['code-1', 'code-2'] }),
      ),
    };
    vi.spyOn(toast, 'error').mockImplementation(() => '');

    TestBed.configureTestingModule({
      imports: [TwoFactorRequired],
      // prettier-ignore
      providers: [
        provideRouter([]),
        ...provideTranslocoTesting(['en']),
        { provide: AuthService, useValue: auth },
        { provide: AuthorizationService, useValue: { canAccessPlatform } },
        { provide: SessionContextService, useValue: { establish, enter: async (navigate: () => Promise<unknown>) => { await establish(); return navigate(); } } },
        // 设置组件只需能完成首次加载，它自己的流程由它的用例负责
        { provide: AccountService, useValue: account },
        { provide: SecurityConfigService, useValue: { config, refresh: vi.fn() } },
        {
          provide: ActivatedRoute,
          useValue: { get snapshot() { return { queryParamMap: convertToParamMap(queryParams) }; } },
        },
      ],
    });

    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true) as Mock;
    navigateByUrl = vi
      .spyOn(TestBed.inject(Router), 'navigateByUrl')
      .mockResolvedValue(true) as Mock;
    fixture = TestBed.createComponent(TwoFactorRequired);
    await fixture.whenStable();
  });

  afterEach(() => fixture.destroy());

  function description(): string {
    return (fixture.nativeElement as HTMLElement)
      .querySelector('[data-testid="two-factor-required-description"]')!
      .textContent!.trim();
  }

  // 授权请求要求多因素而送来登记的会话不受组织强制：不说组织要求，只说明这次操作需要
  it('tells only a restricted session that the organization requires two-factor authentication', async () => {
    // 单测词条为空、文案回落成键名
    expect(description()).toBe('account.twoFactorRequired.actionDescription');

    fixture.destroy();
    auth.currentUser = () => ({
      hasPassword: true,
      isTwoFactorEnabled: false,
      twoFactorSetupRequired: true,
    });
    fixture = TestBed.createComponent(TwoFactorRequired);
    await fixture.whenStable();

    expect(description()).toBe('account.twoFactorRequired.description');
  });

  it('starts at the setup step and cannot be cancelled', () => {
    expect(setup()).toBeDefined();
    // 受限会话只能到这里：可取消的话就退回一个哪儿也去不了的状态
    expect(setup()!.cancellable()).toBe(false);
    expect(recoveryCodes()).toBeUndefined();
  });

  it('shows the recovery codes after enabling, before leaving the page', async () => {
    await enable();

    expect(setup()).toBeUndefined();
    expect(recoveryCodes()!.codes()).toEqual(['code-1', 'code-2']);
    expect(auth.loadUser).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('rebuilds the session and enters the workspace once the codes are saved', async () => {
    await enable();

    await confirmCodesSaved();

    expect(auth.loadUser).toHaveBeenCalledOnce();
    expect(establish).toHaveBeenCalledOnce();
    expect(auth.loadUser.mock.invocationCallOrder[0]).toBeLessThan(
      establish.mock.invocationCallOrder[0],
    );
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/workspace']);
  });

  it.each(['loadUser', 'establish', 'navigate'])(
    'restores the setup page when %s fails',
    async (step) => {
      await enable();
      const error = new Error('Preparation failed');
      if (step === 'loadUser') auth.loadUser.mockReturnValue(throwError(() => error));
      if (step === 'establish') establish.mockRejectedValue(error);
      if (step === 'navigate') navigate.mockRejectedValue(error);
      const host = fixture.nativeElement as HTMLElement;
      host.querySelector<HTMLButtonElement>('#recovery-codes-acknowledged')!.click();
      await fixture.whenStable();
      const done = host.querySelector<HTMLButtonElement>('[data-testid="recovery-codes-done"]')!;
      expect(done.disabled).toBe(false);
      done.click();
      await expect.poll(() => vi.mocked(toast.error).mock.calls.length).toBe(1);
      await fixture.whenStable();
      expect(host.querySelector('[inert]')).toBeNull();
      expect(host.querySelector('[data-auth-transition]')).toBeNull();
      expect(toast.error).toHaveBeenCalled();
    },
  );

  it('enters the platform when the user may access it', async () => {
    canAccessPlatform.mockReturnValue(true);
    await enable();

    await confirmCodesSaved();

    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/platform']);
  });

  // 被拦下时要去的地方：设置完成、会话上下文就位之后回到那里，而不是固定的首页
  it('returns to the page the session was heading to once the codes are saved', async () => {
    queryParams = { returnUrl: '/platform/users?offset=20' };
    await enable();

    await confirmCodesSaved();

    expect(establish).toHaveBeenCalledOnce();
    expect(establish.mock.invocationCallOrder[0]).toBeLessThan(
      navigateByUrl.mock.invocationCallOrder[0],
    );
    expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/platform/users?offset=20');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('ignores a target that leaves the site and enters the workspace instead', async () => {
    queryParams = { returnUrl: 'https://evil.example/' };
    await enable();

    await confirmCodesSaved();

    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/workspace']);
  });

  // 授权请求被受限会话拦下：设置完成后整页回到同一个缓存的授权请求。授权端点会重新校验会话，
  // 离开前不再读当前用户、不建立会话上下文（不在即将离开的页面上应用账户偏好）
  it('continues an authorization request with a full page load', async () => {
    const target = '/connect/authorize?client_id=resource&request_uri=urn%3Aabc';
    queryParams = { returnUrl: target };
    const leave = vi
      .spyOn(TestBed.inject(FullPageNavigationService), 'replace')
      .mockImplementation(() => undefined);
    await enable();

    await confirmCodesSaved();

    expect(leave).toHaveBeenCalledExactlyOnceWith(target);
    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(auth.loadUser).not.toHaveBeenCalled();
    expect(establish).not.toHaveBeenCalled();
  });

  it('stays on the page with an error when the session cannot be rebuilt', async () => {
    auth.loadUser.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })),
    );
    await enable();

    await confirmCodesSaved();

    expect(toast.error).toHaveBeenCalledOnce();
    expect(establish).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    // 恢复码仍在，人可以再点一次
    expect(recoveryCodes()).toBeDefined();
  });

  it('signs out from the sign-out button', async () => {
    const signOut = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[data-testid="two-factor-required-sign-out"]',
    )!;

    signOut.click();

    expect(auth.logout).toHaveBeenCalledOnce();
  });

  describe('with passkeys available', () => {
    function byTestId(id: string): HTMLButtonElement | null {
      return (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
        `[data-testid="${id}"]`,
      );
    }

    async function settle(): Promise<void> {
      for (let i = 0; i < 3; i++) {
        await fixture.whenStable();
        fixture.detectChanges();
      }
    }

    beforeEach(async () => {
      config.set({ registrationEnabled: true, passkeysAvailable: true } as SecurityConfigOutputDto);
      await settle();
    });
    afterEach(() => vi.restoreAllMocks());

    // 首选通行密钥：一步完成；第一个独立因子带来恢复码，保存之后才离开
    it('offers creating a passkey first and shows the recovery codes it brings', async () => {
      const create = vi
        .spyOn(navigator.credentials, 'create')
        .mockResolvedValue(fakeAttestation('cred-1'));
      expect(setup()).toBeUndefined();

      byTestId('two-factor-required-create-passkey')!.click();
      await settle();

      expect(create).toHaveBeenCalledTimes(1);
      expect(account.completePasskeyRegistration).toHaveBeenCalledExactlyOnceWith({
        credential: expect.objectContaining({ id: 'cred-1' }),
        name: expect.any(String),
      });
      expect(recoveryCodes()!.codes()).toEqual(['code-1', 'code-2']);
      expect(auth.loadUser).not.toHaveBeenCalled();

      await confirmCodesSaved();

      expect(auth.loadUser).toHaveBeenCalledOnce();
      expect(navigate).toHaveBeenCalledExactlyOnceWith(['/workspace']);
    });

    it('continues right away when no recovery codes come back', async () => {
      vi.spyOn(navigator.credentials, 'create').mockResolvedValue(fakeAttestation());
      account.completePasskeyRegistration.mockReturnValue(
        of({ passkey: { id: 'passkey-1' }, recoveryCodes: [] }),
      );

      byTestId('two-factor-required-create-passkey')!.click();
      await settle();

      expect(recoveryCodes()).toBeUndefined();
      expect(auth.loadUser).toHaveBeenCalledOnce();
      expect(navigate).toHaveBeenCalledExactlyOnceWith(['/workspace']);
    });

    // 会话不够新：确认身份之后停在"创建通行密钥"，本人再点一次才调起浏览器
    it('waits for another click after confirming identity', async () => {
      const create = vi.spyOn(navigator.credentials, 'create').mockResolvedValue(fakeAttestation());
      account.beginPasskeyRegistration
        .mockReturnValueOnce(
          throwError(() =>
            ApplicationHttpError.from(
              new HttpErrorResponse({
                status: 400,
                error: { status: 400, code: 'Auth:ReauthenticationRequired', detail: 'Confirm.' },
              }),
              { method: 'POST' },
            ),
          ),
        )
        .mockReturnValueOnce(of({ options: CREATION_OPTIONS }));

      byTestId('two-factor-required-create-passkey')!.click();
      await settle();
      expect(reauthenticateMethod()).toBe('password');

      await confirmWithPassword(fixture, 'Secret#123456');
      await settle();

      expect(auth.verifyPassword).toHaveBeenCalledExactlyOnceWith('Secret#123456');
      expect(account.beginPasskeyRegistration).toHaveBeenCalledTimes(2);
      expect(create).not.toHaveBeenCalled();
      expect(byTestId('two-factor-required-passkey-continue')).not.toBeNull();

      byTestId('two-factor-required-create-passkey')!.click();
      await settle();

      expect(create).toHaveBeenCalledTimes(1);
      expect(recoveryCodes()).toBeDefined();
    });

    // 授权请求要求多因素而送来首次登记，登记途中跨过了有效期：两种登记的确认身份都只能重新登录。
    // 登录回跳不认设置页自身的地址，重新登录的目标必须是内层的授权请求，登录后整页回到同一个请求
    describe('when signing in again during an enrollment sent by an authorization request', () => {
      const target = '/connect/authorize?client_id=resource&request_uri=urn%3Aabc';

      function signInAgainRequired(): ApplicationHttpError {
        return ApplicationHttpError.from(
          new HttpErrorResponse({
            status: 400,
            error: { status: 400, code: 'Auth:SignInAgainRequired', detail: 'Sign in again.' },
          }),
          { method: 'POST' },
        );
      }

      async function signInAgain(): Promise<void> {
        await vi.waitFor(() => expect(reauthenticateMethod()).toBe('signInAgain'));
        reauthenticateForm()!
          .querySelector<HTMLButtonElement>('[data-testid="reauthenticate-sign-in-again-submit"]')!
          .click();
        await settle();
      }

      /**
       * 重新登录之后的回跳：`AuthService.signInAgain` 退出后去 `/auth/login?returnUrl=…`，登录成功后登录页
       * 把同一个 `returnUrl` 交给 `ReturnUrlService.navigate`。这里按同一条路径走一遍，断言整页回到原授权请求。
       */
      async function expectSameAuthorizationRequestContinues(): Promise<void> {
        expect(auth.signInAgain).toHaveBeenCalledOnce();
        const [returnUrl] = auth.signInAgain.mock.calls[0] as [string];
        const login = TestBed.inject(Router).parseUrl(
          `/auth/login?returnUrl=${encodeURIComponent(returnUrl)}`,
        );
        const leave = vi
          .spyOn(TestBed.inject(FullPageNavigationService), 'replace')
          .mockImplementation(() => undefined);
        const fallback = vi.fn(async () => true);

        const outcome = await TestBed.inject(ReturnUrlService).navigate(
          login.queryParamMap.get('returnUrl'),
          fallback,
        );

        expect(outcome).toBe('left');
        expect(leave).toHaveBeenCalledExactlyOnceWith(target);
        expect(fallback).not.toHaveBeenCalled();
      }

      beforeEach(() => {
        queryParams = { returnUrl: target };
      });

      it('continues the authorization request after signing in again from the passkey enrollment', async () => {
        vi.spyOn(navigator.credentials, 'create').mockResolvedValue(fakeAttestation());
        account.completePasskeyRegistration.mockReturnValue(
          throwError(() => signInAgainRequired()),
        );

        byTestId('two-factor-required-create-passkey')!.click();
        await settle();
        await signInAgain();

        await expectSameAuthorizationRequestContinues();
      });

      it('continues the authorization request after signing in again from the authenticator setup', async () => {
        account.beginTwoFactorSetup.mockReturnValue(
          of({
            setupId: 'setup-1',
            secret: 'JBSWY3DPEHPK3PXP',
            otpAuthUri: 'otpauth://totp/App:alice?secret=JBSWY3DPEHPK3PXP',
          }),
        );
        account.enableTwoFactor.mockReturnValue(throwError(() => signInAgainRequired()));
        byTestId('two-factor-required-use-authenticator')!.click();
        await settle();

        const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
          'input#two-factor-setup-code',
        )!;
        input.value = '123456';
        input.dispatchEvent(new Event('input'));
        await settle();
        byTestId('two-factor-enable')!.click();
        await settle();
        await signInAgain();

        expect(account.enableTwoFactor).toHaveBeenCalledExactlyOnceWith('setup-1', '123456');
        await expectSameAuthorizationRequestContinues();
      });
    });

    it('switches to the authenticator setup and back', async () => {
      byTestId('two-factor-required-use-authenticator')!.click();
      await settle();

      expect(setup()).toBeDefined();
      expect(byTestId('two-factor-required-create-passkey')).toBeNull();

      byTestId('two-factor-required-use-passkey')!.click();
      await settle();

      expect(setup()).toBeUndefined();
      expect(byTestId('two-factor-required-create-passkey')).not.toBeNull();
    });

    it('offers only the authenticator when the deployment has no passkeys', async () => {
      config.set({
        registrationEnabled: true,
        passkeysAvailable: false,
      } as SecurityConfigOutputDto);
      await settle();

      expect(setup()).toBeDefined();
      expect(byTestId('two-factor-required-use-passkey')).toBeNull();
    });
  });
});
