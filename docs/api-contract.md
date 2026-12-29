# AI Relay 接口对照

基线为 `767e5fe`。接口同源，时间用 UTC ISO 8601，查询时间为左闭右开。列表分页用 `offset`、`limit` 和 `{ totalCount, items }`，普通 JSON 枚举按 WebApiJson 使用小驼峰字符串，如 openAI、openAICompatible、oAuth、apiKey、normal、rateLimited、success 和 workspaceChat。聊天和模型测试的 SSE 使用独立的 JsonOptions.WebApi，保留 Content、System 和 Error。页面和 Mock 不作为服务端授权依据。

## F1 平台仪表盘

沿用模板的本地会话、权限与个人偏好。仪表盘使用 `App.Dashboard`，下列统计均为 GET。字段类型见 [relay-metrics.dto.ts](../frontend/src/app/shared/dtos/relay-metrics.dto.ts)。

| 路径 | 查询 | 返回 |
| --- | --- | --- |
| /api/v1/usage/query/metrics | startTime, endTime | UsageMetricsOutputDto |
| /api/v1/usage/query/trend | startTime, endTime | UsageTrendOutputDto[] |
| /api/v1/usage/query/model-distribution | startTime, endTime | ModelDistributionOutputDto[] |
| /api/v1/usage/query/top-api-keys | startTime, endTime | ApiKeyTrendOutputDto[] |
| /api/v1/account-tokens/metrics | 无 | AccountTokenMetricsOutputDto |
| /api/v1/api-keys/metrics | 无 | SubscriptionMetricsOutputDto |

两种范围的指标均返回上期请求总数 previousRequests。上期为零时较上期显示短横线，缺失字段时沿用 requestsTrend。没有请求时成功率显示短横线。账号健康度按 successfulRequests24h 和 totalRequests24h 计算，避免将全时段平均值误标为最近一天。趋势 `time` 为桶开始时刻。金额单位沿用 1.x 人民币，`percentage`、`averageSuccessRate` 和 `requestsTrend` 按百分数传输。用量明细及聚合的 `totalTokens` 由后端按厂商统一计算。OpenAI 与 Google 原始输入已含缓存读取，Claude 原始输入不含，前端不将缓存与输入重复相加。

## F1 上游账号

管理路径为 `/api/v1/account-tokens`，查看与维护使用下方权限。字段见 [account-token.dto.ts](../frontend/src/app/shared/dtos/account-token.dto.ts)。

| 方法 | 相对路径 | 请求 | 返回 |
| --- | --- | --- | --- |
| GET | 集合 | GetAccountTokenPagedInputDto | 分页 AccountTokenOutputDto |
| GET | /{id} | 无 | AccountTokenOutputDto |
| POST | 集合 | CreateAccountTokenInputDto | AccountTokenOutputDto |
| PUT | /{id} | UpdateAccountTokenInputDto | AccountTokenOutputDto |
| PATCH | /{id}/enable 或 /{id}/disable | 空对象 | 204 |

更新不发送未修改的凭据。列表和详情不需要返回任何明文凭据。分组、订阅、用量的查看权限为 `App.ProviderGroups`、`App.ApiKeys`、`App.UsageRecords`。

## F2 分组、订阅、用量

| 接口 | 输入与返回 |
| --- | --- |
| GET /api/v1/provider-groups | GetProviderGroupsInputDto → 分页 ProviderGroupOutputDto |
| GET /api/v1/provider-groups/visible | 当前可选 ProviderGroupOutputDto[] |
| POST /api/v1/provider-groups，PUT 或 DELETE /api/v1/provider-groups/{id} | CreateProviderGroupInputDto 或 UpdateProviderGroupInputDto → ProviderGroupOutputDto，删除为 204 |
| GET /api/v1/api-keys，GET /api/v1/api-keys/{id} | GetSubscriptionsInputDto → 分页 ApiKeyOutputDto，按 id 返回单条 |
| POST /api/v1/api-keys，PUT 或 DELETE /api/v1/api-keys/{id} | CreateApiKeyInputDto 或 UpdateApiKeyInputDto → ApiKeyOutputDto，删除为 204 |
| PATCH /api/v1/api-keys/{id}/enable 或 /disable | 启用可带 expiresAt，禁用空对象，返回 204 |
| GET /api/v1/usage-records | UsageRecordPagedInputDto → 分页 UsageRecordOutputDto，含 totalTokens |
| GET /api/v1/usage-records/{id}/detail | UsageRecordDetailOutputDto，含 attempts |

分组未指定用户时公开，选择用户沿用模板用户列表。订阅分组按选择顺序传 priority，首项为 1。订阅列表省略 secret，只有获得权限时详情可返回。用量详情中请求和响应载荷须在服务端脱敏。工作区使用下方独立路径，服务端按当前主体校验对象权限。

