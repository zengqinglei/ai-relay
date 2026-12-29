# Spartan 维护约定

加组件、升级 Spartan 或修改 `frontend/libs/ui` 中的 helm 组件时遵循本文。组件用法见 [前端界面规范](./frontend-ui.md)，组件 API 以项目 `spartan` Skill、本地 `frontend/libs/ui` 源码与锁定版本为准。

- **两层结构**：brain 层 `@spartan-ng/brain` 是无头基元，作为 npm 依赖引入、不改；helm 层是样式实现，通过 CLI **复制进本项目** `frontend/libs/ui/`，属自有代码，可自由修改。
- **摇树**：`frontend/libs/package.json` 声明 `"sideEffects": false`，未用到的 helm 模块不进产物。因此 libs 下的模块不能靠被导入本身产生必须保留的全局效果（裸导入样式或 polyfill、顶层注册、改全局对象）；顶层纯初始化、导出函数里的 DOM 操作与 Angular 声明不受影响。加组件或升级同步 Spartan 文件时逐个核对。
- **加组件**：`ng g @spartan-ng/cli:ui --name=<comp>`，把对应 helm 组件生成到 `frontend/libs/ui/`。
- **风格**：`components.json` 的 `style` 为 `vega`。结构与间距只用 Vega，不照搬其他风格示例；字号、颜色等有意调整须在本文登记理由。
- **先用样式表，再改组件**：能用语义 token 或 `frontend/src/styles.css` 里按 `data-slot`、状态属性写的规则实现的调整，不改 helm。由样式表承担的调整以 `styles.css` 及其注释为准。每条覆盖的注释写依据：按 Vega 算出的数值或上游缺陷，不写沿用某风格时期。只有样式表区分不了（按尺寸档位改高度）、要新增变体或改组件模板时才改 helm，并在下表登记。
- 样式表登记：dialog/sheet 标题统一 16px 以区分 14px 正文；失败字段只标控件边框和错误文案，标签保留正文色；侧栏当前项描边区分同色悬停；侧栏收成图标轨时，布局去掉主区的官方 8px 起始外边距（那是给完全隐藏的侧栏用的），图标才居中；`@theme` 定义 `--font-mono`（Geist Mono），预设留给应用定义，缺省时落回正文字体。实现以 `styles.css` 为准。
- 日期范围选择器在 `app.config.ts` 用官方 `provideHlmDateRangePickerConfig` 设为单月（上游 1.11.2 起默认两个月）：模板的时间筛选结束日都不晚于今天，第二个月多为不可选日期，手机上两个月竖叠要在弹层内滚动；需要并排多月的位置单独传 `numberOfMonths`。
- Sheet 关闭文案由调用处通过官方 `closeLabel` 传入；工作区导航与设置外壳读取共享读屏词条。
- 覆盖 helm 带变体前缀的默认类时写同一前缀，并覆盖到同前缀的每一项，否则被属性选择器压住、`cn` 也不合并：Sheet 默认 `data-[side=right]:w-3/4 data-[side=right]:sm:max-w-sm`，官方示例 `w-[400px] sm:w-[540px] sm:max-w-none` 不生效；应写 `data-[side=right]:w-[400px] data-[side=right]:sm:w-[540px] data-[side=right]:sm:max-w-none`。
- 三处默认样式要在使用处覆盖：`hlmSidebarMenuSubButton` 高 28px，`styles.css` 的触屏补高只管一级菜单项，加 `pointer-coarse:min-h-11`；`hlmSidebarSeparator` 有左右外边距，宽度又是 100%，放进图标轨会偏出 8px，加 `mx-0 max-w-8 pointer-coarse:max-w-11`，与图标按钮等宽；`hlmDropdownMenuItem` 悬停、聚焦时改写全部子元素的文字色，项内实色角标写 `text-primary-foreground!`。
- **已定制的 helm 组件**（升级时逐个对照上游手动合入）：

