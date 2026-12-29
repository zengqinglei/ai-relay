# 前端界面规范

编码与分层见[前端开发规范](./coding-frontend.md)，首屏性能见其 [§10](./coding-frontend.md#10-首屏性能)；专题见[列表与表格](./frontend-lists.md)、[表单](./frontend-forms.md)、[导航](./frontend-navigation.md)、[路由](./frontend-routing.md)、[时间、图表与推送](./frontend-data.md)，设置页见[设置规范](./settings.md#3-设置页)。

## 1. 设计原则

- **界面稳定**：整页离开前保持外观；导航成功时一次应用偏好；静态 HTML 决定首帧；首帧后才出现的页面级内容（如二维码）等高占位。
- 加载、失败、内容互斥，失败原位说明并给重试。①首次加载用等形骨架：弹窗、抽屉正文用 `app-dialog-loading`，局部目录用行骨架（如 `app-list-loading`），不用裸 `hlm-spinner`。②重载保留内容（淡化）和交互，标忙；刷新按钮只显加载、不禁用；读失败清空、原位重试（不叠 Alert/toast，计数显「—」），设置表单留快照，筛选项工具栏提示。③提交按钮禁用加 `hlm-spinner`，保留文案，替换 `data-icon="inline-start"` 前置图标，无图标自然增宽。仅发起动作的按钮转圈，同组其余只禁用，行内按行。④仅无内容形状的整页处理（启动、外部登录回调）用居中 spinner 加文案。加载态跟随当前请求，翻页、筛选取消旧请求；弹窗见 §2.7。
- **标签不折行，内容可折行**。导航、按钮、徽章、表头、快捷入口和固定文案的短标题（卡片/面板标题、指标/待办名称、指标卡对比说明）是标签，应写短并单行（`whitespace-nowrap` 或 `truncate`）。截断丢信息时，用可聚焦 Tooltip 展示全文（按需提示用 `appTruncatedTooltip`）；关键数量独立显示。正文、字段说明、操作记录及数据标题（通知、业务对象名称）可折行；摘要限行须给展开入口。
- 界面改动人工复核 390、768、1024、1440 宽，单测宽度取法见[测试规范 §3](./testing.md#3-前端)。
- **按代表语言组复核**：每种书写系统（拉丁、CJK 等）选最宽语言。更长的语言由[伪语言](./frontend-i18n.md#5-伪语言与加语言)代表：宽度受限区域新增或改动时写伪语言 spec；受压时按上文标签规则截断或收进「更多」，不撑出横向滚动。
- 可访问性：交互元素可键盘操作，颜色不是唯一信息，错误与字段关联。加载或禁用不能让已聚焦元素失焦（不用 `inert`）；`aria-busy` 只标更新区域，读屏状态放在其外。减少动效时禁位移/缩放，保留颜色与焦点反馈（见[Spartan 维护](./frontend-spartan.md)）。触屏目标至少44px：Spartan 控件（`xs` 按钮除外）已在组件或 `styles.css` 补足；自写目标用 `pointer-coarse:min-h-11`，必要时补宽。复选框/开关/单选保留视觉尺寸，粗指针伪元素扩为44×44；在滚动容器内部按各轴伸出量留空间（16px复选框每侧14px，开关按尺寸），外层内边距不能防止 `overflow-*` 裁切。滚动容器（`overflow-auto`/`overflow-y-auto`）同时加 `relative`，否则 `sr-only` 等绝对定位元素逃出滚动区撑高文档（`layout-scroll-containment.spec.ts`）。表格选择列的末端及表头高度由 `styles.css` 保证，行首内边距与行高由页面保证；自定义布局仍要验证裁切与邻项。组件自写的目标与自定义布局用 `coarse-pointer.testing.ts` 的 `expectTouchTarget` 量尺寸、`tapAt` 在外沿真实点按；已有共享代表的控件（[测试规范 §3](./testing.md#3-前端)）不在组件里重复测量。
- 响应式同时复核短高度（390×667）、长内容、滚动边界与软键盘，操作须可达。

## 2. 组件与样式

### 2.1 组件库优先

沿用 `frontend/libs/ui` 的 Spartan 组件。新增或核对 API 依次读项目 `spartan` Skill、本地源码与锁定版本、[匹配版本文档](https://spartan.ng/)。手写前查 `spartan` Skill 的组件替换清单，无法满足才自建，添加组件见[Spartan 维护](./frontend-spartan.md)。

比触发器宽的浮层（日历、日期区间、宽弹层）写 `align="start"`，触发器贴右用 `"end"`，不用默认 `center`（贴边时被压窄、伸出视口）。

### 2.2 样式方案

- 布局与微调用 Tailwind 原子类；自定义样式沿用 Spartan 主题 CSS 变量与 `.dark` class。
- 页面只用语义令牌，不写 `blue-*`、hex 等色值。换品牌改 `frontend/src/styles.css`：亮暗同色相、中性略带品牌彩度；`--input` 控件边界比装饰线 `--border` 深，聚焦由 `--ring` 强调。
  - 例外只有三类：图像遮罩及其上文字（`bg-black/25 text-white`）、二维码底色（`bg-white`，扫码需浅底）、第三方品牌标识 SVG 的官方色值
- 居中或带 `text-balance` 的标题与导语加 `break-keep wrap-anywhere`，正文段落不加
- 登录、注册、强制两步验证共用 `frontend/src/app/features/account/components/auth-shell`，同次登录外观一致。五五分栏：左栏贴边，固定深色 `hero-*`（亮暗同色），有标识、居中两行标题、导语、三条不随参数变化的亮点及底部信任语；右栏放主题/语言开关与居中表单，不套卡片。lg 以下隐藏品牌面板，标识移到表单栏顶部。

### 2.3 有限语义色板

`hlmBadge` 不用 `ghost`、`link`。状态用 `app-status-badge`，`tone` 定档：`neutral` 正常、进行中、启用；`muted` 停用、丢弃、未知；`warning` 待人处理（待审核、重试中、可重试的失败）；`destructive` 终局异常（被拒、锁定、不健康）。颜色只提示待处理，状态不用 `success`（留给属性与趋势）。分类与页签内计数用 `secondary` 无圆点，计数加 `min-w-5 px-1` 成圆。

状态列完整单行，窄列例外：加 `truncate`，截断时可聚焦看全文；变体对照用 `STATUS_TONE_VARIANTS`。有原因的失败、拒绝、受限传 `reason`，悬停、聚焦或点按查看；进行中不提示，不设原因列。完整原因放详情正文 `hlmAlert`，页头徽章不带。

### 2.4 组件设计

- 组件不混流程、请求与展示。

### 2.5 图标 / 文案跨页一致

- 图标跨页等大，对齐实测；同一字段、状态、动作用同一个词。
- 正文与原因不露内部编号、英文代码和字段名；排查信息放详情，带字段名、可复制。
- 图标用 `@ng-icons` + lucide：`<ng-icon name="lucideXxx">`，组件级 `provideIcons({ lucideXxx })` 按需注册。
- 图标按钮（`size="icon*"`）配 `aria-label` 与 `hlmTooltip`；弹窗关闭、口令显隐、行展开不加 Tooltip。

### 2.6 视觉规范

字号按下表分层，不用档外值（`ng-icon`、`hlm-spinner` 的 `text-*` 是图标尺寸）；卡片描述用正文14px。

| 档位 | 用途 | 写法 |
| --- | --- | --- |
| 24px | 页面标题（有则一个） | `text-2xl font-semibold tracking-tight` |
| 16px | 面板、卡片标题；弹窗、抽屉标题默认即此档，确认框沿用官方 `text-lg` | `text-base font-medium` |
| 14px | 分区标题 | `text-sm font-semibold` |
| 14px | 正文、表格、按钮、输入 | `text-sm` |
| 12px | 辅助说明、时间戳、徽章 | `text-xs` |
| 30px | 仪表盘与指标卡的大数字 | `text-3xl` + `tabular-nums` |

- 营销页（着陆页、认证页品牌面板）可用 `text-4xl` 到 `text-6xl` 的展示字号、光晕、同心细环与渐变字，仍不用任意值。应用内仅工作台欢迎区例外：问候与搜索背后可有顶部居中主色淡光晕（约12%），数据区用普通表面。
- 字重只用 400 / 500 / 600。
- 输入框的 `text-base md:text-sm` 不要改：iOS Safari 聚焦小于 16px 的输入框会放大页面。

圆角按角色分三档：

| 档位 | 用于 |
| --- | --- |
| `rounded-xl` | 页面级容器：卡片、对话框、表格外框 |
| `rounded-md` | 控件（按钮、输入框，组件已是）；嵌在卡片或对话框里的块、代码框、行项、图标块 |
| `rounded-full` | 徽章、头像 |

嵌套块默认用 `md`。内卡距 `xl` 外框仅 4px 时，内卡用 `lg`（保持同心）。菜单项、清除按钮跟随组件。

- **当前项用中性色，不用品牌色**：侧栏菜单沿用 Spartan 的 `data-active` 样式（`sidebar-accent` 底），细描边由 `styles.css` 统一补；顶栏导航沿用 navigation-menu 的默认当前态；抽屉与设置面板里的 ghost 按钮挂 `aria-[current=page]:bg-muted`。品牌色留给主操作、焦点环与链接。
- **页头一行同高32px**：照 shadcn 官方页头，页头及着陆页、认证页工具条的按钮用 `sm` / `icon-sm`，与默认头像、Logo、侧栏触发器同高，头像触发器按钮与头像同大；项间 `gap-3`。默认36px档留给表单与内容区。
- **间距**：兄弟元素之间用 `flex` / `grid` + `gap-*`，不用 `space-y-*` 与逐个元素的外边距；左右方向用逻辑类名（`ms-`、`text-start`）。页面外框统一 `p-4 sm:p-6`。
- **暗色**：表面分五层逐级提亮（`sidebar` < `background` < `card` < `popover` < `muted`），不用纯黑；页面不写 `dark:` 颜色覆盖。
- **页面级空态与首次加载失败用 Spartan Empty**，重试放 content；列表用 `app-list-empty`（列表规范 §2）。

### 2.7 弹窗生命周期

抽屉同行的只读值、开关与输入区用 `items-center` 对齐；长标签整行折行。短关联列表用 `hlmItemGroup`、`hlmItem`，名称与说明放 `hlmItemContent`，末尾放 `hlmItemActions`。

抽屉用 `hlmSheetHeader`/`hlmSheetFooter`，只读抽屉点遮罩即关。toast 统一顶部居中，给底部按钮让位。业务弹窗静态 `disableClose`、禁外点、隐藏内置关闭钮；遮罩、Esc、关闭与取消统一走 `app-dialog-close` 的 `requestClose()`：无修改直接关，有修改确认放弃，busy 拒绝退出；Esc 先交最上层浮层，内容不绑 `(keydown.escape)`。确认类（`ConfirmService`、确认身份）须明确作答，点遮罩不关，自写的设 `[closeOnBackdrop]="false"`。成功、父级强关和销毁直接关；凭据不确认，关闭即清空。后退同理：可编辑的根挂 `appKeepOpenOnHistory`，路由展开 `guardUnsavedDialogs`；其余随导航关闭。面板草稿见[路由守卫](./frontend-routing.md)。

| 场景 | 组件与宽度 |
| --- | --- |
| 查看一条记录的完整信息 | Sheet，窄屏占满、`sm:max-w-2xl` |
| 短表单、密钥、确认身份 | Dialog `sm:max-w-md`，确认身份 `lg` |
| 多字段表单 | Dialog `sm:max-w-2xl`，带列表 64rem |
| 独立多步任务 | 单独页面 |

Dialog 另加 `min-w-[min(档位,calc(100vw_-_2rem))]`；字段平铺 `gap-4`，不包框。

同步内容聚焦主输入，异步先聚焦标题，`appDialogFocus` 仅在焦点仍留在标题时迁入输入。关闭后回焦业务入口，验证菜单项销毁与弹窗接力。正文标 `data-dialog-body`，限高、单层滚动；页脚在正文外且不收缩，公共弹窗同样；自定义关闭按钮不占位。内容会变（异步加载、切换形态、增减字段）的弹窗定高、保持居中，取容纳各状态的最小档（`h-96`/`h-120`/`h-160`），加载、失败、空态按 §1 占满正文；内容固定的短弹窗自适应。

