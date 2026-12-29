# 前端路由规范

路由守卫、跳转与地址栏的规范。错误归一化与反馈见[错误处理](./coding-frontend.md#6-错误处理)。

## 1. 路由守卫与地址栏

- 页面跳转不等业务数据：路由 `resolve` 只加载词条，业务数据进页面后读取，先显示骨架，失败在原位重试。放进解析器的请求失败会取消导航，慢请求让点击没有反应。
- 启动阶段并行读取互不依赖的数据，守卫复用会话已有的结果。范围变化时读取新范围，授权写入、设置保存和显式恢复后照常刷新。启动失败（非 401）时守卫取消导航并记下目标，重试成功后进入。
- 权限不足时，`permissionGuard` 跳到 `/forbidden?target=<被拒的目标>`，用 `browserUrl` 保留目标。刷新、前进或后退会还原 403 页。`forbiddenGuard` 转回目标重新判定并替换当前历史条目，仍无权限则回到 403 页。
- 403 内部地址携带目标以区分相邻历史条目。用 `runGuardsAndResolvers: 'paramsOrQueryParamsChange'` 让复用的 403 页重跑守卫，保持 `onSameUrlNavigation` 默认值。
- 原地显示 404 页的通配路由（模板中为根通配）不用 `browserUrl`：地址栏就是用户输入的地址，刷新时重新匹配。
- 新增带 `browserUrl` 或 `skipLocationChange` 的跳转，要写明刷新与前进/后退时的预期，并补测试。
- 整页离开（去登录、回授权端点、退出、模拟登录进出等）一律经 `frontend/src/app/core/routing/full-page-navigation-service.ts`，不直接写 `location`、不手建表单：当前页只是中转就替换历史条目，后退不回到它。离开中的页面从往返缓存（bfcache）恢复时守卫不重跑，由该服务整页重载；组件不各自监听 `pageshow`。
- `provideAppRouter` 统一用 `canceledNavigationResolution: 'computed'`，拒绝后退或前进时恢复历史位置。扣下的目标与地址相同时不重写历史。测试复用此配置，覆盖拒绝后退后再后退、刷新后首次导航被拒与重试。
- 显式保存的面板在构造时用 `UnsavedChangesService.register` 登记草稿判定，在子路由挂 `canDeactivate: [unsavedChangesGuard]`。个人资料按表单与已保存值的差异判断，保存中除外；离开该面板时确认，有草稿才监听 `beforeunload`，销毁时注销。失焦自动保存不挂守卫。
- 编辑弹窗与抽屉的草稿由 `app-dialog-close` 登记，不另写登记。所在页面路由展开 `...guardUnsavedDialogs`：筛选写在查询参数里，后退可能只改参数，Router 默认不跑守卫，它让有草稿时的后退、前进重跑。由地址参数控制开合的抽屉上面叠着编辑弹窗时，抽屉也挂 `appKeepOpenOnHistory`，关闭回调先确认参数仍在再清除。
- 懒加载分块失败时整页重载一次加载新版本；断网时不重载，留在原页提示网络问题。
- 判断"这次导航从哪来"只用公开的导航信息（`Router.currentNavigation()` 的 `extras`，含只属于本次导航的 `info`），不读写 Angular 的私有状态键（`ɵ` 前缀，如 `history.state` 里的 `ɵrouterUrl`）：它们随版本变化，没有兼容承诺。
- 权限守卫的测试覆盖放行、拒绝，"拒绝 → 授权 → 刷新后进入目标"与仍被拒的刷新，以及在两条相邻 403 历史之间前进/后退（见 `frontend/src/app/core/guards/permission-guard.spec.ts`）。