字段参见 [分组](../frontend/src/app/shared/dtos/provider-group.dto.ts)、[订阅](../frontend/src/app/shared/dtos/subscription.dto.ts)、[用量](../frontend/src/app/shared/dtos/usage.dto.ts)。

## 权限与工作区

- App.AccountTokens、App.ProviderGroups、App.ApiKeys 各自授予查看，创建、修改、删除分别追加 .Create、.Update、.Delete。启停和重置归 .Update，模型测试为 App.AccountTokens.Test，授权地址检查账号 .Create 或 .Update。账号和订阅指标允许 App.Dashboard 或对应资源查看权限。用量列表与详情共用 App.UsageRecords。
- 工作区仅要求登录，接口 /api/v1/workspace/api-keys、/api/v1/workspace/api-keys/metrics、/api/v1/workspace/usage-records、/api/v1/workspace/usage/query/* 只返回本人数据。可见分组和聊天沿用 /api/v1/provider-groups/visible 和 /api/v1/chat-sessions。
- 上游凭据永不返回原文，编辑留空不传。操作记录统一使用 target 参数。account-token 动作有 created、updated、deleted、enabled、disabled、reset，api-key 有前五项，provider-group 有前三项。前缀和动作间用点连接。

账号重置状态为 POST /api/v1/account-tokens/{id}/reset-status，删除为 DELETE /api/v1/account-tokens/{id}，均返回 204。账号查询可重复传 providerGroupIds，任一分组匹配即可。Google 项目编号使用 extraProperties.project_id。

## F3 账号授权和测试

- GET /api/v1/account-tokens/oauth-url 新建仅传 provider，需要 App.AccountTokens.Create。重新授权还须传目标 accountId，需要 App.AccountTokens.Update。返回 authUrl、sessionId。会话绑定当前用户、厂商和用途，有效 30 分钟，领取后无论成功与否均失效。过期、重复或上下文不符返回 HTTP 400 和 Relay:InvalidRequest，保留其他输入并重新获取授权。按 1.x 将授权码或回调 URL 中的 code 与 sessionId 一并提交账号创建或更新。Antigravity 仅 OAuth，OpenAICompatible 仅 ApiKey。预览只模拟成功状态，不访问厂商。
- GET /api/v1/account-tokens/provider/{provider}/models 可传 accountId，返回 label、value 及可选 category、vendor。白名单为 modelWhites 数组，映射为 modelMapping 对象。关联分组用 providerGroupIds。
- POST /api/v1/account-tokens/{id}/model-test 传 modelId 和 message。SSE data 为 ChatStreamEvent，支持 content、reasoningContent 和 isComplete 或 [DONE] 结束标记。取消订阅中止 HTTP 请求。

账号管理中有 App.ProviderGroups 权限时按 offset、limit 分页读取管理范围分组，用于关联、筛选、名称回显。仅能查看账号的主体使用 /api/v1/provider-groups/visible，无法访问的分组保留原绑定且不回显内部编号。个人订阅和聊天只用 visible。

## F4 个人工作区

- 工作区登录后可用，无平台权限要求。GET /api/v1/workspace/usage/query/metrics、trend 和 model-distribution 沿用 F1 时间查询和 DTO，含服务端计算的 totalTokens。最近八条记录来自本人用量列表，按 creationTime desc 排序。GET /api/v1/workspace/api-keys/metrics 只统计本人订阅。
- /api/v1/workspace/api-keys 和 /api/v1/workspace/usage-records 的相对路径、方法、分页、详情、输入输出遵循 F2，个人用量字段按下方白名单收窄，由服务端从登录态确认所有者，禁止指定用户或越权读取别人的记录。订阅可用分组由 GET /api/v1/provider-groups/visible 提供。
- /api/v1/chat-sessions 下 GET 集合及单条、POST 创建、PUT /{id} 改名或配置分组和模型、DELETE /{id} 返回 204。GET /model-options 接受可选 providerGroupId。GET /{id}/messages 接受 cursorMessageId、limit，返回按时间正序的分页消息。POST /{id}/messages 发送 content，返回 F3 格式的 SSE。字段见 [聊天 DTO](../frontend/src/app/features/workspace/dtos/chat-session.dto.ts)。接口以当前用户隔离会话，跨用户按未找到处理。

- 聊天消息必须有文本，允许同时发送 attachments 数组，每项包含 mimeType 和纯 Base64 data。图片支持 PNG、JPEG、WebP 和 GIF。接收 SSE 的 inlineData 时渲染内联图片或同源路径。停止生成或切换会话时取消当前请求，异常与无结束标记的断线均保留已有内容，用户确认重新发送才发第二次请求。
- 授权地址沿用 1.x 的 30 分钟一次性会话。重新授权失败后重新取地址，不能复用原会话。浏览器展示状态不替代服务端过期和归属校验。

### 工作区用量与聊天错误

- 工作区列表按 WorkspaceUsageRecordOutputDto 投影，只查本人。保留 id、creationTime、source、apiKeyName、sessionId、provider、providerGroupName、downModelId、upModelId、downRequestUrl、downRequestMethod、isStreaming、downUserAgent、downClientIp、inputTokens、outputTokens、cacheReadTokens、cacheCreationTokens、totalTokens、finalCost、status、durationMs、attemptCount、upStatusCode、downStatusCode、已脱敏的 statusDescription，不返回 userId、username 和 email。关键字不匹配账号名，不传 authMethod。
- GET /api/v1/workspace/usage-records/{id}/detail 按 WorkspaceUsageRecordDetailOutputDto 返回 usageRecordId、totalTokens、source、apiKeyName、downRequestUrl、downRequestHeaders、downRequestBody、downResponseBody 和 attempts。保留本人的下游请求与响应，代理内部错误脱敏。尝试仅返回 attemptNumber、provider、upModelId、upStatusCode、durationMs、status、startTime、endTime 和脱敏的 statusDescription。管理范围沿用 F2，可查账号、认证方式、上游地址及经过脱敏的请求和响应。
- 工作区 SSE 的 Error 事件支持可选 code。只有 Relay:InvalidRequest 的 content 按纯文本展示，允许编辑消息或直接重发。Relay:Unavailable、未知或缺失 code 使用本地化的服务暂不可用提示，保留重发入口。模型测试独立展示管理员可见的错误正文。联调分别验证 400 后同一账号仍可用，以及 503 在 Retry-After 到期后自动恢复。

## F5 公开页面与身份管理

首页的协议示例只切换展示，不发请求。登录、注册、找回及个人资料沿用模板的同源 Cookie 会话与策略，不在浏览器保存上游凭据。对应 [身份 DTO](../frontend/src/app/features/account/dtos/account.dto.ts) 和 [身份服务](../frontend/src/app/features/account/services/account-service.ts)。

| 页面 | 接口与范围 |
| --- | --- |
| 注册与找回 | GET /api/v1/auth/captcha，POST /api/v1/auth/send-email-code、/api/v1/auth/register、/api/v1/auth/password-reset/send-code、/api/v1/auth/password-reset |
| 个人资料与安全 | GET、PUT /api/v1/auth/me，PUT /api/v1/auth/me/avatar，POST /api/v1/auth/me/email-verification、/api/v1/auth/me/email-verification/confirm、/api/v1/auth/change-password |
| 开放应用 | /api/v1/open-applications 及其子路径 /scopes、/service-clients、/service-apis，见 [开放应用 DTO](../frontend/src/app/features/platform/dtos/open-application.dto.ts) |
| 用户、角色 | /api/v1/users、/api/v1/roles、/api/v1/permissions，见 [用户 DTO](../frontend/src/app/features/platform/dtos/user-management.dto.ts) 与 [角色 DTO](../frontend/src/app/features/platform/dtos/role.dto.ts) |
| 操作记录与设置 | /api/v1/operation-records、/api/v1/settings，见 [记录 DTO](../frontend/src/app/features/platform/dtos/operation-record.dto.ts) 与 [设置服务](../frontend/src/app/core/settings/setting-service.ts) |

开放应用按模板固定隐式同意（implicit），不展示或传递 consentType。1.x 签发流程没有同意页，旧设置不影响授权结果。用户角色过滤使用可重复的 roles 参数，写入传 roleIds。

以上是控制台使用的管理接口。对外 /connect/* 协议与代理接口仍按 1.x 契约验收，不由演示页面替代。

## F6 跨页面验收

- 匿名入口从 GET /api/v1/auth/security-config 读取注册与找回策略。登录后的语言、主题等偏好由 PATCH /api/v1/auth/me/preferences 保存，字段见 [个人偏好 DTO](../frontend/src/app/shared/dtos/account-preferences.dto.ts)。个人安全设置通过 [账号服务](../frontend/src/app/features/account/services/account-service.ts) 调用 /api/v1/auth/me/two-factor 及其子路径。
- 登录统计使用 GET /api/v1/platform/statistics，见 [平台统计 DTO](../frontend/src/app/features/platform/dtos/platform-statistics.dto.ts)。当前主体授权由 GET /api/v1/permissions/current 提供。无管理权限时界面隐藏操作，深链显示无权限页，接口仍须在服务端鉴权。
- 列表成功但无数据时返回 items 为空数组、totalCount 为 0。失败保持 HTTP 错误状态，列表可单独重试。预览仅在模拟服务里构造失败，不增加业务参数。

## F7 正式构建联调

| 对照范围 | 实际请求和响应 |
| --- | --- |
| 枚举 | 修正 Mock 中的厂商、授权方式、限流范围、账号状态、路由协议、用量状态和来源，同时调整页面筛选、编辑及词条。 |
| 账号、分组 | GET /api/v1/provider-groups 的 provider 只匹配至少有一个该厂商账号的分组，可选 lastModificationTime 表示最后修改时间。OAuth 重新授权携带 accountId，列表和编辑不依赖 fullToken。 |
| 订阅 | bindings 项包含 apiKeyId 与 providerGroupId。创建结果可带 secret，模拟环境不签发或保存真实凭据。工作区通过独立路径隔离数据，平台可指定 onlyCurrentUser。 |
| 用量 | 两个范围的 usage-records 支持 source 和 sessionId 精确筛选。工作区只查当前用户，即使会话标识相同也不能跨用户。详情包含 totalTokens、source 和可空的 apiKeyName。趋势及订阅趋势的每个桶使用服务端 totalTokens。 |
| 聊天 | GET 消息的 limit 从分页基类继承。流式请求保留原始会话 ID 和图片附件，停止时取消连接。 |
| 会话、用户、开放应用 | 同源登录、用户与角色、授权码及个人资料沿用 F5 和 F6 的模板契约。浏览器检查使用临时数据库和测试专用的本地上游。 |

[浏览器联调脚本](../scripts/production-browser.mjs) 通过正式环境 URL 验证中英文与桌面、手机宽度。计费基线取自 [四种协议的请求与返回](../contracts/proxy/Cases/billing.json) 及 [独立测试价目](../contracts/proxy/prices.json)，不依赖外部模型或实时价格。

## 2.0 候选版本页面清单

下表为正式构建的同源路径。预览在 /ai-relay/ 下使用哈希路由，登录入口为 /ai-relay/#/auth/login。部分入口受注册策略、登录状态或管理权限控制。

| 区域 | 页面与路径 |
| --- | --- |
| 公开入口 | 首页 `/`，旧入口 `/landing` 回到首页。登录、注册和找回在 `/auth/login`、`/auth/register`、`/auth/forgot-password`。 |
| 身份验证 | `/auth/` 下的 two-factor、two-factor-setup、step-up、external-callback/:provider、logout-confirm、login-expired 和 logout-expired。无权限页为 `/forbidden`。 |
| 平台业务 | `/platform` 仪表盘，子页 accounts（账号、授权、模型测试）、groups（分组）、subscriptions（订阅和 API Key）、usage（用量及详情）。 |
| 平台管理 | `/platform/` 下的 open-applications、users、roles、operation-records、sign-ins、settings 及各设置分组，分别管理开放应用、用户、角色、操作记录、登录统计和系统设置。 |
| 工作区 | `/workspace/` 下的 dashboard、chat、subscriptions 和 usage，分别提供个人仪表盘、聊天、我的订阅和用量日志。个人资料、安全和偏好位于 `/workspace/settings/` 下的 profile、security 和 preferences。 |

### 与 1.x 的差异

- 自定义上游返回 400、413、422 时，先按厂商专用规则处理签名、配额与限流。普通请求错误不触发共享账号熔断。每个候选账号仅尝试一次，允许再换一个账号。最终仍被拒绝时，代理返回最后一次上游状态和错误体。
- 工作区用量改用字段白名单。前文列出了列表、详情与每次尝试的可见字段。管理端仍能查看脱敏后的上游诊断。客户端应使用服务端的 totalTokens，避免把已包含缓存命中的输入再次累加。
- 聊天的请求错误可编辑后提交，也可直接重发。仅公开允许的错误文本。服务暂时不可用时提示稍后重试，不向个人用户显示账号、上游地址或内部异常。
- 熔断时长向上取整并限制在 5 到 216000 秒之间。缓存、账号和模型状态、事件共用同一截止时间。联调使用 3 秒 Retry-After，观察账号从限流恢复正常后立即重发。
- 开放应用移除 consentType，沿用模板的隐式同意行为。外部客户端仍可通过授权码和 PKCE 登录。前文给出了分页、枚举、语言偏好和个人访问范围的约定。

### 已知限制

- 历史 [bill-internal-json 返回 503 的运行](https://github.com/zengqinglei/ai-relay/actions/runs/52451511158) 缺少逐次诊断，原因未确认。后续的独立重放和连接复用检查不能反推当时的原因。
- 不配置 Redis 时，账号并发上限不生效。需要限制并发的环境应配置 Redis。
- Antigravity 经 `/v1/messages` 返回的用量仍需真实上游验证。联调使用受控模拟上游，未连接真实 AI 厂商或外部第三方登录。开放应用的本地授权码验证不覆盖第三方身份提供商。
- 预览只使用演示数据。正式镜像与升级步骤见[部署和回退说明](operations/runbooks/relay-v2.md)。
