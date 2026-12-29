import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Observable, of } from 'rxjs';
import { switchMap } from 'rxjs/operators';

import { ReturnUrlService } from '../routing/return-url-service';
import { AuthService } from '../services/auth-service';
import { StartupService } from '../services/startup-service';

/** 要求已认证；启动失败时先由 {@link StartupService.settled} 拦下，不当作未登录。 */
export const authGuard: CanActivateFn = (_route, state) => {
  const authService = inject(AuthService);
  const router = inject(Router);
  const returnUrls = inject(ReturnUrlService);

  return inject(StartupService)
    .settled(state.url)
    .pipe(
      switchMap((started): Observable<boolean | UrlTree> => {
        if (!started) {
          return of(false);
        }

        if (authService.isAuthenticated()) {
          // 受限会话（组织要求两步验证而本人尚未启用）只能去设置页，完成后回到这次要去的地方；
          // 服务端同样只放行设置所需的接口
          if (authService.currentUser()?.twoFactorSetupRequired) {
            return of(returnUrls.twoFactorSetup(state.url));
          }
          return of(true);
        }

        return of(
          router.createUrlTree(['/auth/login'], {
            queryParams: { returnUrl: state.url },
          }),
        );
      }),
    );
};
