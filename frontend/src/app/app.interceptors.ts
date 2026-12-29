import { HttpInterceptorFn } from '@angular/common/http';

import { mockInterceptors } from '../../_mock/core/providers';
import { environment } from '../environments/environment';
import { acceptLanguageInterceptor } from './core/interceptors/accept-language-interceptor';
import { httpErrorInterceptor } from './core/interceptors/http-error-interceptor';
import { urlFormatInterceptor } from './core/interceptors/url-format-interceptor';

/** 应用的 HTTP 拦截器链，按顺序执行；单独导出供启动用例走同一条链。 */
export const appInterceptors: HttpInterceptorFn[] = [
  // 请求语言须在 URL 改写前确定。
  acceptLanguageInterceptor,
  urlFormatInterceptor,
  httpErrorInterceptor,
  ...mockInterceptors(environment.useMock),
];