| 组件 | 改动 | 原因 |
| --- | --- | --- |
| `button` | `default` / `sm` / `lg` 加 `pointer-coarse:h-11 pointer-coarse:min-w-11`（短文案也不窄于 44px），`icon` / `icon-sm` / `icon-lg` 加 `pointer-coarse:size-11`；`destructive` 暗色底 `dark:bg-destructive/20` 改 `/10`、悬停 `dark:hover:bg-destructive/30` 改 `/20` | 触屏设备的点按目标不小于 44px，页面不再逐处补；`xs` / `icon-xs` 用于组合框标签移除等嵌在控件内的位置，不改。尺寸档位只体现在 class 上，样式表选不出来。淡色底与同源文字色越接近对比越低，暗色底收到与亮色相同的 alpha（上限见 `styles.css` 色板注释）；只调 `--destructive` 无法同时满足常态与悬停两档 |
| `input`、`input-group` | 加 `pointer-coarse:h-11`；`input-group-button` 的 `xs` 加 `pointer-coarse:h-11 pointer-coarse:min-w-11`，`icon-xs` / `icon-sm` 加 `pointer-coarse:size-11` | 与按钮同高，表单里并排时对齐；组内按钮（显示口令、清除、登录页选租户的"确认"）触屏点按目标不小于 44px，与组同高，短文案也不窄于 44px |
| `select`（trigger） | `data-[size=default]`、`data-[size=sm]` 下加 `pointer-coarse:h-11`；新增 `aria-label`、`aria-labelledby` 输入，绑定到内部 combobox 按钮 | 尺寸同上；读屏名必须落在真正的 combobox 上，写在宿主 `hlm-select-trigger` 上读不到，未传时仍走 Field 原生的 label 关联 |
| `field`（`hlm-field`、`hlm-field-error`） | `hlm-field` 暴露 `spartanInvalid()` 供说明与错误共用匹配态；向 Field 登记错误 id（进入控件 `aria-describedby`）的条件由校验命中改为可见态，含 `forceShow` | 说明显隐须复用 matcher；业务错误用 `forceShow` 显示时上游不登记，看得见的错误读屏读不到，页面只能手写关联；改成与可见态一致后由组件统一负责，接入 Field 的控件不再手写（OTP 将 Field 关联转发到内部输入框） |
| `sidebar`（`hlm-sidebar-menu-button`） | 折叠为图标时加 `pointer-coarse:group-data-[collapsible=icon]:size-11!`、`pointer-coarse:group-data-[collapsible=icon]:p-3.5!`；`lg` 档加 `pointer-coarse:group-data-[collapsible=icon]:p-1.5!` | 上游把折叠按钮写成带 `!` 的 32px 见方，样式表里不分层的 `!important` 盖不过层内的重要声明；为保持上游的级联关系与图标居中，在组件里加触屏档，内边距按 16px 图标与 `lg` 档 32px 头像重新居中。侧栏的加宽与其余项的最小高度在 `styles.css` |
| `badge` | `destructive` 暗色底 `dark:bg-destructive/20` 改 `/10`；新增 `success`、`warning` 变体（`bg-success/10`、`bg-warning/10` 底 + 同源文字色、无描边，与 `destructive` 同构） | 暗色对比理由同 `button`；属性与趋势的正向值（如 PKCE、环比上升；状态徽章不用，见[界面规范 §2.3](./frontend-ui.md#23-有限语义色板)）与待处理（状态的 `warning` 档、需要关注的计数）各收成一个变体，页面不各写一串工具类，对比度只在一处调整 |
| `dropdown-menu`（`hlm-dropdown-menu-focus-on-hover`） | 菜单项随指针移焦点的监听由 `mouseenter` 改为 `pointermove`，触屏拖动不移焦点，已是焦点项不重复设置 | 菜单弹在静止的光标下时浏览器也派发 `mouseenter`，焦点被抢到光标下那一项，键盘打开本应落在首项（Radix 同样跟随 `pointermove`）；上游至今仍是 `mouseenter`，修复见上游 PR [#1851](https://github.com/spartan-ng/spartan/pull/1851) |
| `select`（`hlm-select-item`） | 拦下选项上的 `mouseenter`（目标上的捕获监听先于 Brain），指针真实移动（`pointermove`，触屏除外）且该项尚非活动项时再补发给 Brain | 与 `dropdown-menu` 同因：键盘打开后列表滚到当前值，选项移到静止光标下只触发 `mouseenter`，活动项被换成光标下那一项，方向键与 Enter 从错的项起步；上游修复后撤除 |
| `select`（`hlm-select-content`） | 所属选择框是 `BrnSelectMultiple` 时，列表框输出 `aria-multiselectable="true"` | 上游不声明多选，读屏用户不知道可以选多项；上游补上后撤除 |
| `dialog`（`hlm-dialog-content`）、`sidebar`（`hlm-sidebar-trigger`）、`utils`（新增 `hlm-a11y-labels.token.ts` 并从 `utils` 入口导出） | 弹窗内边距 `--dialog-padding` 同供滚动正文；关闭按钮与侧栏开关的读屏名改读 `injectHlmA11yLabels()`；`hlm-dialog-content` 的 `closeLabel`、`hlm-sidebar-trigger` 的 `srOnlyText` 未传时取令牌 | 上游缺省英文；共享令牌统一缺省译文，显式输入仍可覆盖。多语言项目用 `provideHlmA11yLabels` 接上随语言切换的词条，升级时保留 |
| `command`（`hlm-command`、`hlm-command-input`） | 根捕获阶段忽略 isComposing/keyCode 229 的 Enter；内部 input 转发 ariaLabel，缺省使用 placeholder | Brain 根回车未判断组字；命令输入须有稳定可访问名 |
| `combobox`（`hlm-combobox-trigger.ts`）、`select`（`hlm-select-trigger.ts`）、`date-picker`（`hlm-date-picker-trigger.ts`） | 宿主加 `class: 'contents'`；宿主上不写 display 类，会盖过它 | class 转交内部按钮，静态 `class` 却仍留在行内宿主上，底色、内边距画两遍；同上游 checkbox/switch。[spartan#1900](https://github.com/spartan-ng/spartan/issues/1900) 修复后撤除 |
| `popover`、`tooltip`（`utils` 新增 `hlm-viewport-fit.ts` 并导出） | 定位策略经 `fitInsideViewport` 留 8px 视口边距、推入、关闭弹性尺寸，按最终渲染矩形补足不足 8px 的一侧；弹层只在打开后首次定位时计算，滚动沿用。`tooltip` 另把最大宽度限为视口减去两侧边距，更长的内容在内部折行 | 上游弹层关闭推入且无边距，Tooltip 的弹性尺寸让边距失效，窄视口贴边或越界且无输入可调；[spartan#1959](https://github.com/spartan-ng/spartan/issues/1959) 提供选项后撤除 |
| `tooltip`（`hlm-tooltip.ts`） | 上下放置的提示左右放不下时留在上方或下方，平移回视口，箭头仍指向触发元素（`keepOnSide`）；左右放置的不变 | Brain 的回退顺序会换到左右两侧，盖住同一行相邻控件，且因被悬停而不收起；上游提供不换侧的选项后撤除 |

登记有上游差异的组件及其全部改动；无差异不登记。升级、评审须逐项核对源码。

用 `pointer-coarse` 而不是屏幕宽度判断：平板横屏很宽，但仍是手指操作。

业务弹窗关闭使用打开前的静态封闭与应用共用闸门，不修改活动 ref 私有选项；升级须回归活动 ref 的四入口锁定及异步焦点迁移。

升级步骤：`@spartan-ng/brain` 与 `@spartan-ng/cli` 在 `frontend/package.json` 锁定为同一精确版本，一起升级后跑 `ng g @spartan-ng/cli:healthcheck`；未定制的组件用 `ng g @spartan-ng/cli:migrate-helm-libraries --libraries=<name>` 同步到新版本（传 `--libraries` 即非交互，一次一个组件）；`frontend/libs/ui` 在 `.prettierignore` 里，CLI 写出的是制表符缩进，同步后用 `prettier --ignore-path <空文件> --write "libs/ui/**/*.ts"` 按项目格式重排，否则差异淹没在空白里；表中已定制的组件不执行 `migrate-helm-libraries`（会用上游版本覆盖自定义改动），对照上游变更逐个手动合入；不用 `--libraries=all`，它会覆盖全部定制并删掉 `utils` 里新增的 `hlm-a11y-labels.token.ts`，继续逐个迁移。只改 Brain 的上游修复随依赖升级生效，不需要同步 helm；只有 CLI 组件模板变了才合入。helm 的类名合并自 1.10 起由 `cn` 承担（取代 `clsx` 与 `tailwind-merge`），`ClassValue` 从 `cn` 导入，`hlm()`、`classes()` 用法不变；自定义合并规则用 `cn/config` 的 `createCn` 另建实例。helm 与 CLI 版本脱节时，新参数与无障碍改进不会自动到位——升级 CLI 不等于 helm 已更新。`chart` 依赖的 `@tanstack/angular-charts`、`@tanstack/charts` 按 CLI 的 `supported-ui-libraries.json` 给出的精确版本安装，不先于 Spartan 单独升级：helm 的图表适配层按那个版本生成。
