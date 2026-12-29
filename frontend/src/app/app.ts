import { Component, computed, effect, inject, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { RouterOutlet } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideRefreshCw } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmToaster } from '@spartan-ng/helm/sonner';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { catchError, defaultIfEmpty, map, Observable, of, switchMap } from 'rxjs';

import { NavigationProgress } from './core/components/navigation-progress/navigation-progress';
import {
  ApplicationHttpError,
  applicationErrorMessage,
} from './core/errors/application-http-error';
import { FirstNavigationRecovery } from './core/routing/first-navigation-recovery';
import { LayoutService } from './core/services/layout-service';
import { StartupService } from './core/services/startup-service';
import { ThemeService } from './core/services/theme-service';

/** 应用名的英文原文，与 `index.html` 启动前的标题一致。 */
const APP_NAME = 'Template Project';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    RouterOutlet,
    HlmToaster,
    HlmSpinner,
    HlmButton,
    NgIcon,
    ...HlmCardImports,
    NavigationProgress,
  ],
  providers: [provideIcons({ lucideRefreshCw })],
  template: `
    <app-navigation-progress />

    <!-- 全局 toast 宿主。标题与说明保留换行：多个字段的校验错误、批量操作的失败项各占一行。
         按类型只给图标上色（底色保持中性）：颜色用语义令牌，暗色自动跟随；
         不用 sonner 的 richColors——那会连底色一起换成它自带的调色板，且暗色一档只在
         data-theme="dark" 下生效，与本项目的令牌体系两张皮。
         顶部居中：底部是抽屉与弹窗的操作按钮，悬停又会暂停计时，盖住就一直点不到。
         96px 让开页头与骑在其下沿的实时连接胶囊；用类而不用 offset，后者在 ≤600px 被组件写死的 20px 盖掉。 -->
    <hlm-toaster
      position="top-center"
      class="top-24!"
      [toastOptions]="{
        classes: {
          title: 'whitespace-pre-line',
          description: 'whitespace-pre-line',
          success: '[&_[data-icon]]:text-success',
          warning: '[&_[data-icon]]:text-warning',
          error: '[&_[data-icon]]:text-destructive',
          info: '[&_[data-icon]]:text-info',
        },
      }"
    />

    @switch (status()) {
      @case ('success') {
        <router-outlet></router-outlet>
      }
      @case ('loading') {
        <div class="h-screen w-full flex items-center justify-center bg-background">
          <!-- eslint-disable-next-line local/spinner-placement -- 应用启动：整页处理，没有可预知的内容形状 -->
          <hlm-spinner class="text-4xl" [attr.aria-label]="loadingLabel()" />
        </div>
      }
      @case ('failed') {
        <div class="h-screen w-full flex items-center justify-center bg-background">
          @if (hasFailure()) {
            <section hlmCard class="w-[360px] text-center">
              <div hlmCardHeader>
                <h1 hlmCardTitle>{{ failedHeader() }}</h1>
              </div>
              <div hlmCardContent>
                <p>{{ errorMessage() }}</p>
              </div>
              <div hlmCardFooter class="justify-center">
                <button hlmBtn (click)="onRetryClick()" [disabled]="isRetrying()">
                  @if (isRetrying()) {
                    <hlm-spinner class="text-base" data-icon="inline-start" />
                  } @else {
                    <ng-icon name="lucideRefreshCw" data-icon="inline-start" />
                  }
                  {{ retryLabel() }}
                </button>
              </div>
            </section>
          }
        </div>
      }
    }
  `,
})
export class App {
  protected readonly startupService = inject(StartupService);
  // 注入即让主题在启动时生效（ThemeService 构造时注册 effect）。
  protected readonly themeService = inject(ThemeService);
  // 首次导航失败（词条 scope、懒加载分块）时复用启动失败卡片，重试回到原目标
  private readonly navigationRecovery = inject(FirstNavigationRecovery);
  private readonly transloco = inject(TranslocoService);
  // 根组件不用 *transloco 结构指令，也不用 translateSignal：前者要等词条到位才渲染内容，
  // 后者在词条加载失败时读取即抛错，而启动失败页恰恰要在词条缺失时照样显示出来。
  protected readonly loadingLabel = this.startupText({
    key: 'app.startup.loading',
    english: 'Loading...',
  });
  protected readonly failedHeader = this.startupText({
    key: 'app.startup.failed',
    english: 'Application failed to load',
  });
  protected readonly retryLabel = this.startupText({ key: 'common.retry', english: 'Retry' });
  private readonly appName = this.startupText({ key: 'app.name', english: APP_NAME });
  private readonly errorText = computed(() =>
    this.navigationRecovery.failedUrl()
      ? {
          key: 'app.startup.unknownError',
          english: 'An unknown error occurred. Please try again later.',
        }
      : startupErrorText(this.startupService.error()),
  );
  protected readonly errorMessage = toSignal(
    toObservable(this.errorText).pipe(switchMap((text) => this.selectStartupText(text))),
    { initialValue: '' },
  );

