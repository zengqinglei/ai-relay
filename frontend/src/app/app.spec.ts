import { Location } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { MOCK_PLATFORM_LOCATION_CONFIG } from '@angular/common/testing';
// prettier-ignore
import {
  ApplicationInitStatus,
  ApplicationRef,
  Component,
  ErrorHandler,
  inject,
  provideAppInitializer,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { NavigationCancel, NavigationCancellationCode, Router } from '@angular/router';
import {
  provideTranslocoScope,
  Translation,
  TranslocoDirective,
  TranslocoLoader,
  TranslocoService,
} from '@jsverse/transloco';
import { toast } from '@spartan-ng/brain/sonner';
// prettier-ignore
import {
  defer,
  of,
  Subject,
  throwError,
} from 'rxjs';
import { page } from 'vitest/browser';

import { App } from './app';
import { ApplicationHttpError } from './core/errors/application-http-error';
import { authGuard } from './core/guards/auth-guard';
import { permissionGuard } from './core/guards/permission-guard';
import { resolveTranslationScopes } from './core/i18n/translation-scopes';
import { provideTranslocoTesting } from './core/i18n/transloco.testing';
import { FirstNavigationRecovery } from './core/routing/first-navigation-recovery';
import { provideAppRouter } from './core/routing/router-config';
import { AuthService } from './core/services/auth-service';
import { AuthorizationService } from './core/services/authorization-service';
import { LanguageService } from './core/services/language-service';
import { LayoutService } from './core/services/layout-service';
import { SessionContextService } from './core/services/session-context-service';
import { StartupService } from './core/services/startup-service';
import { ThemeService } from './core/services/theme-service';
import { PERMISSIONS } from './shared/constants/permission.constants';
import { User } from './shared/models/user.model';

/** 启动失败页必须显示得出来，包括词条没取到的时候：根组件不在结构指令里。 */
describe('App startup failure page', () => {
  async function render(loader: TranslocoLoader): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideAppRouter([]),
        {
          provide: StartupService,
          useValue: {
            status: signal('failed'),
            error: signal(new Error('boom')),
            retry: () => Promise.resolve(),
          },
        },
        // 主题与本页无关，真实实例会连带拉起媒体查询与本地存储
        { provide: ThemeService, useValue: {} },
        ...provideTranslocoTesting(['en'], loader),
      ],
    });
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  function page(host: HTMLElement) {
    return {
      header: host.querySelector('h1')!.textContent!.trim(),
      message: host.querySelector('p')!.textContent!.trim(),
      retry: host.querySelector('button')!.textContent!.trim(),
    };
  }

  it('shows the failure in English when translations are unavailable', async () => {
    // Transloco 在开发模式下会自己打加载失败日志
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // 主语言与回落语言都取不到
    const host = await render({ getTranslation: () => throwError(() => new Error('offline')) });

    expect(page(host)).toEqual({
      header: 'Application failed to load',
      message: 'An unknown error occurred: boom',
      retry: 'Retry',
    });
  });

  it('shows the failure in the active language, filling in the error details', async () => {
    const host = await render({
      getTranslation: () =>
        of({
          app: { startup: { failed: '应用加载失败', unknownErrorDetail: '未知错误：{{message}}' } },
          common: { retry: '重试' },
        }),
    });

    expect(page(host)).toEqual({
      header: '应用加载失败',
      message: '未知错误：boom',
      retry: '重试',
    });
  });
});

/**
 * 浏览器标签页标题只由根组件设置：页面标题取自布局标题，后面跟应用名；
 * 没有页面标题的页（认证页、落地页）只显示应用名。
 */
