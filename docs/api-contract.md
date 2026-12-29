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

管理路径为 `/api/v1/account-tokens`，查看与维护分别使用 `App.AccountTokens`、`App.AccountTokens.Manage`。字段见 [account-token.dto.ts](../frontend/src/app/features/platform/dtos/account-token.dto.ts)。

| 方法 | 相对路径 | 请求 | 返回 |
| --- | --- | --- | --- |
| GET | 集合 | GetAccountTokenPagedInputDto | 分页 AccountTokenOutputDto |
| GET | /{id} | 无 | AccountTokenOutputDto |
| POST | 集合 | CreateAccountTokenInputDto | AccountTokenOutputDto |
| PUT | /{id} | UpdateAccountTokenInputDto | AccountTokenOutputDto |
| PATCH | /{id}/enable 或 /{id}/disable | 空对象 | 204 |

更新不发送未修改的凭据。列表和详情不需要返回任何明文凭据。分组、订阅、用量的查看权限暂定为 `App.ProviderGroups`、`App.ApiKeys`、`App.UsageRecords`，管理动作追加 `.Manage`。
