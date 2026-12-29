# 前端列表、表格与详情规范

通用样式与交互见[前端界面规范](./frontend-ui.md)。

## 1. 状态与数据

- 分页、排序、筛选只取 `queryParamMap`（经 `listRequests` 去重），用 `router.navigate({ queryParams })` 回写，非法值回退默认，不存 localStorage。
- 详情页 id 只取路由参数，分段／标签选中项放 query；切 id 重载并丢弃迟到响应，状态留组件。
- 加载、失败与空态见界面规范 §1，服务端分页与排序见 [API §5](./api.md#5-分页规范)。

## 2. 数据表格

- 滚动列 `flex-1 overflow-y-auto` 加 `*:shrink-0`，防子项压扁。
- 用 TanStack Table（服务端 `manualPagination`/`manualSorting`/`rowCount`）、`app-table-paginator` 和 `app-faceted-filter`。
- 列按优先级 `primary`/`secondary`/`tertiary` 裁剪，`tableViewportSignal()` 给上限；外框挂 `[appTableFit]="tableViewport()"`，列类型下限之和放不下再降档，手写表用 `fit.shows(priority)`。先保主要列看全，次要信息只放行展开，不加「列设置」。
- 列用 `columnType(<类型>)` 生成宽度与 `meta`，`th`/`td` 挂 `[appColumn]`，不手写宽度、对齐与 `max-w-*`，各类型取值见 `COLUMN_PRESETS`。操作列传 `slots`，定宽列含展开箭头传 `expander: true`；最窄档必显定宽列合计 ≤200px。截断格由 `td[appColumn]` 提示全文。验收看 390/1067/1280/1440/1920。
- 数据列标 `detail: true`；TanStack 按 `getRowId` 的实体 id 管展开，不另建状态，箭头在首个数据列；按定义顺序补 `hiddenDetailColumns(table)`，复用 `columnLabelKeys` 和 `ng-template[appColumnValue]`（`cell`/`detail`），显示全文和完整时刻；末尾补主行未列字段。
- 有界标量、枚举、短文本随行返回，展开即渲染；无上界的快照、正文、JSON、日志、嵌套集合只返摘要，展开或开抽屉时按 id 查详情。分页子数据按需取，按行记状态、丢弃迟到响应。
- 抽屉在刷新或分享后还原：query 写实体 id；摘要列齐表格各列。
- 可排序列在表头放官方排序按钮 `hlmBtn variant="ghost" size="sm"`，文字与列对齐；`[attr.aria-sort]` 用 `tableSortAria`。
- 骨架用 `app-table-loading`，传实际行高；`@defer` 配 `@error`，放 `app-table-load-error`。暂无、筛选无匹配、失败用 `app-list-empty`，暂无态可投影动作；表格放跨列格（仅此用 `h-(--table-placeholder-height)`），非表格三态同容器定高，不够加骨架行；`clearFilters` 由所属页面或面板清空筛选。时间列用 `appDate` 的 `short`，`full` 放可聚焦 Tooltip；审计表按秒对时用 `full`。
- 操作常用在前；桌面 ≤3 项平铺图标按钮，>3 留两项，余进「…」，`<sm` 全收。破坏性项（删除、停用、重置凭据、移除访问）用 `destructive`，菜单里放分隔线后（前无项不画）。
- 只读溢出用 `readonly-list-popover`；摘要全可点、数量完整，浮层可聚焦并按视口限高。仅此处条目单行截断可免键盘与触屏全文入口。
- 禁用原因跟随控件，以 `aria-describedby` 关联；自身弹 Tooltip 的元素（会改写它）并进可访问名称；置灰按钮的 Tooltip 挂外层，菜单说明放该项下方（`text-xs text-muted-foreground`）。原因不进数据格。
- 主列两行：名称，次要标识。名称至少留约 90px：头像先隐藏（`@container/identity`，见用户表），同排只放「你」，其他标记写进次行或折行。

## 3. 后台列表页

- [页面标题](./frontend-navigation.md#2-布局与页面标题) → 指标卡 → 页签 → 工具栏 → 表格 → 分页。
- 页签用 `app-page-tabs`，放不下自动收，弹窗用 `appTabsScroll`。
- Tab 计数只标待关注异常，与实时推送计数单独取，全组同显同隐，首屏未到放小转圈，刷新留旧值；列表总数随列表返回。
- `app-stat-panel` 用 `grid-cols-2 @[54rem]:grid-cols-4`（三卡三列）；可下钻用按钮带筛选跳转。
- 异常数零用默认前景色、正数用 `text-destructive`；对比缺失显示「无可比数据」，不补零。
- `appToolbarFit` 左组（`data-toolbar-left`）搜索、分面回显；右组时间范围（记录列表，切 Tab 清除）→ 重置 → 刷新 → 次要操作，都用 `secondary`；主操作在页面标题。`app-list-filter-reset` 默认条件禁用，与空态共用，回第一页，留排序与页大小。
- 时间范围（`#dateRange`）传 `rangeFormat`、`rangePlaceholder` 按语言实测定宽；超宽时与重置进筛选 Sheet，无时间范围时重置只收图标；`data-toolbar-action` 用 `icon`、可访问名与 Tooltip。加载只换图标、保留焦点。
- 主状态（含操作结果）用 `app-status-segment-filter`：行内含「全部」≤5 项，切换只改本组，选项收窄保留选中项，仅需关注项标件数。很少单看的标 `more` 收进「更多」，两态不收。默认「全部」居首；平时只看有效的默认有效项，用 `allLast`、`searchAllLabel`，地址「全部」写 `all`，件数跳转带上。其他用分面，选项文案收短。
- 有勾选或筛到可批量状态才显示选择条；不可操作行保留禁用复选框，原因按 §2。
- 批量确认写明条数、范围、后果与重复执行副作用。
- 只读记录整行与「详情」开抽屉（操作记录用展开），编辑实体只经操作列。

## 4. 详情抽屉

- `hlmSheetTitle` 后紧接状态徽章，下行 `text-xs` 元信息和 `app-copyable-id`；操作贴标题行右侧，破坏性项按 §2。
- 正文依次为 `hlmAlert`（失败原因与下一步）、摘要 `dl.field-panel`（空则不渲染）、分区：不用 Tabs，标题 `text-sm font-semibold` 在块外不画线，组内 `gap-3`、组间 `gap-8`；一块只一层框。
- `dl` 用 `grid-cols-[8rem_minmax(0,1fr)]`，长标识 `break-all` 折行不省略，空值写「-」；值带按钮时加 `items-center`，`dd` 用 `flex items-center gap-1`，按钮 `shrink-0`。
- 原始长文本用 `pre`（`bg-muted rounded-md font-mono text-xs`）；独立滚动块用 `max-h-*` 与 `overflow-auto`，载荷复制有反馈。
