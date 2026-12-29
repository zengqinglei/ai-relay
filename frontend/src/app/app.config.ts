import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  ErrorHandler,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  provideEnvironmentInitializer,
  provideZonelessChangeDetection,
} from '@angular/core';
import {
  RouterFeatures,
  withComponentInputBinding,
  withEnabledBlockingInitialNavigation,
  withHashLocation,
  withInMemoryScrolling,
  withNavigationErrorHandler,
} from '@angular/router';
import { provideTransloco } from '@jsverse/transloco';
import { provideErrorStateMatcher } from '@spartan-ng/brain/forms';
import { provideHlmDateRangePickerConfig } from '@spartan-ng/helm/date-picker';
import { provideHlmSidebarConfig } from '@spartan-ng/helm/sidebar';
import { provideSpartanHlm } from '@spartan-ng/helm/utils';

import { provideMock } from '../../_mock/core/providers';
import { environment } from '../environments/environment';
import { appInterceptors } from './app.interceptors';
import { routes } from './app.routes';
import { GlobalErrorHandler } from './core/handlers/global-error-handler';
import { provideAppA11yLabels } from './core/i18n/a11y-labels';
import { TranslocoHttpLoader } from './core/i18n/transloco-loader';
import { NavigationErrorService } from './core/routing/navigation-error-service';
import { provideAppRouter } from './core/routing/router-config';
import {
  DEFAULT_LANG,
  provideLanguageFallbackStrategy,
  provideLanguageInitializer,
  SUPPORTED_LANGS,
} from './core/services/language-service';
import { StartupService } from './core/services/startup-service';
import { provideAppCalendarLocale } from './core/settings/calendar-locale';
import { SubmitErrorStateMatcher } from './core/validation/submit-error-state-matcher';

const routerFeatures: RouterFeatures[] = [
  withComponentInputBinding(),
  withInMemoryScrolling({ anchorScrolling: 'enabled', scrollPositionRestoration: 'enabled' }),
  // 导航失败统一由 NavigationErrorService 处理（分块失败整页重载一次，其余提示一次）；
  // Promise 解析为 false，不再以拒绝交给全局错误处理器重复提示
  withNavigationErrorHandler((event) => inject(NavigationErrorService).handle(event)),
  ...(environment.useHash ? [withHashLocation()] : []),
];

export const appConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    // Spartan：Angular 21+ 需注册，确保 CDK overlay 层级正确（避免盖过固定定位的 toaster）
    provideSpartanHlm(),
    provideErrorStateMatcher(SubmitErrorStateMatcher),
    // 移动端点击侧栏菜单项（导航）后自动收起遮罩侧栏；非导航的下拉触发器单独关闭该行为。
    provideHlmSidebarConfig({ closeMobileSidebarOnMenuButtonClick: true }),
    // 时间筛选都只回看到今天：上游默认并排两个月，第二个月多为不可选的未来日期，手机上竖叠还要在弹层内滚动
    provideHlmDateRangePickerConfig({ numberOfMonths: 1 }),
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useClass: GlobalErrorHandler },
    // 首次导航（分块加载、守卫、解析器）完成前不结束启动，main.ts 撤遮罩时页面已渲染好，不露空白外壳。
    // 首次导航与初始化器并行：守卫先等启动落定（StartupService.settled），词条解析器先等语言就位。
    // 单测复用 routerFeatures，阻塞特性只登记在应用里。
    provideAppRouter(routes, ...routerFeatures, withEnabledBlockingInitialNavigation()),
    // 启动即监听成功导航，清除分块重载标记
    provideEnvironmentInitializer(() => inject(NavigationErrorService)),
    provideTransloco({
      config: {
        availableLangs: [...SUPPORTED_LANGS],
        defaultLang: DEFAULT_LANG,
        fallbackLang: DEFAULT_LANG,
        reRenderOnLangChange: true,
        scopes: { autoPrefixKeys: false },
        prodMode: environment.production,
        // 生产构建的词条已由 postbuild 的 transloco-optimize 预先展平，运行时不必再展平一遍。
        // 前提是生产构建走 npm run build（它才会触发 postbuild）；直接 ng build 出来的是未展平的原文件，词条会全部找不到
        flatten: { aot: environment.production },
      },
      loader: TranslocoHttpLoader,
    }),
    // 加载失败不让 Transloco 自行回落并激活，由 LanguageService 处理（理由见 provideLanguageFallbackStrategy）
    provideLanguageFallbackStrategy(),
    provideAppA11yLabels(),
    provideHttpClient(withInterceptors(appInterceptors)),
    // 日期选择器的星期、月份与翻月读屏名跟随界面写法（理由见 provideAppCalendarLocale）
    provideAppCalendarLocale(),
    // 首帧前加载活动语言词条，首次渲染不出裸键（理由见 provideLanguageInitializer）。
    provideLanguageInitializer(),
    provideAppInitializer(() => inject(StartupService).load()),
    ...provideMock(environment.useMock),
  ],
};