describe('App document title', () => {
  function setUp(): { layout: LayoutService; title: Title } {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideAppRouter([]),
        {
          provide: StartupService,
          useValue: {
            status: signal('loading'),
            error: signal(null),
            retry: () => Promise.resolve(),
          },
        },
        { provide: ThemeService, useValue: {} },
        ...provideTranslocoTesting(['en', 'zh-CN']),
      ],
    });
    TestBed.createComponent(App);
    return { layout: TestBed.inject(LayoutService), title: TestBed.inject(Title) };
  }

  it('follows the page title and the active language', async () => {
    const { layout, title } = setUp();
    const transloco = TestBed.inject(TranslocoService);
    transloco.setTranslation({ app: { name: 'Acme Portal' } }, 'en');
    transloco.setTranslation({ app: { name: '示例门户' } }, 'zh-CN');
    await TestBed.inject(ApplicationRef).whenStable();

    expect(title.getTitle()).toBe('Acme Portal');

    layout.title.set('Users');
    await TestBed.inject(ApplicationRef).whenStable();
    expect(title.getTitle()).toBe('Users · Acme Portal');

    // 页面标题由各页随语言重新设置，应用名由这里随语言更新
    transloco.setActiveLang('zh-CN');
    layout.title.set('用户管理');
    await TestBed.inject(ApplicationRef).whenStable();
    expect(title.getTitle()).toBe('用户管理 · 示例门户');

    layout.title.set('');
    await TestBed.inject(ApplicationRef).whenStable();
    expect(title.getTitle()).toBe('示例门户');
  });

  it('falls back to the English app name when the entry is missing', async () => {
    const { layout, title } = setUp();
    layout.title.set('Users');
    await TestBed.inject(ApplicationRef).whenStable();

    expect(title.getTitle()).toBe('Users · Template Project');
  });
});

@Component({
  selector: 'app-protected-test-page',
  template: `protected page`,
})
class ProtectedPage {}

/**
 * 深链首次加载时启动失败（会话探测 403/5xx/网络故障，或认证成功后权限、设置加载失败）：守卫拦下导航，
 * 不跳登录、不跳 403，根组件显示启动失败卡片；重试成功后回到原深链（含查询与锚点）。
 * Router、Location、守卫与启动流都是真实的，只桩掉会话探测与会话上下文。
 */
