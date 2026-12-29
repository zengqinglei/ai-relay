import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { provideTranslocoScope, TranslocoService } from '@jsverse/transloco';
import { toast } from '@spartan-ng/brain/sonner';
// prettier-ignore
import {
  of, throwError,
  Observable,
} from 'rxjs';

import { ApplicationHttpError } from '../../../../core/errors/application-http-error';
import { permissionGuard } from '../../../../core/guards/permission-guard';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { FullPageNavigationService } from '../../../../core/routing/full-page-navigation-service';
import { AuthService } from '../../../../core/services/auth-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LanguageService } from '../../../../core/services/language-service';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import { SessionContextService } from '../../../../core/services/session-context-service';
import { StartupService } from '../../../../core/services/startup-service';
import { renderSubmission } from '../../../../core/validation/form-submission.testing';
import {
  fakeAssertion,
  REQUEST_OPTIONS,
  webAuthnError,
} from '../../../../core/webauthn/webauthn.testing';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { ExternalLoginProvidersOutputDto } from '../../dtos/account.dto';
import { AccountService } from '../../services/account-service';
import { Login } from './login';

import type { Mock, MockedObject } from 'vitest';

/**
 * 登录提交路径。returnUrl 来自查询串，只接受本地绝对路径（`//host` 与含 `://` 的一律丢弃），
 * 防止登录后被送往外站。
 */

/** 授权端点送来的原目标：缓存请求的引用与重新认证证明原样带回。 */
const AUTHORIZE =
  '/connect/authorize?client_id=resource&request_uri=urn%3Aabc&reauthentication=proof';

/** 按钮处于忙碌态：禁用并显示加载。 */
function busy(button: Element | null): boolean {
  return (button as HTMLButtonElement).disabled && button!.querySelector('hlm-spinner') !== null;
}

