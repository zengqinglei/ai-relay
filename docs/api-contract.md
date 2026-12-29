# AI Relay 接口对照

基线为 `767e5fe`。接口同源，时间用 UTC ISO 8601，查询时间为左闭右开。列表分页用 `offset`、`limit` 和 `{ totalCount, items }`，枚举传字符串。页面和 Mock 不作为服务端授权依据。

## F1 平台仪表盘

沿用模板的本地会话、权限与个人偏好。仪表盘使用 `App.Dashboard`，下列统计均为 GET。字段类型见 [relay-metrics.dto.ts](../frontend/src/app/features/platform/dtos/relay-metrics.dto.ts)。

| 路径 | 查询 | 返回 |
| --- | --- | --- |
| /api/v1/usage/query/metrics | startTime, endTime | UsageMetricsOutputDto |
| /api/v1/usage/query/trend | startTime, endTime | UsageTrendOutputDto[] |
| /api/v1/usage/query/model-distribution | startTime, endTime | ModelDistributionOutputDto[] |
| /api/v1/usage/query/top-api-keys | startTime, endTime | ApiKeyTrendOutputDto[] |
| /api/v1/account-tokens/metrics | 无 | AccountTokenMetricsOutputDto |
| /api/v1/api-keys/metrics | 无 | SubscriptionMetricsOutputDto |

趋势 `time` 为桶开始时刻。金额单位沿用 1.x 人民币，`percentage`、`averageSuccessRate` 和 `requestsTrend` 按百分数传输。用量明细及聚合的 `totalTokens` 由后端按厂商统一计算。OpenAI 与 Google 原始输入已含缓存读取，Claude 原始输入不含，前端不将缓存与输入重复相加。

## F1 上游账号

管理路径为 `/api/v1/account-tokens`，查看与维护使用下方权限。字段见 [account-token.dto.ts](../frontend/src/app/features/platform/dtos/account-token.dto.ts)。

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

字段参见 [分组](../frontend/src/app/features/platform/dtos/provider-group.dto.ts)、[订阅](../frontend/src/app/features/platform/dtos/subscription.dto.ts)、[用量](../frontend/src/app/features/platform/dtos/usage.dto.ts)。

## 权限与工作区

- App.AccountTokens、App.ProviderGroups、App.ApiKeys 各自授予查看，创建、修改、删除分别追加 .Create、.Update、.Delete。启停和重置归 .Update，模型测试为 App.AccountTokens.Test，授权地址检查账号 .Create 或 .Update。账号和订阅指标允许 App.Dashboard 或对应资源查看权限。用量列表与详情共用 App.UsageRecords。
- 工作区仅要求登录，接口 /api/v1/workspace/api-keys、/api/v1/workspace/api-keys/metrics、/api/v1/workspace/usage-records、/api/v1/workspace/usage/query/* 只返回本人数据。可见分组和聊天沿用 /api/v1/provider-groups/visible 和 /api/v1/chat-sessions。
- 上游凭据永不返回原文，编辑留空不传。操作记录统一使用 target 参数。account-token 动作有 created、updated、deleted、enabled、disabled、reset，api-key 有前五项，provider-group 有前三项。前缀和动作间用点连接。

账号重置状态为 POST /api/v1/account-tokens/{id}/reset-status，删除为 DELETE /api/v1/account-tokens/{id}，均返回 204。账号查询可重复传 providerGroupIds，任一分组匹配即可。Google 项目编号使用 extraProperties.project_id。

## F3 账号授权和测试

- GET /api/v1/account-tokens/oauth-url 传 provider，返回 authUrl、sessionId。按 1.x 将授权码或回调 URL 中的 code 与 sessionId 一并提交账号创建或更新。Antigravity 仅 OAuth，OpenAICompatible 仅 ApiKey。预览只模拟成功状态，不访问厂商。
- GET /api/v1/account-tokens/provider/{provider}/models 可传 accountId，返回 label、value 及可选 category、vendor。白名单为 modelWhites 数组，映射为 modelMapping 对象。关联分组用 providerGroupIds。
- POST /api/v1/account-tokens/{id}/model-test 传 modelId 和 message。SSE data 为 ChatStreamEvent，支持 content、reasoningContent 和 isComplete 或 [DONE] 结束标记。取消订阅中止 HTTP 请求。

账号管理中有 App.ProviderGroups 权限时按 offset、limit 分页读取管理范围分组，用于关联、筛选、名称回显。仅能查看账号的主体使用 /api/v1/provider-groups/visible，无法访问的分组保留原绑定且不回显内部编号。个人订阅和聊天只用 visible。
