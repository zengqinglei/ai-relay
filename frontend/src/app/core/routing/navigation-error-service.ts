import { Location } from '@angular/common';
import { ErrorHandler, Injectable, Injector, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationError, Router } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { toast } from '@spartan-ng/brain/sonner';
import { filter } from 'rxjs';

import { ApplicationHttpError, applicationErrorMessage } from '../errors/application-http-error';
import { FirstNavigationRecovery } from './first-navigation-recovery';
import { FullPageNavigationService } from './full-page-navigation-service';

/** 分块加载失败后已整页重载过一次的标记：重载后仍失败就不再重载，避免循环。成功导航后清除。 */
const CHUNK_RELOAD_KEY = 'navigation.chunkReload';

/**
 * 懒加载分块失败的特征：webpack 系的 `ChunkLoadError`，以及各浏览器动态导入失败的消息
 * （Chromium、Firefox、Safari 依次）。发版后旧分块被替换是最常见的来源。
 */
const CHUNK_LOAD_MESSAGE =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|is not a valid JavaScript MIME type/i;

export function isChunkLoadError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'ChunkLoadError' || CHUNK_LOAD_MESSAGE.test(error.message))
  );
}

/**
 * 导航错误的唯一入口，经 `withNavigationErrorHandler` 接入；配合 `resolveNavigationPromiseOnError`，
 * 导航失败不再以拒绝的 Promise 交给全局错误处理器，提示只在这里出一次。
 *
 * 分块加载失败时整页重载一次到完整目标地址，加载新版本。其余错误（以及重载后仍失败）：首次导航没有原页面，
 * 交给根组件的失败卡片保留目标与重试；已有页面时，逃逸到导航的请求错误用请求失败提示，其余交给
 * `ErrorHandler`。构造时开始监听成功导航以清除标记，须在启动时实例化。
 */
@Injectable({ providedIn: 'root' })
export class NavigationErrorService {
  private readonly location = inject(Location);
  private readonly fullPage = inject(FullPageNavigationService);
  private readonly recovery = inject(FirstNavigationRecovery);
  // 按需取：ErrorHandler 与词条服务构造期注入会把它们提前拉进启动链
  private readonly injector = inject(Injector);

  constructor() {
    inject(Router)
      .events.pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => clearChunkReloadMarker());
  }

  handle(event: NavigationError): void {
    if (isChunkLoadError(event.error) && !navigator.onLine) {
      // 断网时重载只会换来浏览器的离线页：留在原页，恢复网络后再点会重新加载
      if (!this.recovery.fail(event.url, true)) this.notifyOffline();
      return;
    }
    if (isChunkLoadError(event.error) && setChunkReloadMarker()) {
      // Router 在本回调返回后才回滚地址；之后经当前路由策略与基路径写入完整目标，再整页重载
      setTimeout(() => {
        this.location.replaceState(event.url);
        this.fullPage.reload();
      });
      return;
    }
    if (this.recovery.fail(event.url, isChunkLoadError(event.error))) {
      console.error('First navigation failed:', event.error);
      return;
    }
    if (event.error instanceof ApplicationHttpError) {
      // 守卫、解析器里的请求失败：业务页没有机会处理，按请求失败提示（全局处理器对它静默）
      const description = applicationErrorMessage(event.error);
      const transloco = this.injector.get(TranslocoService);
      toast.error(transloco.translate('common.requestError'), { description });
      return;
    }
    this.injector.get(ErrorHandler).handleError(event.error);
  }

  private notifyOffline(): void {
    toast.error(this.injector.get(TranslocoService).translate('common.networkError'));
  }
}

/** 首次写入标记时返回 true；已有标记或存储不可用都返回 false，宁可不重载也不冒循环的风险。 */
function setChunkReloadMarker(): boolean {
  try {
    if (sessionStorage.getItem(CHUNK_RELOAD_KEY) !== null) {
      return false;
    }
    sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

function clearChunkReloadMarker(): void {
  try {
    sessionStorage.removeItem(CHUNK_RELOAD_KEY);
  } catch {
    // 存储不可用时本来就写不进标记
  }
}