/** 等一串微任务（请求回来之后的收尾）落定。 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}

describe('Login', () => {
  let fixture: ComponentFixture<Login>;
  let component: Login;
  let router: Router;
  let authService: Pick<
    MockedObject<AuthService>,
    'login' | 'loadUser' | 'clearAuthData' | 'currentUser'
  >;
  let currentUser: WritableSignal<{
    twoFactorSetupRequired?: boolean;
  } | null>;
  let authorization: AuthorizationService;
  let queryParams: Record<string, string>;
  // 部署已配置的提供商。每次读取时取当前值，重试用例在两次请求之间换掉它。
  let externalProviders: Observable<ExternalLoginProvidersOutputDto>;

  /** @param initialize 为 false 时只构造组件、不触发 `ngOnInit`，用于核对构造期没有副作用。 */
  async function setUp(initialize = true): Promise<void> {
    currentUser = signal<{
      twoFactorSetupRequired?: boolean;
    } | null>(null);
    authService = {
      login: vi.fn().mockName('AuthService.login'),
      loadUser: vi.fn().mockName('AuthService.loadUser'),
      clearAuthData: vi.fn().mockName('AuthService.clearAuthData'),
      currentUser: currentUser as never,
    };
    // 具体载荷与本用例无关：登录流程只关心"成功/失败"和随后的跳转。
    authService.login.mockReturnValue(of(undefined) as never);
    authService.loadUser.mockReturnValue(of(undefined) as never);

    await TestBed.configureTestingModule({
      imports: [Login],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en', 'zh-CN']),
        provideTranslocoScope('account'),
        { provide: AuthService, useValue: authService },
        // 真实 permissionGuard 会先等启动流结束；登录页自身不依赖它，给个已完成的桩即可。
        { provide: StartupService, useValue: { settled: () => of(true) } },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(queryParams) } },
        },
      ],
    }).compileComponents();

    // 登录成功后会建立会话上下文（拉权限 + 拉设置）来决定落地页；不打桩的话这些真实请求
    // 永远等不到响应，用例会以超时失败，而不是报出真正的断言。
    authorization = TestBed.inject(AuthorizationService);
    vi.spyOn(TestBed.inject(SessionContextService), 'establish').mockResolvedValue();
    vi.spyOn(TestBed.inject(SessionContextService), 'enter').mockImplementation(
      async (navigate) => {
        await TestBed.inject(SessionContextService).establish();
        return navigate();
      },
    );
    vi.spyOn(TestBed.inject(SessionContextService), 'clear');
    vi.spyOn(TestBed.inject(AccountService), 'getExternalLoginProviders').mockImplementation(
      () => externalProviders,
    );

    // 与应用启动和路由解析器相同：组件创建前语言与功能词条必须已就位。
    await TestBed.inject(LanguageService).initialized;
    await TestBed.inject(LanguageService).loadScopes(['account']);
    fixture = TestBed.createComponent(Login);
    component = fixture.componentInstance;
    router = TestBed.inject(Router);

    vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);

    if (!initialize) {
      return;
    }
    fixture.detectChanges();
    // 登录页初始化时清理旧主体，等待这次退回设备语言后再测试用户切换。
    await TestBed.inject(LanguageService).setDeviceLang('en');
  }

  function fillValidCredentials(): void {
    component.loginForm.usernameOrEmail().value.set('admin');
    component.loginForm.password().value.set('Admin@123456');
  }

  beforeEach(() => {
    queryParams = {};
    externalProviders = of({ providers: ['github', 'google'] });
  });

  it('sends the longer session selection only after the checkbox is checked', async () => {
    await setUp();
    TestBed.tick();
    TestBed.inject(HttpTestingController)
      .match('/api/v1/auth/security-config')
      .forEach((request) => request.flush({ allowKeepSignedIn: true }));
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const checkbox = host.querySelector<HTMLElement>('button#login-keep-signed-in')!;
    const forgotLink = host.querySelector('[data-testid="forgot-password"]')!;
    const checkboxField = checkbox.closest('[data-slot="field"]')!;
    expect(checkboxField.nextElementSibling).toBe(forgotLink);
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    checkbox.click();
    fixture.detectChanges();
    fillValidCredentials();
    await component.onSubmit();

    expect(authService.login).toHaveBeenCalledWith({
      usernameOrEmail: 'admin',
      password: 'Admin@123456',
      keepSignedIn: true,
    });
  });

  it('hides the longer session choice when the tenant disables it', async () => {
    await setUp();
    TestBed.tick();
    TestBed.inject(HttpTestingController)
      .match('/api/v1/auth/security-config')
      .forEach((request) => request.flush({ allowKeepSignedIn: false }));
    fixture.detectChanges();

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('#login-keep-signed-in'),
    ).toBeNull();
  });

  // 每次进入登录页都取当前注册策略：管理员可能在上次读取之后重新开放了注册
  it('reads the registration policy again each time the page is entered', async () => {
    await setUp();
    const http = TestBed.inject(HttpTestingController);
    TestBed.tick();
    http
      .match('/api/v1/auth/security-config')
      .forEach((request) => request.flush({ registrationEnabled: false }));
    expect(TestBed.inject(SecurityConfigService).registrationOpen()).toBe(false);

    fixture.destroy();
    TestBed.createComponent(Login);
    TestBed.tick();

    expect(http.match('/api/v1/auth/security-config')).toHaveLength(1);
  });

  it('clears the previous subject on init rather than on construction, exactly once', async () => {
    await setUp(false);
    expect(TestBed.inject(SessionContextService).clear).not.toHaveBeenCalled();
    expect(authService.clearAuthData).not.toHaveBeenCalled();

    fixture.detectChanges();
    fixture.detectChanges();

    expect(TestBed.inject(SessionContextService).clear).toHaveBeenCalledOnce();
    expect(authService.clearAuthData).toHaveBeenCalledOnce();
  });

  it('keeps the existing context and displays credentials when reauthentication is required', async () => {
    queryParams = { reauthenticate: 'true' };
    await setUp();
    currentUser.set({});
    fixture.detectChanges();
    expect(TestBed.inject(SessionContextService).clear).not.toHaveBeenCalled();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('input[type="password"]'),
    ).not.toBeNull();
    fillValidCredentials();
    await component.onSubmit();
    expect(authService.login).toHaveBeenCalled();
    expect(TestBed.inject(SessionContextService).clear).toHaveBeenCalledOnce();
    expect(TestBed.inject(SessionContextService).establish).toHaveBeenCalledOnce();
  });

  it('keeps the existing context when reauthentication credentials fail', async () => {
    queryParams = { reauthenticate: 'true' };
    await setUp();
    currentUser.set({});
    authService.login.mockReturnValue(throwError(() => ({ status: 401 })));
    fillValidCredentials();
    await component.onSubmit();
    expect(TestBed.inject(SessionContextService).clear).not.toHaveBeenCalled();
    expect(TestBed.inject(SessionContextService).establish).not.toHaveBeenCalled();
    expect(currentUser()).not.toBeNull();
  });

  /** b 在文档顺序上位于 a 之后。 */
  function follows(a: Element, b: Element): boolean {
    return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  }

  // 找回入口紧跟口令框、在登录按钮之前；填的是邮箱时经导航状态带过去，地址栏里不留邮箱
  it('links to password recovery after the password and carries an entered email', async () => {
    await setUp();
    const host = fixture.nativeElement as HTMLElement;
    const link = host.querySelector<HTMLAnchorElement>('[data-testid="forgot-password"]')!;

    expect(link.getAttribute('href')).toBe('/auth/forgot-password');
    expect(follows(host.querySelector('#password')!, link)).toBe(true);
    expect(follows(link, host.querySelector('button[type="submit"]')!)).toBe(true);

    component.loginForm.usernameOrEmail().value.set('someone@example.test');
    fixture.detectChanges();
    link.click();
    expect(router.navigateByUrl).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ state: { email: 'someone@example.test' } }),
    );

    component.loginForm.usernameOrEmail().value.set('admin');
    fixture.detectChanges();
    link.click();
    expect(router.navigateByUrl).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ state: {} }),
    );
  });

  // 租户先于凭据（它决定凭据在哪里校验）；外部登录是替代路径，放在登录按钮之后
  it('puts the tenant before the credentials and external sign-in after the submit button', async () => {
    await setUp();
    await fixture.whenStable();
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const divider = host.querySelector('[data-testid="external-divider"]')!;

    expect(follows(host.querySelector('button[type="submit"]')!, divider)).toBe(true);
    expect(follows(divider, host.querySelector('[data-testid="external-login-github"]')!)).toBe(
      true,
    );
  });

  // 注册是次要入口：排在登录与外部登录之后，提示语与链接之间不多出空白；关闭自助注册时不给入口
  it('puts the sign-up prompt last and hides it when self sign-up is closed', async () => {
    await setUp();
    await fixture.whenStable();
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const prompt = host.querySelector('[data-testid="register-prompt"]')!;

    // 测试不加载词条，显示的是键：两键直接相连即模板里没有多出的空白
    expect(prompt.textContent!.trim()).toBe('account.login.noAccountaccount.login.registerNow');
    expect(prompt.querySelector('a')!.getAttribute('href')).toBe('/auth/register');
    expect(follows(host.querySelector('button[type="submit"]')!, prompt)).toBe(true);
    expect(follows(host.querySelector('[data-testid="external-login-github"]')!, prompt)).toBe(
      true,
    );

    TestBed.inject(HttpTestingController)
      .match('/api/v1/auth/security-config')
      .forEach((request) => request.flush({ registrationEnabled: false }));
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="register-prompt"]')).toBeNull();
  });

  /** 页面上显示出来的校验提示（未显示的 hlm-field-error 不渲染内容）。 */
  function shownErrors(): string[] {
    return Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('hlm-field-error'))
      .map((element) => element.textContent!.trim())
      .filter((text) => text.length > 0);
  }

  /** 校验提示按错误类型取词条（`validation.<kind>`），参数来自校验器的错误对象，切换语言后随之更新。 */
  it('shows validation errors by kind, with their parameters, in the active language', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']);
    await setUp();
    const transloco = TestBed.inject(TranslocoService);
    transloco.setTranslation(
      { validation: { required: 'Required', minLength: 'At least {{minLength}}' } },
      'en',
    );
    transloco.setTranslation(
      { validation: { required: '必填', minLength: '至少 {{minLength}} 位' } },
      'zh-CN',
    );
    component.loginForm.usernameOrEmail().value.set('ab');
    await component.onSubmit();
    await fixture.whenStable();

    expect(shownErrors()).toEqual(['At least 3', 'Required']);

    transloco.setActiveLang('zh-CN');
    await fixture.whenStable();

    expect(shownErrors()).toEqual(['至少 3 位', '必填']);
  });

  // 标签与按钮文案经模板结构指令的 t 取得：切换语言后已渲染的表单要换成新语言。
  // 防不住"文案改回组件里的 translate()"——那一条由 setting-section.spec 钉住。
  it('re-renders form labels and the submit button when the language changes', async () => {
    await setUp();
    const transloco = TestBed.inject(TranslocoService);
    transloco.setTranslation({ login: { password: '密码', submit: '登录' } }, 'account/zh-CN');
    const host = fixture.nativeElement as HTMLElement;
    const passwordLabel = () => host.querySelector('label[for="password"]')!.textContent!.trim();
    const submitText = () => host.querySelector('button[type="submit"]')!.textContent!.trim();
    expect(passwordLabel()).toBe('account.login.password');
    expect(submitText()).toBe('account.login.submit');

    transloco.setActiveLang('zh-CN');
    await fixture.whenStable();

    expect(passwordLabel()).toBe('密码');
    expect(submitText()).toBe('登录');
  });

  it('waits until login is attempted before showing field errors and clears corrections immediately', async () => {
    await setUp();
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '#usernameOrEmail',
    )!;
    input.focus();
    input.blur();
    await fixture.whenStable();
    expect(shownErrors()).toEqual([]);
    await renderSubmission(fixture, () => component.onSubmit());
    expect(shownErrors().length).toBeGreaterThan(0);
    input.value = 'valid_name';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect(authService.login).not.toHaveBeenCalled();
  });

  it('does not send a login request when the form is invalid', async () => {
    await setUp();

    // 空表单直接提交：应停在原地并标记为已触碰，让校验信息显示出来。
    await component.onSubmit();

    expect(authService.login).not.toHaveBeenCalled();
    expect(component.loginForm().touched()).toBe(true);
    expect(component.isLoading()).toBe(false);
  });

  // 密码管理器按 autocomplete 取用与保存凭据：缺了它，已保存的账号口令填不进来
  it('marks the credential fields for password managers and passkey autofill', async () => {
    await setUp();
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('#usernameOrEmail')?.getAttribute('autocomplete')).toBe(
      'username webauthn',
    );
    expect(host.querySelector('#password')?.getAttribute('autocomplete')).toBe('current-password');
  });

  it('keeps the login shell visible and does not show success when navigation is cancelled', async () => {
    await setUp();
    fillValidCredentials();
    vi.spyOn(toast, 'success').mockReturnValue('');
    vi.mocked(router.navigate).mockResolvedValue(false);
    vi.mocked(router.navigateByUrl).mockResolvedValue(false);
    await component.onSubmit();
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('app-auth-shell')).not.toBeNull();
    expect(host.querySelector('[inert], .invisible, [data-auth-transition]')).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
    expect(component.isLoading()).toBe(false);
  });

  it.each(['clear', 'loadUser', 'establish', 'navigate'])(
    'restores the shell after %s throws',
    async (step) => {
      await setUp();
      fillValidCredentials();
      vi.spyOn(toast, 'error').mockReturnValue('');
      const error = new Error('Preparation failed');
      const session = TestBed.inject(SessionContextService);
      if (step === 'clear')
        vi.mocked(session.clear).mockImplementation(() => {
          throw error;
        });
      if (step === 'loadUser') authService.loadUser.mockReturnValue(throwError(() => error));
      if (step === 'establish') vi.mocked(session.establish).mockRejectedValue(error);
      if (step === 'navigate') {
        vi.mocked(router.navigate).mockRejectedValue(error);
        vi.mocked(router.navigateByUrl).mockRejectedValue(error);
      }
      await component.onSubmit();
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).querySelector('[inert]')).toBeNull();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('[data-auth-transition]'),
      ).toBeNull();
      expect(component.isLoading()).toBe(false);
      expect(toast.error).toHaveBeenCalled();
    },
  );

  it('navigates to a safe local returnUrl after a successful login', async () => {
    queryParams = { returnUrl: '/platform/users' };
    await setUp();
    fillValidCredentials();

    await component.onSubmit();

    expect(authService.login).toHaveBeenCalled();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/platform/users');
    // SPA 内跳转后登录页随路由销毁；导航被守卫取消时人还在这里，按钮不能一直转
    expect(component.isLoading()).toBe(false);
  });

  // 还要第二步：服务端只写了临时 Cookie，第二步在独立页面完成；原目标随之带过去，不读当前用户
  it('goes to the second step page with the return address when two-factor is required', async () => {
    queryParams = { returnUrl: '/platform/users?offset=20' };
    await setUp();
    authService.login.mockReturnValue(of({ requiresTwoFactor: true }) as never);
    fillValidCredentials();

    await component.onSubmit();

    expect(navigatedUrls()).toEqual([
      '/auth/two-factor?returnUrl=%2Fplatform%2Fusers%3Foffset%3D20',
    ]);
    expect(authService.loadUser).not.toHaveBeenCalled();
    expect(TestBed.inject(SessionContextService).establish).not.toHaveBeenCalled();
  });

  it('sends a restricted session (organization requires two-factor) straight to the setup page without establishing session context', async () => {
    queryParams = { returnUrl: '/platform/users?offset=20' };
    await setUp();
    authService.loadUser.mockImplementation(() => {
      currentUser.set({ twoFactorSetupRequired: true });
      return of(undefined) as never;
    });
    fillValidCredentials();

    await component.onSubmit();

    // 原目标随之带去设置页，设置完成后回到那里
    expect(navigatedUrls()).toEqual([
      '/auth/two-factor-setup?returnUrl=%2Fplatform%2Fusers%3Foffset%3D20',
    ]);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(TestBed.inject(SessionContextService).establish).not.toHaveBeenCalled();
  });

  // 授权端点把未登录的授权请求送来这里：登录后整页回到它，原样保留缓存请求的引用与证明
  it('returns to an authorization request with a full page load after signing in', async () => {
    queryParams = { returnUrl: AUTHORIZE };
    await setUp();
    const leave = vi
      .spyOn(TestBed.inject(FullPageNavigationService), 'replace')
      .mockImplementation(() => undefined);
    fillValidCredentials();

    await component.onSubmit();

    expect(leave).toHaveBeenCalledExactlyOnceWith(AUTHORIZE);
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  // 整页离开前不改界面：授权端点会重新校验会话、证明与首绑要求，资源应用启动时自建上下文。
  // 这里再读当前用户、应用账户偏好或弹成功提示，即将离开的页面会先闪一下；按钮转到页面离开为止
  it('leaves for an authorization request without changing the page it is leaving', async () => {
    queryParams = { returnUrl: AUTHORIZE };
    await setUp();
    vi.spyOn(TestBed.inject(FullPageNavigationService), 'replace').mockImplementation(
      () => undefined,
    );
    const success = vi.spyOn(toast, 'success').mockImplementation(() => '');
    fillValidCredentials();

    await component.onSubmit();
    fixture.detectChanges();

    expect(authService.loadUser).not.toHaveBeenCalled();
    expect(TestBed.inject(SessionContextService).establish).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(
      busy((fixture.nativeElement as HTMLElement).querySelector('button[type="submit"]')),
    ).toBe(true);
  });

  it('restores the form when the full page load cannot start', async () => {
    queryParams = { returnUrl: AUTHORIZE };
    await setUp();
    vi.spyOn(TestBed.inject(FullPageNavigationService), 'replace').mockImplementation(() => {
      throw new Error('navigation blocked');
    });
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    fillValidCredentials();

    await component.onSubmit();

    expect(error).toHaveBeenCalledOnce();
    expect(component.isLoading()).toBe(false);
  });

  /** 经 navigateByUrl 发出的导航，按地址栏形式读出（UrlTree 与字符串一视同仁）。 */
  function navigatedUrls(): string[] {
    return vi
      .mocked(router.navigateByUrl)
      .mock.calls.map(([url]) => (typeof url === 'string' ? url : router.serializeUrl(url)));
  }

  for (const hostile of [
    '//evil.example.com',
    'https://evil.example.com',
    'javascript://evil',
    '/\\evil.example.com',
  ]) {
    it(`discards an off-site returnUrl: ${hostile}`, async () => {
      queryParams = { returnUrl: hostile };
      await setUp();
      fillValidCredentials();

      await component.onSubmit();

      // 登录成功后被送到外站，是钓鱼链接最省事的一种玩法。
      expect(router.navigateByUrl).not.toHaveBeenCalled();
      expect(router.navigate).toHaveBeenCalled();
    });
  }

  it('shows only the failure toast, not the success toast, when establishing the session fails', async () => {
    await setUp();
    fillValidCredentials();
    (TestBed.inject(SessionContextService).establish as Mock).mockRejectedValue(
      new Error('settings unavailable'),
    );
    // toast 是模块级单例对象，组件与此处引用同一个，改它的方法组件立刻看得见。
    const success = vi.spyOn(toast, 'success').mockImplementation(() => '');
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');

    await component.onSubmit();

    // 先弹「登录成功」再弹「登录失败」的话，用户看到的是两条互相打脸的提示，
    // 而人还停在登录页——提示必须等会话真的建立完再发。
    expect(success).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('does not navigate and resets the loading state when login fails', async () => {
    await setUp();
    fillValidCredentials();
    authService.login.mockReturnValue(throwError(() => new Error('bad credentials')));

    await component.onSubmit();

    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.navigateByUrl).not.toHaveBeenCalled();

    // 加载状态卡住的话，按钮会一直转，用户只能刷新页面。
    expect(component.isLoading()).toBe(false);
  });

  // 凭据被拒：服务端给出的原因显示在"登录"按钮上方，不弹 toast；改动任一输入即消失
  it('shows a rejected sign-in above the button and clears it when an input changes', async () => {
    await setUp();
    fillValidCredentials();
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    authService.login.mockReturnValue(
      throwError(() =>
        ApplicationHttpError.from(
          new HttpErrorResponse({
            status: 401,
            error: { code: 'Auth:InvalidCredentials', detail: 'Incorrect username or password.' },
          }),
        ),
      ),
    );

    await component.onSubmit();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const alert = host.querySelector<HTMLElement>('[data-testid="login-error"]');
    expect(alert?.textContent?.trim()).toBe('Incorrect username or password.');
    expect(alert?.getAttribute('role')).toBe('alert');
    const submit = host.querySelector('button[type="submit"]')!;
    expect(alert!.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(error).not.toHaveBeenCalled();

    const password = host.querySelector<HTMLInputElement>('#password')!;
    password.value = 'Admin@1234567';
    password.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="login-error"]')).toBeNull();
  });

  // 不是 Problem Details 的 4xx（网关页、限流页）说不出填写哪里有问题：与故障一样用 toast，不当作凭据被拒
  it('keeps a 4xx without problem details in a toast', async () => {
    await setUp();
    fillValidCredentials();
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    authService.login.mockReturnValue(
      throwError(() =>
        ApplicationHttpError.from(
          new HttpErrorResponse({ status: 429, error: '<html>Too Many Requests</html>' }),
          { method: 'POST' },
        ),
      ),
    );

    await component.onSubmit();
    fixture.detectChanges();

    expect(error).toHaveBeenCalledOnce();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[data-testid="login-error"]'),
    ).toBeNull();
  });

  // 连不上服务器这类全局问题仍用 toast，不占表单里的位置
  it('keeps network failures in a toast', async () => {
    await setUp();
    fillValidCredentials();
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    authService.login.mockReturnValue(
      throwError(() => ApplicationHttpError.from(new HttpErrorResponse({ status: 0 }))),
    );

    await component.onSubmit();
    fixture.detectChanges();

    expect(error).toHaveBeenCalledOnce();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[data-testid="login-error"]'),
    ).toBeNull();
  });

  it('loads permissions before navigating when logging in to a protected returnUrl', async () => {
    queryParams = { returnUrl: '/protected' };
    await setUp();
    fillValidCredentials();

    // 用真实 Router 与 permissionGuard 跑完整条路：会话上下文须在跳转前建立，
    // 否则 guard 在空权限下把深链登录踢到 403。
    vi.mocked(router.navigateByUrl).mockRestore();
    (TestBed.inject(SessionContextService).establish as Mock).mockImplementation(async () => {
      authorization.setPermissions({
        permissions: [PERMISSIONS.users.default],
        isSuperAdmin: false,
        versionToken: 'r1',
      });
    });

    router.resetConfig([
      {
        path: 'protected',
        canActivate: [permissionGuard],
        data: { permission: PERMISSIONS.users.default },
        children: [],
      },
      { path: 'forbidden', children: [] },
    ]);

    await component.onSubmit();

    expect(router.url).toBe('/protected');
  });

  it('chooses the landing page by permissions rather than by role name or super-admin flag', async () => {
    await setUp();
    fillValidCredentials();

    // 用真实的 setPermissions 造状态而不打桩 canAccessPlatform，才能验证判据是权限而非角色；
    // 权限在 establish 时加载（凭据通过后旧主体先被清空）。
    const establish = TestBed.inject(SessionContextService).establish as Mock;
    establish.mockImplementation(async () => {
      authorization.setPermissions({ permissions: [], isSuperAdmin: true, versionToken: 'r1' });
    });

    await component.onSubmit();
    expect(router.navigate).toHaveBeenCalledWith(['/workspace']);

    (router.navigate as Mock).mockClear();
    establish.mockImplementation(async () => {
      authorization.setPermissions({
        permissions: [PERMISSIONS.users.default],
        isSuperAdmin: false,
        versionToken: 'r2',
      });
    });

    await component.onSubmit();
    expect(router.navigate).toHaveBeenCalledWith(['/platform']);
  });

  // 入口按部署实际登记的提供商渲染：固定两个按钮会让未配置的那个点进 503。
  describe('external login entries', () => {
    function entries(): string[] {
      return [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
          '[data-testid^="external-login-"]',
        ),
      ].map((element) => element.dataset['testid']!);
    }

    it('shows no entry while the provider list is still loading', async () => {
      externalProviders = new Observable<ExternalLoginProvidersOutputDto>(() => undefined);
      await setUp();

      expect(entries()).toEqual([]);
    });

    it.each([
      [[], []],
      // 页面只内置两种入口；派生项目登记的其他提供商要自行补入口，此时不留空分隔区。
      [['custom'], []],
      [['github'], ['external-login-github']],
      [['google'], ['external-login-google']],
      [
        ['github', 'google'],
        ['external-login-github', 'external-login-google'],
      ],
    ])('renders exactly the configured providers %j', async (providers, expected) => {
      externalProviders = of({ providers });
      await setUp();

      expect(entries()).toEqual(expected);
    });

    it('keeps the divider out when no built-in entry can be rendered', async () => {
      externalProviders = of({ providers: ['custom'] });
      await setUp();

      expect(
        (fixture.nativeElement as HTMLElement).querySelector('[data-testid="external-divider"]'),
      ).toBeNull();
    });

    it('shows the normalized failure with its trace ID and clears it on retry', async () => {
      externalProviders = throwError(() =>
        ApplicationHttpError.from(
          new HttpErrorResponse({
            status: 503,
            error: { status: 503, title: 'Service Unavailable', traceId: '00-trace-01' },
          }),
        ),
      );
      await setUp();

      const trace = () =>
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="external-login-failure-detail"]',
        );
      expect(trace()?.textContent?.trim()).toBe(
        'An unexpected error occurred. Please refresh the page and try again. (Trace ID: 00-trace-01)',
      );

      externalProviders = of({ providers: ['google'] });
      (fixture.nativeElement as HTMLElement)
        .querySelector<HTMLButtonElement>('[data-testid="external-login-retry"]')!
        .click();
      fixture.detectChanges();

      expect(trace()).toBeNull();
      expect(entries()).toEqual(['external-login-google']);
    });

    it('reports a failed provider list instead of treating it as unconfigured, and retries', async () => {
      externalProviders = throwError(() => new Error('unavailable'));
      await setUp();

      expect(entries()).toEqual(['external-login-retry']);

      externalProviders = of({ providers: ['github'] });
      (fixture.nativeElement as HTMLElement)
        .querySelector<HTMLButtonElement>('[data-testid="external-login-retry"]')!
        .click();
      fixture.detectChanges();

      expect(entries()).toEqual(['external-login-github']);
    });
  });

  describe('passkey sign-in', () => {
    let beginPasskeySignIn: Mock;
    let completePasskeySignIn: Mock;

    async function setUpPasskeys(
      config: { passkeysAvailable: boolean; allowKeepSignedIn?: boolean } = {
        passkeysAvailable: true,
      },
    ): Promise<void> {
      await setUp();
      beginPasskeySignIn = vi
        .spyOn(TestBed.inject(AccountService), 'beginPasskeySignIn')
        .mockReturnValue(of({ options: REQUEST_OPTIONS, ceremony: 'ceremony-1' })) as Mock;
      completePasskeySignIn = vi
        .spyOn(TestBed.inject(AccountService), 'completePasskeySignIn')
        .mockReturnValue(of(undefined)) as Mock;
      TestBed.inject(HttpTestingController)
        .match('/api/v1/auth/security-config')
        .forEach((request) => request.flush({ registrationEnabled: true, ...config }));
      await fixture.whenStable();
      fixture.detectChanges();
    }

    function passkeyButton(): HTMLButtonElement | null {
      return (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
        '[data-testid="passkey-sign-in"]',
      );
    }

    async function clickPasskey(): Promise<void> {
      passkeyButton()!.click();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    beforeEach(() => {
      // 条件式界面默认不可用：按钮用例只看到按钮发起的那一次请求
      vi.spyOn(PublicKeyCredential, 'isConditionalMediationAvailable').mockResolvedValue(false);
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    /** 取回注册摘要之前，通行密钥入口的占位。 */
    function passkeyPlaceholder(): HTMLElement | null {
      return (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
        '[data-testid="passkey-sign-in-placeholder"]',
      );
    }

    // 摘要回来之前先占住通行密钥入口的位置：回来后换成按钮，下方的外部登录与注册入口不跳动
    it('reserves the passkey entry until the summary arrives, then swaps in the button', async () => {
      await setUp();
      const form = (fixture.nativeElement as HTMLElement).querySelector('form')!;

      expect(passkeyPlaceholder()).not.toBeNull();
      expect(passkeyButton()).toBeNull();
      const reserved = form.getBoundingClientRect().height;

      TestBed.inject(HttpTestingController)
        .match('/api/v1/auth/security-config')
        .forEach((request) =>
          request.flush({ registrationEnabled: true, passkeysAvailable: true }),
        );
      fixture.detectChanges();

      expect(passkeyPlaceholder()).toBeNull();
      expect(passkeyButton()).not.toBeNull();
      expect(form.getBoundingClientRect().height).toBe(reserved);
    });

    for (const [outcome, respond] of [
      ['the deployment has no passkeys', { passkeysAvailable: false }],
      ['the summary cannot be read', null],
    ] as const) {
      it(`leaves no placeholder behind when ${outcome}`, async () => {
        await setUp();

        TestBed.inject(HttpTestingController)
          .match('/api/v1/auth/security-config')
          .forEach((request) =>
            respond
              ? request.flush({ registrationEnabled: true, ...respond })
              : request.flush(null, { status: 503, statusText: 'Unavailable' }),
          );
        fixture.detectChanges();

        expect(passkeyPlaceholder()).toBeNull();
        expect(passkeyButton()).toBeNull();
      });
    }

    // 浏览器本就用不了通行密钥：入口不会出现，也就不占位
    it('reserves nothing when the browser cannot use passkeys', async () => {
      vi.stubGlobal('PublicKeyCredential', undefined);
      await setUp();

      expect(passkeyPlaceholder()).toBeNull();
      expect(passkeyButton()).toBeNull();
    });

    // 通行密钥登录回到授权端点：按钮转到页面离开为止，不在离开前复位
    it('keeps the passkey button busy until it leaves for an authorization request', async () => {
      queryParams = { returnUrl: AUTHORIZE };
      vi.spyOn(navigator.credentials, 'get').mockResolvedValue(fakeAssertion());
      await setUpPasskeys();
      const leave = vi
        .spyOn(TestBed.inject(FullPageNavigationService), 'replace')
        .mockImplementation(() => undefined);

      await clickPasskey();

      expect(leave).toHaveBeenCalledExactlyOnceWith(AUTHORIZE);
      expect(authService.loadUser).not.toHaveBeenCalled();
      expect(busy(passkeyButton())).toBe(true);
    });

    it('keeps the form busy after an autofilled passkey leaves for an authorization request', async () => {
      queryParams = { returnUrl: AUTHORIZE };
      vi.mocked(PublicKeyCredential.isConditionalMediationAvailable).mockResolvedValue(true);
      let pick!: (credential: PublicKeyCredential) => void;
      vi.spyOn(navigator.credentials, 'get').mockImplementation(
        () => new Promise((resolve) => (pick = resolve)),
      );
      await setUpPasskeys();
      const leave = vi
        .spyOn(TestBed.inject(FullPageNavigationService), 'replace')
        .mockImplementation(() => undefined);
      await fixture.whenStable();

      pick(fakeAssertion('cred-auto'));
      await settle();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(leave).toHaveBeenCalledExactlyOnceWith(AUTHORIZE);
      expect(busy(passkeyButton())).toBe(true);
    });

    it('offers the passkey button only when the deployment has passkeys', async () => {
      await setUpPasskeys({ passkeysAvailable: false });
      expect(passkeyButton()).toBeNull();

      fixture.destroy();
      TestBed.resetTestingModule();
      await setUpPasskeys();
      expect(passkeyButton()).not.toBeNull();
    });

    it('signs in with the selected passkey and finishes like any other sign-in', async () => {
      const get = vi.spyOn(navigator.credentials, 'get').mockResolvedValue(fakeAssertion('cred-1'));
      await setUpPasskeys();

      await clickPasskey();

      expect(beginPasskeySignIn).toHaveBeenCalledTimes(1);
      expect(get.mock.calls[0]![0]!.mediation).toBeUndefined();
      expect(completePasskeySignIn).toHaveBeenCalledExactlyOnceWith({
        ceremony: 'ceremony-1',
        credential: expect.objectContaining({ id: 'cred-1' }),
      });
      expect(authService.loadUser).toHaveBeenCalled();
      expect(router.navigate).toHaveBeenCalledWith(['/workspace']);
    });

    it('shows a neutral note when the user cancels and keeps the form usable', async () => {
      vi.spyOn(navigator.credentials, 'get').mockRejectedValue(webAuthnError('NotAllowedError'));
      await setUpPasskeys();

      await clickPasskey();

      const host = fixture.nativeElement as HTMLElement;
      expect(host.querySelector('[data-testid="passkey-sign-in-cancelled"]')).not.toBeNull();
      expect(host.textContent).not.toContain('browser text');
      expect(completePasskeySignIn).not.toHaveBeenCalled();
      expect(passkeyButton()!.disabled).toBe(false);
    });

    it('shows a rejected passkey in place, like rejected credentials', async () => {
      vi.spyOn(navigator.credentials, 'get').mockResolvedValue(fakeAssertion());
      await setUpPasskeys();
      completePasskeySignIn.mockReturnValue(
        throwError(() =>
          ApplicationHttpError.from(
            new HttpErrorResponse({
              status: 400,
              error: {
                status: 400,
                code: 'Auth:PasskeyVerificationFailed',
                detail: "The passkey couldn't be verified.",
              },
            }),
            { method: 'POST' },
          ),
        ),
      );

      await clickPasskey();

      expect(
        (fixture.nativeElement as HTMLElement).querySelector('[data-testid="login-error"]')!
          .textContent,
      ).toContain("The passkey couldn't be verified.");
      expect(authService.loadUser).not.toHaveBeenCalled();
    });

    it('withdraws the entry when the server reports passkeys unavailable', async () => {
      await setUpPasskeys();
      beginPasskeySignIn.mockReturnValue(
        throwError(() =>
          ApplicationHttpError.from(
            new HttpErrorResponse({
              status: 400,
              error: { status: 400, code: 'Auth:PasskeyUnavailable', detail: 'Unavailable.' },
            }),
            { method: 'POST' },
          ),
        ),
      );

      await clickPasskey();

      expect(passkeyButton()).toBeNull();
    });

    it('finishes sign-in with a credential picked from autofill', async () => {
      vi.mocked(PublicKeyCredential.isConditionalMediationAvailable).mockResolvedValue(true);
      let signal: AbortSignal | undefined;
      let pick!: (credential: PublicKeyCredential) => void;
      vi.spyOn(navigator.credentials, 'get').mockImplementation((request) => {
        signal = request?.signal ?? undefined;
        return new Promise((resolve) => (pick = resolve));
      });
      await setUpPasskeys({ passkeysAvailable: true, allowKeepSignedIn: true });
      await fixture.whenStable();

      expect(navigator.credentials.get).toHaveBeenCalledWith(
        expect.objectContaining({ mediation: 'conditional' }),
      );
      expect(signal?.aborted).toBe(false);

      (fixture.nativeElement as HTMLElement)
        .querySelector<HTMLElement>('button#login-keep-signed-in')!
        .click();
      fixture.detectChanges();
      pick(fakeAssertion('cred-auto'));
      // 选中之后的提交是一串微任务（转换断言、提交、收尾），等它们落定
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();

      expect(completePasskeySignIn).toHaveBeenCalledExactlyOnceWith({
        ceremony: 'ceremony-1',
        keepSignedIn: true,
        credential: expect.objectContaining({ id: 'cred-auto' }),
      });

      // This request has completed; pending-request teardown is covered by the renewal case below.
      fixture.destroy();
    });

    it('renews autofill before the server ceremony expires and stops renewing on leaving', async () => {
      vi.mocked(PublicKeyCredential.isConditionalMediationAvailable).mockResolvedValue(true);
      const signals: AbortSignal[] = [];
      vi.spyOn(navigator.credentials, 'get').mockImplementation((request) => {
        signals.push(request!.signal!);
        return new Promise(() => undefined);
      });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await setUpPasskeys();
      await fixture.whenStable();

      await vi.advanceTimersByTimeAsync(270_000);

      expect(signals[0].aborted).toBe(true);
      expect(beginPasskeySignIn).toHaveBeenCalledTimes(2);
      expect(signals[1].aborted).toBe(false);
      expect(completePasskeySignIn).not.toHaveBeenCalled();
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(270_000);
      expect(signals[1].aborted).toBe(true);
      expect(beginPasskeySignIn).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });

    it('aborts the autofill request before the button starts its own', async () => {
      vi.mocked(PublicKeyCredential.isConditionalMediationAvailable).mockResolvedValue(true);
      const signals: (AbortSignal | undefined)[] = [];
      vi.spyOn(navigator.credentials, 'get').mockImplementation((request) => {
        signals.push(request?.signal ?? undefined);
        return request?.mediation === 'conditional'
          ? new Promise(() => undefined)
          : Promise.resolve(fakeAssertion());
      });
      await setUpPasskeys();
      await fixture.whenStable();

      await clickPasskey();

      expect(signals[0]?.aborted).toBe(true);
      expect(completePasskeySignIn).toHaveBeenCalledTimes(1);
    });
  });

  it('review R1 focuses invalid login fields and trims only the identifier', async () => {
    await setUp();
    await renderSubmission(fixture, () => component.onSubmit());
    const root = fixture.nativeElement as HTMLElement;
    expect(document.activeElement).toBe(root.querySelector('form input'));
    component.loginForm.usernameOrEmail().value.set('  alice  ');
    component.loginForm.password().value.set(' Password with spaces ');
    authService.login.mockReturnValue(throwError(() => new Error('Sign-in rejected')));
    await renderSubmission(fixture, () => component.onSubmit());
    expect(authService.login).toHaveBeenCalledWith({
      usernameOrEmail: 'alice',
      password: ' Password with spaces ',
    });
  });
});
