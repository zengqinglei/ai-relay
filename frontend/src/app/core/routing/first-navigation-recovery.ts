import { Location } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationCancel, NavigationEnd, NavigationError, Router } from '@angular/router';

import { FullPageNavigationService } from './full-page-navigation-service';

/**
 * 首次导航失败的恢复入口：没有原页面可保留，根组件复用启动失败卡片；重试保留完整目标 URL。
 * 词条 scope 加载失败与懒加载分块重载后仍失败都经这里。
 * 分块失败的重试整页重载：浏览器在同一文档里缓存失败的动态导入，原地重新导航永远拿不到新分块。
 */
@Injectable({ providedIn: 'root' })
export class FirstNavigationRecovery {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly fullPage = inject(FullPageNavigationService);
  private reloadOnRetry = false;
  private readonly failedUrlState = signal<string | null>(null);
  readonly failedUrl = this.failedUrlState.asReadonly();

  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.failedUrlState.set(null);
      } else if (
        (event instanceof NavigationCancel || event instanceof NavigationError) &&
        this.failedUrl()
      ) {
        // Router 取消或回滚首次导航时会还原到 /，地址栏仍保留用户打开的深链。
        this.location.replaceState(this.failedUrl()!);
      }
    });
  }

  /**
   * 首次导航失败时记下目标并返回 true；已有成功导航（原页面还在）时不接管，返回 false。
   * @param reloadOnRetry 失败原因是分块加载失败：重试时整页重载（地址栏已是目标地址）。
   */
  fail(url: string, reloadOnRetry = false): boolean {
    if (this.router.lastSuccessfulNavigation()) {
      return false;
    }
    this.reloadOnRetry = reloadOnRetry;
    this.failedUrlState.set(url);
    return true;
  }

  async retry(): Promise<void> {
    const url = this.failedUrl();
    if (!url) {
      return;
    }
    if (this.reloadOnRetry) {
      this.fullPage.reload();
      return;
    }
    await this.router.navigateByUrl(url, { onSameUrlNavigation: 'reload' });
  }
}
