/**
 * 功能权限名常量。
 *
 * 必须与后端 `PermissionConstant` 逐字一致：路由 Guard、菜单、按钮裁剪和后端
 * `[Authorize(Policy = ...)]` 使用同一组值，任何一处漂移都会造成"能看见但调不通"。
 *
 * 前端裁剪只影响体验，不构成安全边界——服务端对每个请求仍会独立校验。
 */
export const PERMISSIONS = {
  /**
   * 平台仪表盘的统计数据；没有时仪表盘只显示问候与快捷入口。它只给已能进入平台的岗位附加统计，
   * 不是平台入口权限：单独持有它进来只能看到一个空的工作组。
   */
  dashboard: {
    default: 'App.Dashboard',
  },
  accounts: {
    default: 'App.AccountTokens',
    create: 'App.AccountTokens.Create',
    update: 'App.AccountTokens.Update',
    delete: 'App.AccountTokens.Delete',
    test: 'App.AccountTokens.Test',
  },
  groups: {
    default: 'App.ProviderGroups',
    create: 'App.ProviderGroups.Create',
    update: 'App.ProviderGroups.Update',
    delete: 'App.ProviderGroups.Delete',
  },
  subscriptions: {
    default: 'App.ApiKeys',
    create: 'App.ApiKeys.Create',
    update: 'App.ApiKeys.Update',
    delete: 'App.ApiKeys.Delete',
  },
  usage: { default: 'App.UsageRecords' },
  users: {
    default: 'App.Users',
    create: 'App.Users.Create',
    update: 'App.Users.Update',
    delete: 'App.Users.Delete',
    manageRoles: 'App.Users.ManageRoles',
  },
  roles: {
    default: 'App.Roles',
    create: 'App.Roles.Create',
    update: 'App.Roles.Update',
    delete: 'App.Roles.Delete',
    managePermissions: 'App.Roles.ManagePermissions',
  },
  openApplications: {
    default: 'App.OpenApplications',
    create: 'App.OpenApplications.Create',
    update: 'App.OpenApplications.Update',
    delete: 'App.OpenApplications.Delete',
    resetSecret: 'App.OpenApplications.ResetSecret',
    /** 机器客户端与服务 API 两个页签的读写。 */
    serviceAccess: 'App.OpenApplications.ServiceAccess',
  },
  // 父权限是系统设置页的入口；每个系统设置分组一条子权限，与后端 SettingGroupPermissions 一一对应
  settings: {
    default: 'App.Settings',
    display: 'App.Settings.Display',
    registration: 'App.Settings.Registration',
    security: 'App.Settings.Security',
    externalLogin: 'App.Settings.ExternalLogin',
    email: 'App.Settings.Email',
    operations: 'App.Settings.Operations',
    retention: 'App.Settings.Retention',
  },
  operationRecords: {
    default: 'App.OperationRecords',
    export: 'App.OperationRecords.Export',
  },
} as const;

/**
 * 进入 `/platform` 所需的权限集，任一命中即放行。`/platform` 父路由的 `data.permissions` 与
 * `AuthorizationService.canAccessPlatform` 都引用这里，不得各自硬编码；新增平台模块时只改这里
 * （`authorization-service.spec.ts` 与后端契约测试核对同源与覆盖）。
 */
export const PLATFORM_ENTRY_PERMISSIONS = [
  // 只持有仪表盘权限也能进平台看统计：仪表盘本身就是平台首页
  PERMISSIONS.dashboard.default,
  PERMISSIONS.accounts.default,
  PERMISSIONS.groups.default,
  PERMISSIONS.subscriptions.default,
  PERMISSIONS.usage.default,
  PERMISSIONS.users.default,
  PERMISSIONS.roles.default,
  PERMISSIONS.openApplications.default,
  // 只持有审计查看权限的岗位（安全、合规）也要进得来：漏了这一项，
  // 那个角色的账号菜单里看不到入口、登录后还会被重定向走。
  PERMISSIONS.operationRecords.default,
  PERMISSIONS.settings.default,
] as const;
