# 测试规范

> 测试命令、框架和门槛以当前解决方案、测试配置和 CI 为准。本文记录生成项目的测试分工、命令和流水线；项目特有的测试规则写在 `docs/project/testing.md`（首次需要时创建），不改本文。

## 1. 按风险选择测试

| 变化 | 最低验证 |
| --- | --- |
| 纯函数、领域规则、权限判断 | 单元测试 |
| 数据库、DI、序列化、外部适配 | 集成测试 |
| API 或前后端契约 | 集成测试，并验证成功、失败和越权 |
| 缺陷修复 | 能在修复前失败、修复后通过的回归测试 |
| 认证、授权、输入或敏感数据 | 正向与拒绝路径的安全验证 |

用单测或 E2E 覆盖文档与注释承诺的行为，尤其是跨导航、刷新或重试的结果。

| 层 | 默认预算 | 范围 |
| --- | --- | --- |
| 编辑中 | ≤ 1 分钟 | 受影响用例 |
| 推送前 | ≤ 3 分钟 | 相关静态检查、构建和目标回归 |
| 合并关卡 | 墙钟 ≤ 10 分钟 | CI 必过作业：还原、构建和适用的浏览器验证 |

各层何时执行、失败如何处理见项目 Skill 的交付路径与审查测试规则；本文只记录预算与范围。

超预算先收窄范围。分组 E2E 与完整档的预算记入 `docs/project/testing.md`，分片前确认依赖缓存。

### 1.1 完整验证由谁承担

`pwsh scripts/verify.ps1` 默认全量，需 Docker。`-ChangedBase` 按差异选步，`-List` 列出步骤。JUnit 写入 `test-reports/`，耗时和慢用例见运行汇总。单元测试目标 ≤ 100 ms。

`-Fast` 跑静态检查、后端还原、构建、风格和单元测试，无需 Docker。`-Part Backend -Fast` 只验证后端及静态检查，也编译集成测试项目。
`-Fast` 也跑前端 lint，缺依赖时先在 `frontend/` 跑 `npm ci`。`-Part Frontend` 跑前端安装、lint、单测和构建。
锁文件变化、定时和手动运行触发前端生产依赖审计，阻断可修复的 high/critical 公告。改依赖后在 `frontend/` 跑 `node scripts/audit-dependencies.mjs`。
后端包版本或项目文件变更、定时和手动时，CI 跑 `pwsh scripts/audit-backend-dependencies.ps1`，high/critical 须为 0；改后端依赖后本地同样运行。

`.github/workflows/ci.yml` 推荐要求分支保持最新或用 merge queue。默认分支完整验证通过后发布镜像。若所有变更经 merge queue，且 `merge_group` 的完整 `verify` 必过并验证发布树，默认分支可只构建和发布镜像。

### 1.2 按开发场景选择范围

| 变化 | 目标验证 |
| --- | --- |
| 新功能模块 | 成功和失败路径。涉及权限时覆盖 401/403、权限登记与种子。涉及本地化时检查词条键。 |
| 跨模块需求 | API 或事件契约和直接调用方。涉及事务或副作用时验证回滚或一致性。 |
| 数据库、迁移或租户路由 | 用真实 PostgreSQL 验证受影响的迁移、快照、约束、查询和隔离。并发或独立事务有变化时覆盖相应路径。 |
| 认证、授权或协议 | 用真实宿主验证授权边界。涉及 Cookie、跳转、令牌、跨服务或退出时，验证受影响的协议或浏览器路径。 |
| 前端交互 | 运行受影响的 spec。共享组件、状态或 API 契约变化覆盖直接调用方。 |
| 端到端路径 | 用已有 tag 选对应的 E2E 分组（见 §3）。 |
| 文档与可执行示例 | 检查链接、格式和静态规则。示例或生成契约有变化时验证实际产物。 |

关键用户路径没有现成自动化入口时，在真实客户端定向验证，记录启动条件、操作与预期结果，不杜撰命令。

## 2. 后端

从 `backend/` 的解决方案或目标测试项目执行：

```bash
dotnet test                                                       # 全部
dotnet test tests/AiRelay.UnitTests               # 只跑单元测试，秒级
dotnet test tests/AiRelay.IntegrationTests --filter "FullyQualifiedName~<测试类名>"
```

