import {
  APP_BASE_HREF,
  HashLocationStrategy,
  Location,
  LocationStrategy,
  PathLocationStrategy,
  PlatformLocation,
} from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { MOCK_PLATFORM_LOCATION_CONFIG, MockPlatformLocation } from '@angular/common/testing';
import { Component, ErrorHandler, inject, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, withNavigationErrorHandler } from '@angular/router';
import { toast } from '@spartan-ng/brain/sonner';

import { ApplicationHttpError } from '../errors/application-http-error';
import { provideTranslocoTesting } from '../i18n/transloco.testing';
import { FirstNavigationRecovery } from './first-navigation-recovery';
import { FullPageNavigationService } from './full-page-navigation-service';
import { isChunkLoadError, NavigationErrorService } from './navigation-error-service';
import { provideAppRouter } from './router-config';

@Component({ template: '' })
class Blank {}

const CHUNK_RELOAD_KEY = 'navigation.chunkReload';

/**
 * 导航错误处理按应用的真实接法装配（错误钩子 + 失败解析为 false），用替身平台地址观察地址栏，
 * 整页重载经 FullPageNavigationService 拦下。
 */
describe('NavigationErrorService', () => {
  let failure: Error;
  let reload: ReturnType<typeof vi.fn>;
  let handleError: ReturnType<typeof vi.fn>;

  /** Path 形态带部署基路径（APP_BASE_HREF）；Hash 形态同应用一样不提供，基路径留在地址的路径部分。 */
  function setup(strategy: Type<LocationStrategy>): {
    router: Router;
    platform: MockPlatformLocation;
  } {
    reload = vi.fn();
    handleError = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideAppRouter(
          [
            { path: '', component: Blank },
            { path: 'users', loadComponent: () => Promise.reject(failure) },
          ],
          withNavigationErrorHandler((event) => inject(NavigationErrorService).handle(event)),
        ),
        ...(strategy === PathLocationStrategy
          ? [{ provide: APP_BASE_HREF, useValue: '/app/' }]
          : []),
        {
          provide: MOCK_PLATFORM_LOCATION_CONFIG,
          useValue: { appBaseHref: '/app/', startUrl: 'http://localhost/app/' },
        },
        { provide: PlatformLocation, useClass: MockPlatformLocation },
        { provide: LocationStrategy, useClass: strategy },
        { provide: FullPageNavigationService, useValue: { reload } },
        { provide: ErrorHandler, useValue: { handleError } },
        ...provideTranslocoTesting(['en']),
      ],
    });
    TestBed.inject(NavigationErrorService);
    return {
      router: TestBed.inject(Router),
      platform: TestBed.inject(PlatformLocation) as MockPlatformLocation,
    };
  }

  /** 处理器在 Router 回滚之后的下一轮才写地址并重载。 */
  async function navigate(router: Router, url: string): Promise<boolean> {
    const result = await router.navigateByUrl(url);
    await new Promise((resolve) => setTimeout(resolve));
    return result;
  }

  beforeEach(() => {
    // 首次导航失败交给失败卡片时会记录原始错误
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    sessionStorage.removeItem(CHUNK_RELOAD_KEY);
    failure = new TypeError(
      'Failed to fetch dynamically imported module: http://localhost/app/chunk-OLD.js',
    );
  });

  afterEach(() => sessionStorage.removeItem(CHUNK_RELOAD_KEY));

  it('reloads once at the full target address with the path strategy', async () => {
    const { router, platform } = setup(PathLocationStrategy);

    expect(await navigate(router, '/users?page=2&sort=name')).toBe(false);

    expect(platform.pathname).toBe('/app/users');
    expect(platform.search).toBe('?page=2&sort=name');
    expect(reload).toHaveBeenCalledOnce();
    expect(handleError).not.toHaveBeenCalled();
  });

  it('reloads once at the full target address with the hash strategy', async () => {
    const { router, platform } = setup(HashLocationStrategy);

    expect(await navigate(router, '/users?page=2')).toBe(false);

    expect(platform.hash).toBe('#/users?page=2');
    expect(reload).toHaveBeenCalledOnce();
  });

  // 重载后的新文档首次导航仍失败（服务器真的缺了这个分块）：不再重载；没有原页面可留，
  // 由根组件失败卡片保留完整目标与重试入口
  it('keeps the target for the failure card when a fresh document fails again', async () => {
    sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
    const { router } = setup(PathLocationStrategy);

    expect(await navigate(router, '/users?page=2')).toBe(false);

    expect(reload).not.toHaveBeenCalled();
    expect(handleError).not.toHaveBeenCalled();
    expect(TestBed.inject(FirstNavigationRecovery).failedUrl()).toBe('/users?page=2');
    expect(TestBed.inject(Location).path()).toBe('/users?page=2');
  });

  // 浏览器在同一文档里缓存失败的动态导入：卡片上的重试只能整页重载，原地重新导航永远失败
  it('retries a chunk failure on the card with a full reload', async () => {
    sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
    const { router } = setup(PathLocationStrategy);
    await navigate(router, '/users?page=2');

    await TestBed.inject(FirstNavigationRecovery).retry();

    expect(reload).toHaveBeenCalledOnce();
  });

  // 已有页面时再失败：不再重载，交给统一的错误提示
  it('does not reload again on a shown page while the marker is set', async () => {
    const { router } = setup(PathLocationStrategy);
    await navigate(router, '/');
    sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');

    await navigate(router, '/users');

    expect(reload).not.toHaveBeenCalled();
    expect(handleError).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it('stays on the shown page without reloading when the browser is offline', async () => {
    const { router, platform } = setup(PathLocationStrategy);
    await navigate(router, '/');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const errorToast = vi.spyOn(toast, 'error').mockImplementation(() => '');

    expect(await navigate(router, '/users')).toBe(false);

    expect(platform.pathname).toBe('/app/');
    expect(errorToast).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    // 标记没被用掉：恢复网络后再点仍会重载一次，加载新分块
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await navigate(router, '/users');
    expect(reload).toHaveBeenCalledOnce();
    expect(platform.pathname).toBe('/app/users');
  });

  it('shows the failure card when the first navigation happens offline', async () => {
    const { router } = setup(PathLocationStrategy);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    await navigate(router, '/users');

    expect(TestBed.inject(FirstNavigationRecovery).failedUrl()).toBe('/users');
    expect(reload).not.toHaveBeenCalled();
  });

  it('clears the marker after a successful navigation', async () => {
    const { router } = setup(PathLocationStrategy);
    await navigate(router, '/users');
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).not.toBeNull();

    await navigate(router, '/');
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull();

    reload.mockClear();
    await navigate(router, '/users');
    expect(reload).toHaveBeenCalledOnce();
  });

  // 普通导航失败只经 ErrorHandler 提示一次，Promise 解析为 false 而不再拒绝
  it('reports other navigation errors once without reloading', async () => {
    failure = new Error('resolver failed');
    const { router } = setup(PathLocationStrategy);
    await navigate(router, '/');

    expect(await navigate(router, '/users')).toBe(false);

    expect(reload).not.toHaveBeenCalled();
    expect(handleError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull();
  });

  // 守卫或解析器里逃逸出来的请求失败：全局处理器对它静默，这里按请求失败提示
  it('shows the request error for an http failure escaping into navigation', async () => {
    failure = ApplicationHttpError.from(
      new HttpErrorResponse({ status: 503, url: '/api/v1/workspaces' }),
    );
    const errorToast = vi.spyOn(toast, 'error').mockImplementation(() => '');
    onTestFinished(() => errorToast.mockRestore());
    const { router } = setup(PathLocationStrategy);
    await navigate(router, '/');

    await navigate(router, '/users');

    expect(errorToast).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      description: expect.stringContaining(failure.message),
    });
    expect(handleError).not.toHaveBeenCalled();
  });

  it('hands any failed first navigation to the failure card instead of a toast', async () => {
    failure = new Error('resolver failed');
    const { router } = setup(PathLocationStrategy);

    await navigate(router, '/users?tab=roles');

    expect(handleError).not.toHaveBeenCalled();
    expect(TestBed.inject(FirstNavigationRecovery).failedUrl()).toBe('/users?tab=roles');
  });

  it('recognizes chunk load failures across browsers', () => {
    const chunkError = new Error('Loading chunk 12 failed.');
    chunkError.name = 'ChunkLoadError';

    expect(isChunkLoadError(chunkError)).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: x'))).toBe(
      true,
    );
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(
      isChunkLoadError(new TypeError("'text/html' is not a valid JavaScript MIME type.")),
    ).toBe(true);
    expect(isChunkLoadError(new Error('boom'))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
  });
});
