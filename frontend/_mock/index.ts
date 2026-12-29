// 刻意不 Mock 的端点：浏览器整页跳转或经 <img> 加载、不走 HttpClient 的入口。每项写成 `方法 路径`：
// - `GET /api/v1/users/{id}/avatar`：头像图片经 <img> 加载。
// - `GET /api/v1/auth/external/{provider}/challenge`、`GET /api/v1/auth/external/{provider}/link/challenge`：外部登录与绑定的整页跳转。
export * from './api/system';
export * from './api/auth';
export * from './api/account-preferences';
export * from './api/user';
export * from './api/authorization';
export * from './api/setting';
export * from './api/platform-statistics';
export * from './api/operation-record';
export * from './api/open-application';
// 确保本文件在任意条件下都是一个有效模块（无认证模块时无 mock API 导出）。
export * from './api/relay-metrics';
export { ACCOUNT_API } from './api/account-token';
export { RELAY_API, WORKSPACE_ROUTES } from './api/relay';
export { CHAT_API } from './api/chat';