### 2.1 两个测试项目，分工由成本决定

```text
backend/tests/
├── AiRelay.UnitTests/          不建宿主、不连库、不发 HTTP
│   ├── Domain/          领域规则、值对象、策略判定
│   ├── Application/     应用层契约与纯逻辑，依赖用假实现从构造函数传入
│   ├── Infrastructure/  基础设施纯逻辑（错误翻译、选项校验、访问口径），不连库
│   ├── Api/             宿主层里的纯逻辑（协议交互凭据、限频装饰器），不建宿主
│   └── Registration/    在 IServiceCollection 上断言注册结果
└── AiRelay.IntegrationTests/   经真实宿主与真实 PostgreSQL 验证端到端行为
    ├── Fixtures/        ProjectWebApplicationFactory、PostgreSqlTestDatabase、共享装配基类
    └── <各 *Tests.cs>
```

集成测试需 Docker。`PostgreSqlTestDatabase` 创建 PostgreSQL 容器并迁移，每个 `ProjectWebApplicationFactory` 克隆独立库，验证约束、查询和事务隔离。单元测试不连库。[远端容器与归属协议](./testing-containers.md)按需读取。

每个宿主都要初始化、迁移、克隆库与播种，因此：

- 能在单元测试里验证的规则不放进集成测试（分界见 §1）。
- 集成测试每类一个 `IClassFixture<ProjectWebApplicationFactory>`，**不逐用例建宿主**。
- 改配置的用例用 `WithWebHostBuilder` 派生宿主，**同类配置变体归组复用**；断言精确用户名、全表计数或修改租户级设置等依赖空库的用例例外，保留独立宿主。
- 注册阶段读取的键（连接串、锁与缓存选择、密钥路径）用 `UseSetting` 注入；`ConfigureAppConfiguration` 在 `Program` 注册服务时尚不可见，会被静默忽略。
- `ProjectWebApplicationFactory` 默认 `OTEL_SDK_DISABLED=true`（OpenTelemetry 官方开关）：不注册三路采集与导出管道，也不注册 OpenTelemetry 的日志提供程序，其他日志提供程序（含 `GetFakeLogCollector()`）照常收到日志。核对遥测的用例在派生宿主上 `UseSetting("OTEL_SDK_DISABLED", "false")`；不要另设开关或摘除注册。
- 与被测行为无关的宿主固定成本要压低：`ProjectWebApplicationFactory` 把 `PasswordHash:IterationCount` 调到 1000，生产值由 `PasswordHashingTests` 验证。

### 2.2 通用要求