describe('App startup failure routing', () => {
  const target = '/platform/users?offset=20#list';
  const currentUser = signal<User | null>(null);
  const initializeAuth = vi.fn<() => Promise<void>>();
  const establish = vi.fn<() => Promise<void>>();
  const startLogin = vi.fn();

  function httpError(status: number): ApplicationHttpError {
    return ApplicationHttpError.from(
      new HttpErrorResponse({ status, statusText: `HTTP ${status}` }),
    );
  }

  /** 会话探测成功：主体与权限就位。 */
  function probeSucceeds(): void {
    initializeAuth.mockImplementation(async () => {
      currentUser.set(new User({ id: 'u1', username: 'alice', roles: [] }));
    });
    establish.mockImplementation(async () => {
      TestBed.inject(AuthorizationService).setPermissions({
        permissions: [PERMISSIONS.users.default],
        isSuperAdmin: false,
        versionToken: 'r1',
      });
    });
  }

  /** 从深链冷启动：应用初始化器跑完启动流后发起初始导航，返回被取消的导航。 */
  async function openDeepLink() {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: MOCK_PLATFORM_LOCATION_CONFIG,
          useValue: { startUrl: `http://localhost${target}` },
        },
        provideAppRouter([
          {
            path: 'platform',
            canActivate: [authGuard, permissionGuard],
            data: { permissions: [PERMISSIONS.users.default] },
            children: [{ path: 'users', component: ProtectedPage }],
          },
          { path: 'auth/login', children: [] },
          { path: 'forbidden', children: [] },
        ]),
        {
          provide: AuthService,
          useValue: {
            isAuthenticated: () => currentUser() !== null,
            currentUser,
            initializeAuth,
            startLogin,
          },
        },
        { provide: SessionContextService, useValue: { establish, clear: vi.fn() } },
        { provide: ThemeService, useValue: {} },
        ...provideTranslocoTesting(['en']),
        provideAppInitializer(() => inject(StartupService).load()),
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    const cancels: NavigationCancel[] = [];
    router.events.subscribe((event) => event instanceof NavigationCancel && cancels.push(event));
    router.initialNavigation();
    await vi.waitFor(() => expect(cancels).toHaveLength(1));
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    return { fixture, host, router, cancel: cancels[0] };
  }

  beforeEach(() => {
    currentUser.set(null);
    startLogin.mockReset();
    initializeAuth.mockReset();
    establish.mockReset().mockResolvedValue();
  });

  for (const status of [403, 503, 0]) {
    it(`shows the failure card instead of a login redirect when the session probe fails with ${status}`, async () => {
      initializeAuth.mockRejectedValue(httpError(status));

      const { host, router, cancel } = await openDeepLink();

      expect(TestBed.inject(StartupService).status()).toBe('failed');
      expect(cancel.url).toBe(target);
      expect(cancel.code).toBe(NavigationCancellationCode.GuardRejected);
      expect(startLogin).not.toHaveBeenCalled();
      expect(router.url).toBe('/');
      expect(host.querySelector('h1')!.textContent).toBe('Application failed to load');
      // 地址栏仍是用户打开的深链，手动刷新同样回到这里
      expect(TestBed.inject(Location).path(true)).toBe(target);
    });
  }

  // 认证成功、权限或设置加载失败时主体已在：也不能放行，更不能按空权限跳 403
  it('shows the failure card when loading permissions or settings fails after authentication', async () => {
    probeSucceeds();
    establish.mockRejectedValue(httpError(500));

    const { host, router, cancel } = await openDeepLink();

    expect(currentUser()).not.toBeNull();
    expect(cancel.code).toBe(NavigationCancellationCode.GuardRejected);
    expect(router.url).toBe('/');
    expect(host.querySelector('h1')!.textContent).toBe('Application failed to load');
  });

  it('lands on the original deep link with its query and fragment after a successful retry', async () => {
    initializeAuth.mockRejectedValue(httpError(503));
    const { fixture, host, router } = await openDeepLink();
    // 不依赖地址栏：Router 取消导航时可能已把它还原
    TestBed.inject(Location).replaceState('/');

    probeSucceeds();
    host.querySelector('button')!.click();
    await vi.waitFor(() => expect(router.url).toBe(target));
    await fixture.whenStable();

    expect(TestBed.inject(Location).path(true)).toBe(target);
    expect(host.querySelector('h1')).toBeNull();
    expect(host.textContent).toContain('protected page');
    expect(startLogin).not.toHaveBeenCalled();
  });
});

@Component({
  selector: 'app-scope-test-page',
  imports: [TranslocoDirective],
  template: `<ng-container *transloco="let t; prefix: 'users'">{{ t('title') }}</ng-container>`,
})
class ScopedPage {}

/** 作用域词条要等用例显式放行（或判为失败）才到达的加载器；根词条立即返回。 */
class DelayedScopeLoader implements TranslocoLoader {
  readonly requests: string[] = [];
  readonly gates = new Map<string, Subject<Translation>>();
  private readonly unavailable = new Set<string>();

  getTranslation(path: string) {
    return defer(() => {
      this.requests.push(path);
      if (!path.includes('/')) {
        return of({ common: { save: path === 'en' ? 'Save' : '保存' } });
      }
      if (this.unavailable.has(path)) {
        return throwError(() => new Error('scope unavailable'));
      }
      const gate = new Subject<Translation>();
      this.gates.set(path, gate);
      return gate;
    });
  }

  fail(path: string): void {
    this.unavailable.add(path);
    this.gates.get(path)!.error(new Error('scope unavailable'));
  }

  restore(path: string): void {
    this.unavailable.delete(path);
  }

  resolve(path: string): void {
    const english = path.endsWith('/en');
    const gate = this.gates.get(path)!;
    gate.next({
      title: english ? 'Users' : '用户管理',
      choices: { active: english ? 'Active' : '启用' },
    });
    gate.complete();
  }
}

