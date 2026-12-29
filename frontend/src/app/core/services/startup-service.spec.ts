import { Location } from '@angular/common';
import { HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
// prettier-ignore
import {
  inject,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
// prettier-ignore
import {
  NavigationEnd,
  Router,
} from '@angular/router';
// prettier-ignore
import {
  firstValueFrom,
} from 'rxjs';

import { ApplicationHttpError } from '../errors/application-http-error';
import { provideTranslocoTesting } from '../i18n/transloco.testing';
import { httpErrorInterceptor } from '../interceptors/http-error-interceptor';
import { EntryRouteService } from '../routing/entry-route-service';
import { provideAppRouter } from '../routing/router-config';
import { AuthService } from './auth-service';
import { SessionContextService } from './session-context-service';
import { StartupService } from './startup-service';

import type { MockedObject } from 'vitest';

describe('StartupService', () => {
  let authService: Pick<MockedObject<AuthService>, 'initializeAuth'>;
  // 会话上下文整个桩掉（它有独立单测），本组只关心状态机分支；用真实实现要连带打桩其依赖，
  // 漏掉的真实请求还会被降级逻辑吞掉而照样变绿。
  let sessionContext: Pick<MockedObject<SessionContextService>, 'establish' | 'clear'>;
  let service: StartupService;

  beforeEach(() => {
    // 认证数据的清理由会话上下文统一负责（它有独立单测），这里只需要认证探测本身。
    authService = {
      initializeAuth: vi.fn().mockName('AuthService.initializeAuth'),
    };
    sessionContext = {
      establish: vi.fn().mockName('SessionContextService.establish'),
      clear: vi.fn().mockName('SessionContextService.clear'),
    };
    sessionContext.establish.mockResolvedValue();
    TestBed.configureTestingModule({
      providers: [
        StartupService,
        provideAppRouter([
          { path: 'platform/users', children: [] },
          {
            path: 'platform/retry',
            children: [],
            runGuardsAndResolvers: 'always',
            canActivate: [(_, state) => inject(StartupService).settled(state.url)],
          },
        ]),
        { provide: AuthService, useValue: authService },
        { provide: SessionContextService, useValue: sessionContext },
      ],
    });
    service = TestBed.inject(StartupService);
    openAt('/platform/users');
  });

  /** 设定地址栏但不导航：启动流跑在初始导航之前，读到的只能是地址栏。 */
  function openAt(url: string): void {
    TestBed.inject(Location).replaceState(url);
  }

  function httpError(status: number): ApplicationHttpError {
    return ApplicationHttpError.from(
      new HttpErrorResponse({ status, statusText: `HTTP ${status}` }),
    );
  }

  it('treats 401 as signed-out and still reaches success', async () => {
    authService.initializeAuth.mockRejectedValue(httpError(401));

    await service.load();

    // 401 视为未登录：认证数据、权限、设置由统一清理入口一起清掉，
    // 否则上一位用户的裁剪结论和偏好会留给下一个人（SessionContextService 有独立单测覆盖三样）。
    expect(sessionContext.clear).toHaveBeenCalled();
    expect(service.status()).toBe('success');
  });

  it('marks startup as failed when the auth service is unavailable (503)', async () => {
    const error = httpError(503);
    authService.initializeAuth.mockRejectedValue(error);

    await service.load();

    expect(service.status()).toBe('failed');
    expect(service.error()).toBe(error);
    // 非 401 故障不是「未登录」：不能清会话，否则一次接口抖动就把用户踢下线。
    expect(sessionContext.clear).not.toHaveBeenCalled();
  });

  it('marks startup as failed on network errors (status 0)', async () => {
    authService.initializeAuth.mockRejectedValue(httpError(0));

    await service.load();

    expect(service.status()).toBe('failed');
  });

  it('reaches success when the session probe resolves', async () => {
    authService.initializeAuth.mockResolvedValue();

    await service.load();

    // 权限与当前用户在同一次启动中就位，Guard 与菜单才不会闪现受保护入口。
    expect(sessionContext.establish).toHaveBeenCalled();
    expect(service.status()).toBe('success');
    expect(service.error()).toBeNull();
  });

  /** 守卫的共同前置：启动失败既不是未登录也不是无权限，导航被扣下，等重试。 */
  describe('settled', () => {
    it('waits while loading and lets the guard decide after success', async () => {
      authService.initializeAuth.mockReturnValue(new Promise(() => undefined));
      void service.load();

      let decided: boolean | undefined;
      const subscription = service.settled('/platform/users').subscribe((v) => (decided = v));
      await Promise.resolve();
      TestBed.tick();
      expect(decided).toBeUndefined();
      subscription.unsubscribe();

      authService.initializeAuth.mockResolvedValue();
      await service.load();

      await expect(firstValueFrom(service.settled('/platform/users'))).resolves.toBe(true);
      expect(TestBed.inject(EntryRouteService).takeHeld()).toBeNull();
    });

    it('holds the target url and rejects the navigation when startup failed', async () => {
      authService.initializeAuth.mockRejectedValue(httpError(403));
      await service.load();

      await expect(firstValueFrom(service.settled('/platform/users?offset=20#list'))).resolves.toBe(
        false,
      );
      expect(TestBed.inject(EntryRouteService).url()).toBe('/platform/users?offset=20#list');
    });
  });

  describe('retry', () => {
    it('lands on the held target once startup succeeds, without reading the address bar', async () => {
      openAt('/platform/users?offset=20');
      authService.initializeAuth.mockRejectedValue(httpError(503));
      await service.load();
      await firstValueFrom(service.settled('/platform/users?offset=20#list'));
      // 模拟地址栏已变化，重试仍须使用扣下的目标
      openAt('/');

      authService.initializeAuth.mockResolvedValue();
      await service.retry();

      // 入口按扣下的目标判定，仍是受保护路由：探测了会话，而不是按公开页直接放行
      expect(authService.initializeAuth).toHaveBeenCalledTimes(2);
      expect(service.status()).toBe('success');
      const router = TestBed.inject(Router);
      expect(router.url).toBe('/platform/users?offset=20#list');
      expect(TestBed.inject(Location).path(true)).toBe('/platform/users?offset=20#list');
      expect(TestBed.inject(EntryRouteService).takeHeld()).toBeNull();
    });

    it('completes another navigation when retrying the currently active address', async () => {
      const target = '/platform/retry?offset=20#list';
      const router = TestBed.inject(Router);
      const navigated: string[] = [];
      router.events.subscribe((event) => {
        if (event instanceof NavigationEnd) navigated.push(event.urlAfterRedirects);
      });
      authService.initializeAuth.mockResolvedValue();
      await service.load();
      expect(await router.navigateByUrl(target)).toBe(true);

      authService.initializeAuth.mockRejectedValue(httpError(503));
      await service.load();
      expect(await router.navigateByUrl(target, { onSameUrlNavigation: 'reload' })).toBe(false);
      expect(TestBed.inject(Location).path(true)).toBe(target);

      authService.initializeAuth.mockResolvedValue();
      await service.retry();

      expect(service.status()).toBe('success');
      expect(navigated).toEqual([target, target]);
    });

    it('keeps the held target while startup still fails', async () => {
      authService.initializeAuth.mockRejectedValue(httpError(503));
      await service.load();
      await firstValueFrom(service.settled('/platform/users'));

      await service.retry();

      expect(service.status()).toBe('failed');
      expect(TestBed.inject(Router).navigated).toBe(false);
      expect(TestBed.inject(EntryRouteService).url()).toBe('/platform/users');
    });
  });

  describe('entry route gate', () => {
    it('establishes the subject on a protected route', async () => {
      authService.initializeAuth.mockResolvedValue();
      openAt('/platform/users');

      await service.load();

      expect(authService.initializeAuth).toHaveBeenCalled();
      expect(sessionContext.establish).toHaveBeenCalled();
    });

    it('does not probe the session on a public route', async () => {
      authService.initializeAuth.mockResolvedValue();
      openAt('/');

      await service.load();

      expect(authService.initializeAuth).not.toHaveBeenCalled();
      expect(service.status()).toBe('success');
    });
  });

  /**
   * 外部登录回调页：提供商带着 code 跳回来，这一刻还没有会话，回调组件自己去换。
   * 启动流程若没认出它，可能会先探一次会话，
   * 把回调当普通页面处理，外部登录断在这一步且不报错。
   */
  it('lets the external sign-in callback run without probing the session', async () => {
    openAt('/auth/external-callback/github?code=abc&state=xyz');

    await service.load();

    expect(authService.initializeAuth).not.toHaveBeenCalled();
    expect(service.status()).toBe('success');
  });
});

describe('StartupService HTTP requests', () => {
  let http: HttpTestingController;
  let startup: StartupService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        // prettier-ignore
        provideAppRouter([
          { path: 'auth/login', children: [] },
        ]),
        // prettier-ignore
        provideHttpClient(
          withInterceptors([
            httpErrorInterceptor,
          ]),
        ),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(),
      ],
    });
    TestBed.inject(Location).replaceState('/platform');
    http = TestBed.inject(HttpTestingController);
    startup = TestBed.inject(StartupService);
  });

  afterEach(() => http.verify());

  async function start(tenantId: string | null = null) {
    const done = startup.load();
    http.expectOne('/api/v1/auth/me').flush({ id: 'signed-in', username: 'admin', tenantId });
    await Promise.resolve();
    return { done };
  }

  it('keeps permissions and settings in flight together and waits for settings on permission failure', async () => {
    const { done } = await start();
    const permissions = http.expectOne('/api/v1/permissions/current');
    const settings = http.expectOne('/api/v1/settings');

    permissions.flush(null, { status: 503, statusText: 'Unavailable' });
    await new Promise<void>((resolve) => setTimeout(resolve));
    expect(startup.status()).toBe('loading');
    settings.flush([]);

    await done;
    expect(startup.status()).toBe('failed');
    expect(startup.error()).toMatchObject({ status: 503 });
  });

  it('shows the permission outage when settings return 401 first without signing out', async () => {
    const { done } = await start();
    http.expectOne('/api/v1/settings').flush(null, { status: 401, statusText: 'Unauthorized' });
    http
      .expectOne('/api/v1/permissions/current')
      .flush(null, { status: 503, statusText: 'Unavailable' });

    await done;
    expect(startup.status()).toBe('failed');
    expect(startup.error()).toMatchObject({ status: 503 });
    expect(TestBed.inject(AuthService).isAuthenticated()).toBe(true);
    expect(TestBed.inject(Location).path()).toBe('/platform');
  });
});
