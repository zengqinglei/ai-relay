import { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';

import { resolveTranslationScopes } from '../../core/i18n/translation-scopes';
import { unsavedChangesGuard } from '../../core/routing/unsaved-changes-service';
import {
  WORKSPACE_API,
  SubscriptionService,
  UsageRecordService,
} from '../../core/services/relay-service';
const workspaceApi = { provide: WORKSPACE_API, useValue: '/api/v1/workspace' };
export const WORKSPACE_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    redirectTo: 'dashboard',
  },
  {
    path: 'dashboard',
    data: { mine: true },
    providers: [provideTranslocoScope('platform'), workspaceApi],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () =>
      import('../platform/components/relay-dashboard/relay-dashboard').then(
        (m) => m.RelayDashboard,
      ),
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
    data: { mine: true },
    providers: [provideTranslocoScope('chat'), workspaceApi],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () => import('./components/chat/chat').then((m) => m.Chat),
  },
  {
    path: 'subscriptions',
    data: { mine: true },
    providers: [provideTranslocoScope('subscriptions'), workspaceApi, SubscriptionService],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () =>
      import('../platform/components/subscriptions/subscriptions').then((m) => m.Subscriptions),
  },
  {
    path: 'usage',
    data: { mine: true },
    providers: [provideTranslocoScope('usage'), workspaceApi, UsageRecordService],
    resolve: { translations: resolveTranslationScopes },
    loadComponent: () => import('../platform/components/usage/usage').then((m) => m.UsageRecords),
  },
];
