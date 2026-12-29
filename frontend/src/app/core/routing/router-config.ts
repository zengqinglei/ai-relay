import { provideRouter, RouterFeatures, Routes, withRouterConfig } from '@angular/router';

/** 生产与路由测试共用取消和错误处理策略，拒绝后退或前进时回到原历史位置。 */
export function provideAppRouter(routes: Routes, ...features: RouterFeatures[]) {
  return provideRouter(
    routes,
    withRouterConfig({
      canceledNavigationResolution: 'computed',
      resolveNavigationPromiseOnError: true,
    }),
    ...features,
  );
}
