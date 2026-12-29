import { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';

import { resolveTranslationScopes } from '../../core/i18n/translation-scopes';

/** 公共页面路由，作为 Landing Layout 的子路由。 */
export const PUBLIC_ROUTES: Routes = [
  { path: 'landing', pathMatch: 'full', redirectTo: '/' },
  {
    path: '',
    providers: [provideTranslocoScope('landing')],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () => import('./components/landing/landing').then((m) => m.Landing),
  },
];
