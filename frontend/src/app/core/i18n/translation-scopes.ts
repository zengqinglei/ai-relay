import { inject } from '@angular/core';
import { ResolveFn } from '@angular/router';
import { TRANSLOCO_SCOPE } from '@jsverse/transloco';
import { EMPTY, from, mergeMap, of } from 'rxjs';

import { FirstNavigationRecovery } from '../routing/first-navigation-recovery';
import { LanguageService } from '../services/language-service';

/** 使用路由登记的完整官方 scope；已有页面时失败取消导航，首次失败由根组件提供恢复入口。 */
export const resolveTranslationScopes: ResolveFn<boolean> = (_, state) => {
  const provided = inject(TRANSLOCO_SCOPE);
  const scopes = (Array.isArray(provided) ? provided : [provided]).filter(
    (scope) => scope !== undefined,
  );
  const recovery = inject(FirstNavigationRecovery);
  return from(inject(LanguageService).loadScopes(scopes)).pipe(
    mergeMap((loaded) => {
      if (loaded) {
        return of(true);
      }
      recovery.fail(state.url);
      return EMPTY;
    }),
  );
};