- 测试方法名用英文句子、首字母大写、单词以下划线分隔，写出行为与条件；名字装不下的前因写进 XML 注释（`scripts/check-test-names.py` 检查）。断言说明、失败消息和测试里抛出的异常（含种子、夹具）等开发者诊断消息用英文，由 `scripts/check-test-diagnostics.py` 检查；被断言的本地化内容、注释、测试数据与人工验收输出不受此限。
- 实体配置、唯一索引与全局查询过滤器在集成测试里验证，不用 EF InMemory 或 SQLite 代替（前者放过违反的约束与不可翻译的查询，后者锁死独立事务）。
- 批量 `ExecuteUpdate` / `ExecuteDelete` 不经过变更跟踪器：断言结果时换一个作用域读，否则读到仍被跟踪的旧实体。
- 外部服务用 fake、mock 或明确的测试环境；日志用 `FakeLogger`，不手写替身。
- 集成测试在 `ConfigureTestServices` 中 `RemoveAll<TimeProvider>()` 后登记假时钟，起点取当前时刻。`IClock`、Cookie 认证、OpenIddict 及三类进程内缓存跟随宿主时钟。单测直接构造真实缓存时显式接入假时钟。Redis、Data Protection 与 OIDC 处理器各用自身的寿命校验机制。PostgreSQL 时间精确到微秒，固定时钟起点按微秒对齐，换新作用域读回后比较，不放大容差。
- 端到端只验接线与生效值，不等安全窗口过期；确需观察到期时用配置缩短窗口（如 `OAuth:AccessTokenLifetime`，见[配置参考](../deploy/configuration.md#生产边界)）并断言已生效；有上限的等待（网络、取消、超时）不在此列。
- 领域规则、状态变化、权限和错误语义应通过可观察行为断言。
- 各层注册入口覆盖注册结果、生命周期与相同登记重复调用不重复生效，有意覆盖组件默认实现的登记验证两种调用顺序；有注册或配置决策（选择实现、派生 Options）的宿主扩展测行为，单纯转调由启动集成测试覆盖（见[后端开发规范 §4](./coding-backend.md#4-依赖注入)）；注册面是契约，编译期看不出错。

### 2.3 后台维护任务

见 [后台任务规范 §2](./background-jobs.md#2-测试)。

## 3. 前端

从 `frontend/` 使用项目已声明的脚本：

```bash
npm test                                            # 全部 spec
npm test -- --include src/app/core                  # 只跑某个目录或文件
npm run lint
npm run build
```

单测由 Vitest 在 Playwright 驱动的真实 Chromium 里运行（无头）。新机器首次运行前安装一次浏览器：`npx playwright install chromium`。`angular.json` 的 test 目标开启 `isolate`（每个 spec 独立 iframe，避免全局桩串扰）并使用不做 Mock 替换的 `unit-test` 构建配置，不要关闭或改用开发配置。单测 setup 已预载全局网页字体；用例另外登记的字体须先加载。
单测 setup 关闭 CSS 过渡与动画，调用 `getAnimations` 由 lint 拦截。用例直接断言终态，异步状态用 `expect.element` 或 `expect.poll` 等待；表单报错时机已统一登记（`frontend/src/form-validation.testing.ts`），用 `markFormSubmitted` 触发。专测动画的用例可移除 `#test-disable-motion` 样式并在 `onTestFinished` 中恢复。

Linux 关闭触屏仿真不恢复 fine/hover，须分实例；见 `frontend/src/app/shared/utils/coarse-pointer.testing.ts`。

布局与触屏检查同样按 §4 的判定原则：

- 触屏尺寸：按钮（除 `xs` 两档）、输入、验证码、分段项、标签页项、导航链接和下拉菜单项在 `coarse-pointer.spec.ts` 各有一条代表，侧栏按钮的代表在 default-sidebar spec，组件 spec 不再逐个量；选择框、组合框与命令面板的选项尚无代表，在使用处量一条。组件自写的目标，以及自定义布局下的裁切与邻项，照常验证，每种写法一条。
- 视口与语言：不做全组合。代表语言组与伪语言在最窄视口（390）复核；更宽的宽度只在组件有断点行为时，每个断点写一条。
- 单测只做断言，不写截图等证据文件。

保存状态最短时长与搜索防抖使用 Vitest 假计时器验证边界，不睡真实业务时长。先完成宿主／路由初始化，再伪造 Date、timeout 与 interval（RxJS 防抖使用 interval），保留原生 rAF、performance 和微任务；用 `vi.advanceTimersByTimeAsync` 推进，配合 fixture 稳定与 DOM 断言。边界期望独立于生产常量，teardown 清理业务计时器并恢复真实计时器；HTTP 验证与真实 Chromium 隔离保留。菜单、弹层、选择框与抽屉用 `vitest/browser` 的 `userEvent` 打开，先断言已打开（`aria-expanded="true"` 或浮层出现）；合成 `click()` 只点不经指针模态的普通按钮。提示用真实计时器，出现与消失用 `expect.poll` 等待；"不出现"断言被测指令的判定（如提示被禁用），同一 spec 留一条真实交互的出现用例，不拿另一个提示出现当屏障（同组提示跳过延时，失焦会取消未触发的显示），依据见 §4 因果屏障。物理指针仅在每份 spec 前归位：文件内要排除残留悬停，渲染前调 `frontend/src/app/shared/utils/pointer.testing.ts` 的 `parkPointer()`；合成事件代替不了。

- `describe` 写被测对象；`it` 用英文句子，小写开头，写出行为与期望（如 `keeps the dialog open when saving fails`）；中文只出现在注释与测试数据里。名字装不下的前因后果写进上方注释。
- service、pipe、复杂状态和共享组件覆盖输入、输出、空态与错误态。
- HTTP 调用使用 mock，除非当前任务明确执行前后端集成验证。
- 表单覆盖校验、提交、防重复操作和失败反馈。
- 端到端：`npm run e2e`（Playwright），需先完成后端 Release 与前端构建；环境由 `frontend/e2e/global-setup.ts` 自建。只有登录用例走界面，其余复用接口登录的会话；按 role/label 定位。本地不重试，失败 trace 在 `test-results/`；CI 上失败用例最多重试两次并在首次重试时抓 trace，重试后才通过的标为 flaky，不阻断但要排查（报告与 trace 在 CI 产物里）。按分组运行：`npx playwright test --grep @组名`。


## 4. 测试范围与精简

E2E 只放真实部署才能证明的东西：真实界面的登录与会话、跨进程或跨服务的接线（含启用时的实时推送）和一条主流程冒烟。
权限矩阵、越权、审计字段与软删除由集成测试负责（真实 PostgreSQL + `WebApplicationFactory`）。

用例按行为命名，避免用轮次命名。各层只精简五类用例：重复覆盖（共享实现验一次，同主题变体保留主路径）、已由下层覆盖、实现细节、已删功能遗留、仅验证框架或第三方。PR/MR 前三类写替代覆盖，后两类写删除理由。认证授权、租户隔离和合规判定等关键路径只下沉，先补下层。

各层的时间规则：

- 同一实体的多个时间字段取同一次时钟读数。推进类测试按条数或可控时钟断言，避免按墙钟期限内的完成量断言。
- 时间边界交给假时钟或假计时器，截止前、恰好截止、截止后三点各验一次，不等真实时间。
- 等待有上限并观察目标完成，不用固定睡眠；断言"没发生"前先建立因果屏障（同链路回执、目标初始化完成），建不了的下沉到组件或单元测试。
E2E 默认按文件并发。串行或独占 worker 旁写明改动的全局状态，以及为何无法用自建租户隔离。

## 5. 静态闸门

静态闸门随测试运行，判据见脚本文件头。Windows 用 `py` 代替 `python3`。

```bash
python3 scripts/check-error-codes.py                      # 错误码形态、归属与引用
python3 scripts/check-test-names.py                       # 测试名用英文
python3 scripts/check-test-diagnostics.py                 # 测试诊断消息不含中日韩字符
python3 scripts/check-i18n.py                             # 词条、引用与写死文案
python3 scripts/check-operation-action-i18n.py            # 每个动作码都有句子模板
python3 scripts/check-setting-group-icons.py              # 每个系统设置分组都有能画出来的导航图标
```
选中 E2E 时用 `node frontend/scripts/check-e2e-admission.mjs` 核对每例唯一的合法 `@proves:` 标签及总数上限。`-Fast` 用已有依赖检查，纯文档跳过。PR/MR 审查标签是否符合实际接线。
每个动作码都须有 `operationRecords.actions.<码>` 词条（单向，多余词条不报）；漏配时界面只把那一行显示成裸码（`role.deleted`）。新增动作码时同一提交补中英句子。

后端代码风格（日志模板、命名空间、未使用的 using 等）由 `backend/.editorconfig` 在构建期检查，以 0 警告为准（IDE0001/IDE0002 由 `verify` 的 `backend-format` 核对），确需违反用 `[SuppressMessage]` 写明理由；控制器授权、路由前缀与实体租户归属由三个 `*ConventionTests` 检查，豁免写在测试白名单里并注明理由。

新增闸门须写 `--self-test`。脚本以退出码、结构化字段或稳定标识传递结果。

## 6. 数据与结果

- 测试数据可重复构造，不依赖执行顺序，不使用生产密钥或真实客户数据。
- 会写数据库的测试说明前置条件并清理可变数据。

## 7. 测试环境验收

项目可在 `docs/project/testing.md` 登记实际验收环境、入口、测试账号和测试数据获取方式。截图和日志附在 PR/MR，凭据通过项目约定提供。

跑完一条关键业务流程后核对日志链路，任一条不满足即视为日志链路未就绪：

1. 同一请求（含跨服务调用的两侧）的日志带同一个 traceId；
2. 关键业务操作的入口与出口日志成对，出口带结果与耗时；
3. 关键业务日志带可读的业务键（如单号），不只有 GUID；
4. 后台作业的日志同样带 traceId。