/**
 * 首次进入功能区时作用域词条取不到：根组件显示既有的启动失败卡片，重试回到原深链，
 * 不重跑启动流程。路由解析器的其余行为见 translation-scopes.spec.ts。
 */
describe('App translation scope recovery', () => {
  afterEach(() => localStorage.removeItem(LanguageService.STORAGE_KEY));

  it('shows the existing failure card on first scope failure and retries the original deep link', async () => {
    localStorage.setItem(LanguageService.STORAGE_KEY, 'en');
    const loader = new DelayedScopeLoader();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      providers: [
        ...provideTranslocoTesting(['en', 'zh-CN'], loader),
        { provide: ErrorHandler, useValue: { handleError: vi.fn() } },
        { provide: ThemeService, useValue: {} },
        {
          provide: StartupService,
          useValue: { status: signal('success'), error: signal(null), retry: vi.fn() },
        },
        provideAppRouter([
          {
            path: 'users',
            component: ScopedPage,
            providers: [provideTranslocoScope('users')],
            resolve: { translations: resolveTranslationScopes },
          },
        ]),
      ],
    });
    await TestBed.inject(LanguageService).initialized;
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const router = TestBed.inject(Router);
    const url = '/users?sort=name#list';
    const entered = router.navigateByUrl(url);
    await vi.waitFor(() => expect(loader.requests).toContain('users/en'));
    loader.fail('users/en');
    expect(await entered).toBe(false);
    fixture.detectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('h1')!.textContent).toBe('Application failed to load');
    expect(host.querySelector('p')!.textContent).toBe(
      'An unknown error occurred. Please try again later.',
    );
    expect(host.querySelector('button')!.textContent!.trim()).toBe('Retry');
    expect(TestBed.inject(FirstNavigationRecovery).failedUrl()).toBe(url);
    expect(TestBed.inject(Location).path(true)).toBe(url);
    loader.restore('users/en');
    host.querySelector('button')!.click();
    await vi.waitFor(() => expect(loader.gates.get('users/en')!.isStopped).toBe(false));
    loader.resolve('users/en');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url).toBe(url);
    expect(TestBed.inject(FirstNavigationRecovery).failedUrl()).toBeNull();
    expect(host.querySelector('h1')).toBeNull();
    expect(host.textContent).toContain('Users');
    expect(TestBed.inject(StartupService).retry).not.toHaveBeenCalled();
  });

  it('retries a failed first navigation to the root until the scope recovers', async () => {
    localStorage.setItem(LanguageService.STORAGE_KEY, 'en');
    const loader = new DelayedScopeLoader();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      providers: [
        ...provideTranslocoTesting(['en', 'zh-CN'], loader),
        { provide: ErrorHandler, useValue: { handleError: vi.fn() } },
        { provide: ThemeService, useValue: {} },
        {
          provide: StartupService,
          useValue: { status: signal('success'), error: signal(null), retry: vi.fn() },
        },
        provideAppRouter([
          {
            path: '',
            component: ScopedPage,
            providers: [provideTranslocoScope('users')],
            resolve: { translations: resolveTranslationScopes },
          },
        ]),
      ],
    });
    await TestBed.inject(LanguageService).initialized;
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const router = TestBed.inject(Router);
    const entered = router.navigateByUrl('/');
    await vi.waitFor(() => expect(loader.requests).toContain('users/en'));
    loader.fail('users/en');
    expect(await entered).toBe(false);
    fixture.detectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const recovery = TestBed.inject(FirstNavigationRecovery);
    expect(router.url).toBe('/');
    expect(recovery.failedUrl()).toBe('/');
    expect(host.querySelector('h1')!.textContent).toBe('Application failed to load');
    expect(host.querySelector('app-scope-test-page')).toBeNull();
    const attempts = loader.requests.filter((path) => path === 'users/en').length;
    host.querySelector('button')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(loader.requests.filter((path) => path === 'users/en').length).toBeGreaterThan(attempts);
    expect(recovery.failedUrl()).toBe('/');
    expect(host.querySelector('h1')!.textContent).toBe('Application failed to load');
    loader.restore('users/en');
    host.querySelector('button')!.click();
    await vi.waitFor(() => expect(loader.gates.get('users/en')!.isStopped).toBe(false));
    loader.resolve('users/en');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url).toBe('/');
    expect(recovery.failedUrl()).toBeNull();
    expect(host.querySelector('h1')).toBeNull();
    expect(host.textContent).toContain('Users');
    expect(TestBed.inject(StartupService).retry).not.toHaveBeenCalled();
  });
});

