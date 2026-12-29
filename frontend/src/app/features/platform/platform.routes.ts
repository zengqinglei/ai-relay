import { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';

import { permissionGuard } from '../../core/guards/permission-guard';
import { resolveTranslationScopes } from '../../core/i18n/translation-scopes';
import { guardUnsavedDialogs } from '../../core/routing/unsaved-changes-service';
import { PERMISSIONS } from '../../shared/constants/permission.constants';

/** 平台管理模块路由，作为 Default Layout 的子路由。 */
export const PLATFORM_ROUTES: Routes = [
  {
    path: '',
    providers: [provideTranslocoScope('platform')],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () =>
      import('./components/relay-dashboard/relay-dashboard').then((m) => m.RelayDashboard),
  },
  {
    path: 'accounts',
    providers: [provideTranslocoScope('accounts')],
    resolve: { translations: resolveTranslationScopes },
    canActivate: [permissionGuard],
    data: { permission: PERMISSIONS.accounts.default },
    ...guardUnsavedDialogs,
    loadComponent: () => import('./components/accounts/accounts').then((m) => m.Accounts),
  },
  {
    path: 'groups',
    providers: [provideTranslocoScope('groups')],
    resolve: { translations: resolveTranslationScopes },
    canActivate: [permissionGuard],
    data: { permission: PERMISSIONS.groups.default },
    ...guardUnsavedDialogs,
    loadComponent: () => import('./components/groups/groups').then((m) => m.Groups),
  },
  {
    path: 'subscriptions',
    providers: [provideTranslocoScope('subscriptions')],
    resolve: { translations: resolveTranslationScopes },
    canActivate: [permissionGuard],
    data: { permission: PERMISSIONS.subscriptions.default },
    ...guardUnsavedDialogs,
    loadComponent: () =>
      import('./components/subscriptions/subscriptions').then((m) => m.Subscriptions),
  },
  {
    path: 'usage',
    providers: [provideTranslocoScope('usage')],
    resolve: { translations: resolveTranslationScopes },
    canActivate: [permissionGuard],
    data: { permission: PERMISSIONS.usage.default },
    ...guardUnsavedDialogs,
    loadComponent: () => import('./components/usage/usage').then((m) => m.UsageRecords),
  },
  {
    path: 'sign-ins',
    // 裁剪后只剩一项时 prettier 会要求折成一行；固定书写形态
    // prettier-ignore
    providers: [
      // 最近操作的句子与记录详情的词条在 operationRecords scope
      provideTranslocoScope('platform', 'operationRecords'),
    ],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () => import('./components/dashboard/dashboard').then((m) => m.Dashboard),
  },
  {
    path: 'users',
    providers: [provideTranslocoScope('users')],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () => import('./components/users/users').then((m) => m.Users),
    canActivate: [permissionGuard],
    data: { permission: PERMISSIONS.users.default },
    ...guardUnsavedDialogs,
  },
  {
    path: 'roles',
    providers: [provideTranslocoScope('roles', 'permissions')],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () => import('./components/roles/roles').then((m) => m.Roles),
    canActivate: [permissionGuard],
    data: { permission: PERMISSIONS.roles.default },
    ...guardUnsavedDialogs,
  },
  {
    // 系统设置：一个后端设置分组就是一个面板（:group 是分组标识的短横线写法），空路径由外壳导向第一个面板。
    path: 'settings',
    providers: [provideTranslocoScope('settings')],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () =>
      import('../settings/components/system-settings/system-settings').then(
        (m) => m.SystemSettings,
      ),
    canActivate: [permissionGuard],
    data: { permission: PERMISSIONS.settings.default },
    children: [
      { path: '', children: [] },
      {
        path: ':group',
        loadComponent: () =>
          import('../settings/components/setting-section/setting-section').then(
            (m) => m.SettingSection,
          ),
        data: { scope: 'system' },
      },
    ],
  },
  {
    // 审计：谁在什么时候做了什么。只读，无写端点。
    path: 'operation-records',
    providers: [provideTranslocoScope('operationRecords')],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () =>
      import('./components/operation-records/operation-records').then((m) => m.OperationRecords),
    canActivate: [permissionGuard],
    data: { permission: PERMISSIONS.operationRecords.default },
  },
  {
    path: 'open-applications',
    providers: [provideTranslocoScope('openApp')],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () =>
      import('./components/open-applications/open-applications').then((m) => m.OpenApplications),
    canActivate: [permissionGuard],
    data: { permission: PERMISSIONS.openApplications.default },
    ...guardUnsavedDialogs,
  },
];
