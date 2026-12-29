import { HttpErrorResponse } from '@angular/common/http';
import { ErrorHandler, inject, Injectable, Injector } from '@angular/core';
import { TranslationLoadError, TranslocoService } from '@jsverse/transloco';
import { toast } from '@spartan-ng/brain/sonner';

import { ApplicationHttpError } from '../errors/application-http-error';
import { FullPageNavigationService } from '../routing/full-page-navigation-service';
import { isChunkLoadError } from '../routing/navigation-error-service';

/**
 * 全局错误处理器：兜底未处理的非 HTTP 错误。已归一化的 `ApplicationHttpError` 静默忽略（反馈由
 * feature 负责）；未归一化的 `HttpErrorResponse` 说明请求绕过了拦截器链，只记录配置问题。
 * 代码分块加载失败给出刷新入口：路由懒加载由 `NavigationErrorService` 处理，表格由 `@defer` 的 `@error` 处理，这里兜其余来源。
 */
@Injectable()
export class GlobalErrorHandler implements ErrorHandler {
  private readonly injector = inject(Injector);
  private readonly transloco = inject(TranslocoService);

  handleError(error: unknown): void {
    if (error instanceof ApplicationHttpError) {
      return;
    }

    console.error('Global error caught:', error);

    if (error instanceof HttpErrorResponse) {
      console.warn(
        'An HTTP error bypassed the application interceptor chain. Check how the request was sent.',
      );
      return;
    }

    if (isChunkLoadError(error)) {
      const fullPage = this.injector.get(FullPageNavigationService);
      toast.error(this.transloco.translate('common.contentUnavailable'), {
        description: this.transloco.translate('common.contentOutdated'),
        action: {
          label: this.transloco.translate('common.refreshPage'),
          onClick: () => fullPage.reload(),
        },
      });
      return;
    }

    // 异常消息是给开发者看的英文，只进控制台
    if (error instanceof TranslationLoadError && !navigator.onLine) {
      toast.error(this.transloco.translate('common.networkError'));
      return;
    }
    toast.error(this.transloco.translate('common.appError'), {
      description: this.transloco.translate('common.unexpectedError'),
    });
  }
}
