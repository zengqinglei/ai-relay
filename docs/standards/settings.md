# 设置规范

设置项的取值层级、定义与系统设置分组，同时遵循 [后端开发规范](./coding-backend.md)。
设置页与显示偏好见 §3、§4。

## 1. 取值层级

新增可配置项时按下表自上而下判定，取第一个成立的一行：

| 判定问题 | 归属 | 放错的表现 |
| --- | --- | --- |
| 是连接或签名凭据、协议参数，或改后要重启、重建连接才生效？ | 部署键（部署配置与机密） | 做成运行期设置后改了不生效，或凭据出现在设置界面 |
| 全宿主共用一个值，由平台管理员在运行期调整？ | 宿主设置 | 写成部署键后只能改部署来调整；做成租户设置后租户能改全局行为 |
| 每个租户或用户可以取不同的值？ | 租户设置、用户设置 | 写成 Options 后所有租户只能共用一个值 |

管理员维护的第三方集成凭据是例外，按宿主设置处理（见下方说明）。三类的实现方式：

| 取值层级 | 做法 |
| --- | --- |
| 租户级、用户级 | 经应用层策略提供方读 `ISettingProvider`；替别人判断用 `GetOrNullForUserAsync`。不做成 Options |
| 宿主级、运行期可改 | 在 `Api/Configuration/HostSettingBindings` 加一行绑定，消费方注入 `IOptionsMonitor<T>`/`IOptionsSnapshot<T>`；自带配置重载的库直接绑定它读的键 |
| 部署期定死（连接与签名凭据、协议参数） | `IOptions<T>`，见[后端开发规范 §3.10](./coding-backend.md#310-设置与-options) |

- 宿主级设置以最高优先级配置源覆盖部署配置，写入后本进程即时生效，其他实例由周期任务跟上；组合起来让 Options 校验不过的一组整组不生效并记错误日志。
- 绑定了配置键的宿主级设置不写代码默认值，清除即回到部署配置。
- 管理员运行期维护的第三方集成客户端凭据走设置，口令与密钥定义为机密设置：全部署共用的（发信、外部登录）用宿主级，各租户各自开通的用租户级；边界以 `settings` 组件随包文档的注意事项为准（随包文档的定位见 [后端说明](../../backend/README.md#leistd-框架-api)）。
- 另一个服务管理、本服务只读的租户设置用共享设置：提供方在定义上标 `IsShared`，以机器策略在 `/internal/v1` 下映射 `MapSharedSettings`；使用方用 `AddSharedSettingsClient` 逐项声明读不到时的兜底值，经 `ISharedSettingReader` 读取。用户级的值、使用方要写回的值仍走提供方的专用端点（如账户偏好）。缓存、旧值与兜底以 `settings` 组件随包文档为准。

### 部署配置只写差异

- 部署资产（`deploy/docker-compose.yml`、`.env.example`）只列部署时才能确定的值：机密、地址、域名、证书、必须由部署方决定的开关。默认值即推荐值的调优项不列入，需要时按标准键覆盖；已有管理界面设置的项不另设部署变量。新增模板可调键时，在 [配置参考](../deploy/configuration.md) 按主题写明用途与默认值。
- 默认值是删掉这一行后**本进程**实际得到的值：按代码默认值 → 基础档 → 环境档 → Compose、环境变量或测试宿主逐层比较，各进程独立判断；同值标量不重复配置。
- 保留存在性守卫、库直接订阅的键（如 `Logging:LogLevel:Default`）、环境能力声明、必填项、地址与凭据、测试依赖的固定值、部署决策点占位。跨服务契约值只留一层；代码默认为空、启用时必填的基线，每个消费进程都要有。
- 集合与字典按绑定和合并语义核对，不按整个对象同值机械删除；与下层同值的标量叶子可删。有意钉住某值时，注释说明原因，“方便调整”不算理由。
- 覆盖层（环境档、Compose、环境变量）整行删除，不置空：空字符串和 `null` 不等于缺失，会遮蔽下层值，后续可能回落初值、绑定失败或得到 null，以实际类型和消费路径为准。有用说明迁到 Options 的 XML 注释，删空的节整节删除。基础档 `appsettings.json` 里给部署决策点留的 `""` 是例外：它下面只有代码默认值，不遮蔽任何配置层。
- 部署时 `deploy/docker-compose.yml` 是最高层：它列出的键都由部署目录的 `.env`（键清单见 `deploy/.env.example`）提供，不再写进 `appsettings.Production.json`。`.env` 没填时 compose 照样注入 `${X:-}` 的空串或 `${X:-v}` 的缺省值，静默盖掉 Production 档里的同名键；要在 Production 档配置某个键，先删掉 compose 里那一行。
- 已列入 Compose 的布尔与数值键要么写非空缺省（`${X:-false}`），要么用 `:?` 必填，不写 `${X:-}`：空串绑定到 `bool`、`int` 会启动失败。此处的非空缺省即使与代码默认值相同也保留，不同则注释说明原因。

## 2. 定义与分组

- 值域声明在设置定义上（`AsBoolean()`、`AsInteger(min, max)`、`WithAllowedValues(...)`）；定义表达不了的规则写成 `Application/Settings/Validators` 下的 `ISettingValueValidator`。跨设置的约束（如未读通知保留不短于已读）读另一项的设置链值而不是 `IOptionsMonitor`；清除后有回落值才经校验器，候选即回落值。
- 分组按管理员要完成的事归组，不按组件归组：新设置先归入已有分组（保留期一类都进 `Retention`），讲不进任何现有分组才新建；同一作用域的设置不散落到多个分组。允许用户覆盖的设置（`SettingScopes.All`）可以同时出现在系统与个人设置页，不为此拆定义。
- 界面语言与时区（`Display.*`）是组织默认、个人可覆盖（`SettingScopes.All`），代码默认值取部署基线 `DisplayDefaults`（启动期绑定与校验，空为跟随设备）；外观 `Display.Theme` 只有个人层，未设置时沿用设备当前值（无记录时跟随系统），本人恢复默认即跟随系统。服务端经 `IAccountPreferenceStore` 读写这些账户偏好。收件人文本遵循[后端渲染规则](./coding-backend.md#310-设置与-options)，显示时刻注明实际时区。
- 配置块的"测试"（如发信、遥测导出）是 Api 里的业务动作端点，用当前生效的值调用对方，权限取该分组的子权限；不通过时抛带原因码的 `BusinessException` 并映射 422（请求有效、这组配置不可用；写请求的 5xx 前端只按"可能已生效"处理，给不出原因）。结果不落库；有外部副作用的测试（真实发信）记操作记录，纯探测不记。谁在何时改过设置查 `setting.changed` / `setting.cleared` 操作记录，设置本身不存修改信息。前端测试按钮放在被测设置所在节的标题行（见 §3），测试前先等本组写入完成，结果只用 toast，不在设置行上显示结论。
- 敏感设置登记在 `Application/Settings/Provider/SensitiveSettings`：机密设置一律算，另按分组或设置名列出安全策略与决定凭据、数据发往何处的外部连接；写入与清除要求近期验证（见[认证规范](./auth.md)），日常设置不要求。新增这类设置在那里加一行。
- 系统设置的每个分组一条 `App.Settings.*` 子权限，登记在 `Application/Settings/Provider/SettingGroupPermissions`（设置端点的分组策略与操作记录的授权依据都从这里取）；只含进程级设置的分组子权限侧别为 `Host`。新建系统设置分组时同时加子权限定义、中英译文、前端 `PERMISSIONS.settings` 与 Mock。

## 3. 设置页

- 系统设置只列 `canManage` 为真的分组（服务端按分组子权限算），一个也没有时显示"没有可管理的设置"的说明而不是空白；面板与行的顺序即后端设置定义的顺序：先放影响能否读懂的（语言），再放影响数据解读的（时区），最后是外观类，相关项相邻。设置类快捷入口（页头的主题、语言切换）必须在设置页有对应项，两处共用同一份状态。
- 面板（个人设置、系统设置各一套）走子路由，面板名进 URL：刷新、分享、头像菜单直达都落在同一面板。面板列的宽度上限 `max-w-3xl` 与命名容器 `@container/panel` 只在外壳 `settings-shell` 写一处，面板不另写 `max-w-*`。
- 分区不套卡片：面板标题与分区标题（默认 `h4`，外壳经 `SETTINGS_SECTION_HEADING_LEVEL` 可改 `h3`；14px 半粗一档）下一条实线（`border-b`），节标题行下一条虚线（`border-dashed border-input`，比实线淡，深一档才看得见），实线划边界、虚线分组内的节；分区、节之间留大间距（`gap-10`）；已绑定账号、登录设备这类列表项保留各自的 `rounded-md` 边框。
- 设置行是单列 Spartan Field 列表，行间只留白、不画线：名称在左，控件在右；开关 `orientation="horizontal"`，输入类 `responsive`（列表宽时固定 `w-64` 右对齐，窄时落到名称下方）。名称单行，放不下时省略，悬停或聚焦显示全名（`appTruncatedTooltip`）；说明（`SETTING_DESCRIPTIONS`、`SETTING_VALUE_DESCRIPTIONS`）收进名称后的 `app-info-hint`：悬停与键盘聚焦走 Tooltip，点按（含触屏）打开同文 Popover；末行常写「默认：回落值」（回落值非空即有，没有说明也给图标；只读行不写），同一段文字以 `sr-only` 的 `hlm-field-description` 留在 Field 里关联到控件。进程级生效范围：整组都是进程级时只在面板标题旁放一次，混合分组并入该行同一个图标（说明 → 生效范围 → 默认），一行只一个图标。写入状态接在名称后面（进程级的行保存成功时说明多久全部生效），长错误在列内折行；即改即存的控件写入期间不禁用（禁用会把焦点弹到页面上），再次操作排队写入、以最后一次为准，行状态由最后一次写入给出。开关经 `aria-describedby` 指向本行描述（`hlm-switch` 不会自动关联所在字段的描述）。点名称不切换开关、不展开下拉（即改即存，防误改；`for` 照旧供读屏），文本框照常聚焦。
- 分节：系统设置的分组按 `SETTING_SECTIONS` 分节，剩下的顶层设置归入最后的「其他」节；只有零散设置的分组不出节标题，个人设置页不分节。节标题行左边是节名、类别小字与一级控件的写入状态（同设置行，接在名称后），右边是测试按钮与一级控件（开关或模式下拉，`aria-labelledby` 指向节名），节内不再重复一级设置那一行；关闭时只剩标题行，下级不渲染、值不变。节标题行不放状态徽章，外部登录各渠道例外：实际生效与开关不一致时标出（开着「未生效」、关了「仍在生效」），一致时不写；缺哪项凭据写在该行名称后面（警示色「未配置」，设置里没填而部署配置已提供时灰字说明），不另起说明。带下级的一级设置都要登记成节（`setting-choices.spec.ts` 核对）。
- 机密行是只读 `hlmInputGroup`（值区 `bg-muted`）：定义声明了尾号时写 `••••••••尾号`，否则写「已设置」或「未设置」，从不回显值；替换/设置（铅笔）与清除（垃圾桶，危险色）是框内的 `hlmInputGroupButton`，带 Tooltip 与 aria-label。替换在 Dialog 里输入新值，清除先危险确认，写入仍走排队与 `SETTING_WRITE_GUARD`。不显示更新时间与更新人，谁改过看操作记录。回调地址这类只读值用同一种输入组：单行省略、`title` 给全文，复制按钮在框内右侧。
- 单位（`SETTING_UNITS`）是输入框尾部的 `hlmInputGroupAddon` + `hlmInputGroupText` 附加块：块宽默认 `w-20`（只够自带短单位），按项目最长单位词条定宽，只放短单位，0 等取值的含义写进名称旁说明；总宽仍是 `w-64`，读屏经隐藏描述读到单位。
- 恢复默认不常驻：本层有覆盖且回落值非空时（与本层值相同也给），在控件左侧显示文字按钮（不占位，控件位置不变；输入类落到名称下方时改在名称行右端），只写「恢复默认」、不折行，Tooltip 与 aria-label 写「恢复默认：回落值」（可为「跟随组织」「跟随系统」）；机密行不给，带下级的一级控件的放在节标题行控件左侧。关闭一级开关（含恢复成关闭）、切换模式类一级下拉，以及 `SETTING_CONFIRMATIONS` 登记的关键项先确认，取消时控件回到原值，确认后与普通写入共用排队。
- 只读设置（`isReadOnly`，如必达通知）：布尔为按默认值勾选的禁用开关，其他写默认值；不给恢复默认与测试，图标写「此设置无法修改」或登记的说明；错误译文 `Setting:ReadOnly` 由组件提供。
- 测试（`SETTING_TESTS`）：节标题行上的描边图标按钮（`variant="outline" size="icon"`，主色图标；探测连接用 `plug-zap`，真实发送用 `send`），`hlmTooltip` 与 aria-label 写测什么；进行中换 `hlm-spinner`，结果只用 toast；要填测试对象的先开 Dialog（邮件测试默认当前账号邮箱）；被测设置不显示时不出按钮。
- "填完再保存"的表单（个人资料、修改密码）用同一种行：标签在左（说明接在标签下），输入在右（宽时 `basis-64` 右对齐，错误接在输入下），提交按钮在末尾。
- 语言与时区的占位只写正在生效的值（时区只写 IANA 名，偏移在候选列表里），值从哪层来写在标签后面、与写入状态共用一处（有状态时显示状态）：个人页继承到组织值或部署基线时写"跟随组织"，系统页有部署基线时写"部署默认"，用设备探测值时写"跟随系统"；都没有时占位就是"跟随系统"，不再重复来源。系统页不显示管理员自己这台设备的探测值，它不是组织的值。两者拼进一个占位时，固定宽度放不下，被省略的正是值。
- 设置页的项目差异只写在 `frontend/src/app/features/settings/setting-choices.ts` 的声明表里，通用的 `setting-section` 不写设置名：候选项文案 `SETTING_VALUE_LABELS`（词条前缀取 `<前缀>.<值>`，缺词条显示原值；或给函数）、按取值的说明 `SETTING_VALUE_DESCRIPTIONS`、固定说明 `SETTING_DESCRIPTIONS`、专用控件 `SETTING_CONTROLS`（时区、语言、外观，或项目自己的控件组件，经 `context` 输入取值与提交，值的形状与候选由项目约定）、显式依赖 `SETTING_DEPENDENCIES`、分节 `SETTING_SECTIONS`、单位 `SETTING_UNITS`、关键项确认 `SETTING_CONFIRMATIONS`、测试 `SETTING_TESTS`，以及个人页偏好行 `ACCOUNT_PREFERENCE_SETTINGS` 与其读写来源 `ACCOUNT_PREFERENCE_SOURCE`（表为空时不出偏好分组）。候选值只认后端 `WithAllowedValues` 下发的 `allowedValues`，前端不另列值域；没登记的设置按布尔、区间、候选值、文本的通用规则渲染。
- 写入端点由 `SettingService.saveSetting` 按作用域与设置层级选；写入经 `SETTING_WRITE_GUARD` 包装（确认身份），每个自带 `SettingsPageState` 的外壳都要用 `provideSettingWriteGuard()` 提供，否则取消确认身份会被当成写入失败；包装后不发值就完成表示取消：不报错，开关、下拉与文本框都拨回原值（与确认取消同一做法，不依赖包装完成的时机）；当前用户看不到设置时外壳提供 `SETTINGS_LOAD_ENABLED = false`，不发读取。分组判据（`settingsInScope`、`groupSettings`、`groupPath`）在 `frontend/src/app/core/settings/setting-groups.ts`，侧栏与设置页共用。
- 依赖：`{前缀}.Enabled` 开关自动管同前缀的设置；约定表达不了的（如枚举不为 `off` 时才显示）写 `{ parent, shownWhen }`，两者都命中时以显式为准。上级不在页面上时子项留在顶层，收起不清值，依赖不能成环。服务端按字段（写入的 `value`）拒绝时，原因显示在该行控件下方。
- 新建系统设置分组时在 `system-settings.ts` 的 `GROUP_ICONS` 与 `provideIcons` 登记图标，`scripts/check-setting-group-icons.py`（`verify` 的一步）核对。
- 系统设置的面板说明按分组标识取（本地化形态是 `settings` 作用域的 `groupDescriptions` 词条，否则是 `system-settings.ts` 的 `GROUP_DESCRIPTIONS`），未登记的分组没有说明。

## 4. 账户偏好

语言、时区、外观是账户偏好：身份服务（单体形态即本服务）持有并计算，资源服务转交，三种形态同一契约。

- 读：`GET /auth/me` 的 `preferences`（生效值）与 `preferenceOverrides`（个人覆盖），由 `AccountPreferencesService` 应用，不取设置快照。两者同为 null 表示暂时读不到：新主体清掉账户状态与时区，同一主体保留已应用的值；语言与外观始终保留最后生效值。
- 写：偏好行与页头切换器都经 `AccountPreferencesService.write` 发 `PATCH /auth/me/preferences`（一次一个字段），共用一个串行队列，用响应里的完整偏好更新，不另行回读。明确拒绝提示未保存；没有可判定的响应提示"未能确认保存"，不重放。
- 未登录时切换器只记在本设备，不自动写入账户。登录后账户语言（个人 → 组织默认 → 部署基线）与外观有值时优先，无值沿用本设备。每次生效的语言与外观都记在现有 localStorage 的 `app_lang`、`theme_config`，退出后与重开浏览器时保持；按源隔离，不跨 SSO 应用共享。
- 登录收尾先读取权限、设置和偏好并准备词条，目标路由解析时也准备首次访问的功能词条；导航最终成功时同步提交语言、时区和外观，成功提示随后发出。导航取消或失败不改变显示偏好与设备记录。账户语言词条加载失败时保持当前语言，其他偏好仍可生效。已登录刷新在首帧前应用，页签回到前台时重查同一主体偏好。
- 项目在偏好里加字段时改三处：Domain 的 `AccountPreferenceValues`、资源服务响应的 `ToSnapshot`（判定表示是否完整），以及输出 DTO 的映射。