  protected readonly status = computed(() => {
    if (this.startupService.status() === 'success' && this.navigationRecovery.failedUrl()) {
      return 'failed';
    }
    return this.startupService.status();
  });
  protected readonly hasFailure = computed(
    () => !!this.navigationRecovery.failedUrl() || !!this.startupService.error(),
  );

  private _isRetrying = signal(false);
  public readonly isRetrying = this._isRetrying.asReadonly();

  constructor() {
    // 浏览器标签页标题只在这里设：页面标题取自各页已经在设的布局标题（随语言切换已是新语言），
    // 没有页面标题的页（登录、注册等认证页，落地页）只显示应用名
    const layoutService = inject(LayoutService);
    const title = inject(Title);
    effect(() => {
      const pageTitle = layoutService.title();
      title.setTitle(pageTitle ? `${pageTitle} · ${this.appName()}` : this.appName());
    });
  }

  async onRetryClick(): Promise<void> {
    this._isRetrying.set(true);
    try {
      if (this.navigationRecovery.failedUrl()) {
        await this.navigationRecovery.retry();
      } else {
        await this.startupService.retry();
      }
    } finally {
      this._isRetrying.set(false);
    }
  }

  private startupText(text: StartupText) {
    return toSignal(this.selectStartupText(text), { initialValue: text.english });
  }

  /** 随语言切换与词条到达更新；词条取不到或缺这一条时退回英文。 */
  private selectStartupText({ key, params, english }: StartupText): Observable<string> {
    return this.transloco.langChanges$.pipe(
      switchMap((lang) =>
        this.transloco.selectTranslate<string>(key, params, lang).pipe(
          map((value) => (value === key ? english : value)),
          // 加载失败时 Transloco 可能报错，也可能直接结束而不发射
          defaultIfEmpty(english),
          catchError(() => of(english)),
        ),
      ),
    );
  }
}

/** 启动页的一句文案：本地化形态按 `key` 取词条，词条缺失与不含本地化时显示 `english`。 */
interface StartupText {
  key: string;
  params?: Record<string, unknown>;
  english: string;
}

/** 启动失败的说明；拦截器已把 HTTP 错误归一化为类型化 ApplicationHttpError，这里按其契约展示。 */
function startupErrorText(error: unknown): StartupText {
  if (error instanceof ApplicationHttpError) {
    const message = applicationErrorMessage(error);
    if (error.code) {
      return {
        key: 'app.startup.requestFailed',
        params: { message, code: error.code },
        english: `Request failed: ${message} (code: ${error.code})`,
      };
    }
    return {
      key: 'app.startup.serverError',
      params: { status: error.status, statusText: message },
      english: `Unknown server error: ${error.status} - ${message}`,
    };
  }

  if (error instanceof Error) {
    return {
      key: 'app.startup.unknownErrorDetail',
      params: { message: error.message },
      english: `An unknown error occurred: ${error.message}`,
    };
  }

  return {
    key: 'app.startup.unknownError',
    english: 'An unknown error occurred. Please try again later.',
  };
}
