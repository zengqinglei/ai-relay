import { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';

import { resolveTranslationScopes } from '../../core/i18n/translation-scopes';
import { unsavedChangesGuard } from '../../core/routing/unsaved-changes-service';

export const WORKSPACE_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    redirectTo: 'dashboard',
  },
  {
    path: 'dashboard',
    providers: [provideTranslocoScope('workspace')],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () =>
      import('./components/dashboard/workspace-dashboard').then((m) => m.WorkspaceDashboard),
  },
  {
    // 个人设置挂在 workspace，只要求认证（platform 父路由要求管理类权限）；面板是子路由，面板名进 URL。
    path: 'settings',
    providers: [provideTranslocoScope('settings')],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () =>
      import('../settings/components/personal-settings/personal-settings').then(
        (m) => m.PersonalSettings,
      ),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'profile' },
      {
        path: 'profile',
        canDeactivate: [unsavedChangesGuard],
        providers: [provideTranslocoScope('account')],
        resolve: { translations: resolveTranslationScopes },
        loadComponent: () =>
          import('../account/components/profile-panel/profile-panel').then((m) => m.ProfilePanel),
      },
      {
        path: 'security',
        providers: [provideTranslocoScope('account')],
        resolve: { translations: resolveTranslationScopes },
        loadComponent: () =>
          import('../account/components/security-panel/security-panel').then(
            (m) => m.SecurityPanel,
          ),
      },
      {
        // 所有允许用户覆盖的设置分组都在这里，新增一项用户级设置会自动出现
        path: 'preferences',
        loadComponent: () =>
          import('../settings/components/setting-section/setting-section').then(
            (m) => m.SettingSection,
          ),
        data: { scope: 'account', exclude: ['Notifications'] },
      },
    ],
  },
  {
    path: 'chat',
    data: { titleKey: 'chat' },
    loadComponent: () =>
      import('../../core/components/migration-page/migration-page').then((m) => m.MigrationPage),
  },
  {
    path: 'subscriptions',
    data: { titleKey: 'myKeys' },
    loadComponent: () =>
      import('../../core/components/migration-page/migration-page').then((m) => m.MigrationPage),
  },
  {
    path: 'usage',
    data: { titleKey: 'myUsage' },
    loadComponent: () =>
      import('../../core/components/migration-page/migration-page').then((m) => m.MigrationPage),
  },
];