/** 根宿主不随布局替换：导航等待时旧布局仍在，切换结束也不重建进度服务。 */
describe('App navigation progress', () => {
  it('keeps the global host during a pending cross-layout navigation', async () => {
    const gate = new Subject<boolean>();
    let resolved!: () => void;
    const enteredResolver = new Promise<void>((resolve) => {
      resolved = resolve;
    });
    @Component({ selector: 'app-progress-first-layout', template: 'First layout' })
    class FirstLayout {}
    @Component({ selector: 'app-progress-second-layout', template: 'Second layout' })
    class SecondLayout {}
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        provideAppRouter([
          { path: 'first-layout', component: FirstLayout },
          { path: 'second-layout', component: SecondLayout, resolve: { ready: () => { resolved(); return gate; } } },
        ]),
        { provide: StartupService, useValue: { status: signal('success'), error: signal(null) } },
        { provide: ThemeService, useValue: {} },
        ...provideTranslocoTesting(),
      ],
    });
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/first-layout');
    fixture.detectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const progressHost = host.querySelector('app-navigation-progress');
    expect(progressHost).not.toBeNull();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const navigated = router.navigateByUrl('/second-layout');
      // 先让导航进入 resolver，再推进服务延迟；不把异步导航自身的调度当作 300ms 的一部分。
      await enteredResolver;
      vi.advanceTimersByTime(300);
      vi.useRealTimers();
      fixture.detectChanges();
      expect(host.querySelector('app-navigation-progress')).toBe(progressHost);
      expect(progressHost!.querySelector('[role="progressbar"]')).not.toBeNull();
      expect(host.querySelector('app-progress-first-layout')).not.toBeNull();
      gate.next(true);
      gate.complete();
      expect(await navigated).toBe(true);
      fixture.detectChanges();
      expect(host.querySelector('app-navigation-progress')).toBe(progressHost);
      expect(host.querySelector('app-progress-second-layout')).not.toBeNull();
      expect(progressHost!.querySelector('[role="progressbar"]')).toBeNull();
    } finally {
      gate.complete();
      vi.useRealTimers();
    }
  });
});

/** toast 固定在顶部居中：右下角是抽屉与弹窗的操作按钮。窄屏的组件样式另有写死的 top，两种宽度都要量。 */
describe('App toaster placement', () => {
  afterEach(async () => {
    toast.dismiss();
    await page.viewport(1280, 800);
  });

  it.each([1280, 390])('keeps toasts centered below the header at %ipx wide', async (width) => {
    await page.viewport(width, 800);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideAppRouter([]),
        { provide: StartupService, useValue: { status: signal('success'), error: signal(null) } },
        { provide: ThemeService, useValue: {} },
        ...provideTranslocoTesting(),
      ],
    });
    const fixture = TestBed.createComponent(App);
    toast.success('Saved');
    fixture.detectChanges();
    await fixture.whenStable();

    const item = (fixture.nativeElement as HTMLElement).querySelector('[data-sonner-toast]')!;
    const list = item.closest('[data-sonner-toaster]')!.getBoundingClientRect();
    const { left, right } = item.getBoundingClientRect();
    expect(list.top).toBe(96);
    expect((left + right) / 2).toBeCloseTo(width / 2, 0);
  });
});
