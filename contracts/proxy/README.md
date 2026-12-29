# 代理 HTTP 契约

`Cases/*.json` 保存可重放的请求、上游脚本和预期结果。数据均为合成样本。用例记录当前版本的可观察行为，`note` 标明需要留意的兼容性差异。修复这些行为时应单独评审契约变更。

## 执行环境

CI 启动隔离的 PostgreSQL 和 Redis 服务。测试宿主在两个临时回环端口分别启动真实应用和模拟上游，使用随机数据库、账号及凭据。用量记录经过应用原有队列落库。每个用例使用独立分组和 API Key，账号优先级按编号递增。

- `AIRELAY_TEST_POSTGRES_PORT` 指向允许创建和删除临时数据库的本机 PostgreSQL 测试服务。测试使用 `postgres` 角色。
- `AIRELAY_TEST_REDIS_PORT` 仅供 Redis 并发用例使用，须指向隔离的临时 Redis 服务。其余用例运行在无 Redis 配置下。
- GitHub Actions 缺少所需服务配置时测试失败。本套件的产物包括测试结果和独立的性能报告。

换用其他实现时，按下面的约定准备数据、发送 HTTP 请求、从模拟上游读取实际报文，再从用量存储读取终态。可沿用同一批 JSON 文件与 `prices.json`，只需适配宿主启动、账号创建、排队同步信号和用量查询。

## 报文约定

| 字段 | 含义 |
| --- | --- |
| `id` | 套件内唯一的重放名称 |
| `protocol` | 账号类型。见下表，与下游路径分开选择 |
| `keyState` | 默认可用，另支持 `disabled`、`expired` |
| `accountModel` | 账号允许使用的测试模型，默认为 `relay-demo`。计费样本通过模型名选择 `prices.json` 中的合成单价 |
| `checkStreamHealth` | 是否为账号开启流健康检查，默认关闭。仅流式请求启用检查 |
| `modelMapping`、`rateMultiplier` | 账号的模型映射和分组倍率，默认倍率为 1 |
| `request` | 下游请求。默认 POST，`target` 包含路径与原始查询。请求体为 JSON |
| `upstream` | 按先后排列的 HTTP 交互。省略时不应收到上游请求。每项指定从 1 开始的账号编号、目标、请求头和回复。未指定请求体时与下游请求体相同 |
| `headers`、`absentHeaders` | 按不区分大小写的名称核对指定头值和必须缺失的头 |
| `matchSubset` | 允许 JSON 对象包含额外字段。默认逐项核对完整对象，数组始终按序且等长 |
| `reply` | 模拟上游的状态、响应头、JSON 或 UTF-8 文本块。设置 `Content-Encoding` 时按指定格式实际压缩 |
| `expect` | 下游状态码、响应头、响应体或事件块。没有响应体时验证内容为空 |
| `expect.dataEvents` | 对协议转换后带动态字段的 SSE 响应逐项核对 JSON、事件分隔符和 `[DONE]`。不要求上下游一一分块 |
| `expect.usage` | 用量终态、是否流式、模型、下游状态码和尝试明细。默认每个上游响应对应一条尝试，连接拒绝和备用端点用 `attempts` 明确列出 |
| `expect.usage.downstreamTarget` | 指定时核对用量记录中的下游路径与查询，以及每次尝试的上游路径与查询。上下游 URL 和状态描述均不得包含下游凭据 |
| `expect.usage.billing` | 输入、输出、缓存读写、基础费用、最终费用和统计总量。同时核对 API Key 和账号的调用次数、成功次数、Token 和费用 |
| `concurrency` | 并发上限、Redis 和粘性开关，以及在收到首块后用同一凭据发送的 `competitor` 请求 |

| `protocol` | 上游账号 |
| --- | --- |
| `chat` | OpenAI 兼容接口，API Key |
| `responses`、`codex` | OpenAI，分别使用 API Key 和 OAuth |
| `messages`、`messages-oauth` | Claude，分别使用 API Key 和 OAuth |
| `gemini`、`gemini-internal` | Gemini，分别使用 API Key 和 OAuth |
| `antigravity` | Antigravity OAuth |

`$client`、`$invalid` 和 `$account` 在运行时分别替换为下游、无效和对应账号的随机凭据。断言失败只显示字段位置和头名称。`$upstream` 表示与最后一条上游响应相同。`$unix`、`$timestamp`、`$nonempty` 分别匹配正整数时间、能解析的日期时间和非空文本。

## 顺序与故障

- 查询认证参数 `api_key` 按解码后的名字忽略大小写并去除全部重复项，头认证也遵循此规则。`query-key-forwarded` 沿用旧名称以方便版本对照，现要求只转发并记录业务参数，保留原始顺序和转义。
- 完整 JSON 按实际用量字段区分 Responses 和 Chat Completions。非流式请求或关闭流健康检查时，Responses 正文明示失败或取消会保留 HTTP 状态、响应体和已报告的用量，尝试和调用均记为失败。
- 开启流健康检查时，首个有效输出之前收到完整失败 JSON 或 SSE 中的裸 JSON 失败行，会丢弃本次尝试的缓冲内容，按既有策略重试或切换账号。`health-responses-*-switch` 核对最终响应只含成功账号的响应头与事件，费用计入最终账号。
- 流式响应逐块写入并刷新。客户端按期望字节长度读取，确认上一块后才允许上游继续。若 `expect.chunks` 存在，则比较转换后的下游字节。需要聚合为单个 JSON 的调用允许上游先发完全部事件。
- `reply.end` 默认为 `complete`。`upstream-abort` 在客户端读到前缀后中断上游，`client-close` 等待下游关闭后由模拟上游确认请求已取消。超时仅用于避免死锁。
- `refusePrimaryConnection` 使用已绑定但未监听的临时回环端口。Gemini OAuth 的备用域名固定在客户端中，测试的出站处理器凭随机账号标识将其转回模拟上游，用 `backupEndpoint` 区分。其余外部目的地均被拒绝。
- 并发用例保持第一个流打开。非粘性请求在释放首个流之前返回。粘性请求借助等待队列的可见状态同步，再验证上游请求顺序、两次 HTTP 结果和数据库终态。

## 缓存计费

- 响应体和用量记录都保留厂商的输入原值。OpenAI 与 Google 的输入已包含缓存读，账号和 API Key 只累计输入加输出。按输入价计费的未命中数为 `max(0, 输入 - 缓存读)`，命中部分按缓存读价计费。
- 缓存读价缺失或为零时，这两个协议的命中部分按输入价计费。长上下文按原始输入数判断阈值，只对按输入价计费的部分及输出应用对应倍率。分组倍率作用于基础费用合计。
- Claude 输入不包含缓存读，仍分别计费，累计数包含缓存读，不含缓存创建。缓存读价缺失或为零时保留零价。
- `billing.json` 核对单价、倍率和累计数。`adapters.json` 同时核对流式协议转换、非流式聚合和跨账号类型转发后的响应与结算结果。

## 性能数据

独立工作流 `Proxy baseline` 仅支持手动触发。它设置 `AIRELAY_PROXY_BASELINE`，只运行 `StreamingBaselineAsync` 并上传 `proxy-baseline.json`。常规 CI 仅检查直连和代理两条路径能正常读完同一组流式字节。

同一台运行器交替执行直连与转发。并发度分别为 1 和 4，每组预热 3 批，再采集 24 个请求。首块时间从发起 HTTP 请求到读完首个 SSE 块，总耗时到响应结束，包含逐块确认时间。吞吐按请求数除以各批耗时之和计算。每对样本在计时前准备独立账号和报文。报告保留各批原始耗时及最近秩 P50、P95。共享运行器存在波动，只用于同一次运行内的相对比较，不设性能通过阈值。

## 2.0 请求错误与连接边界

原 100 个样本保留。新增的 `request-errors.json` 用 `repetitions` 在同一个账号与订阅上连续重放同一组交互，`followUp` 随后沿用相同身份发送新请求。`expectHealthyAccounts` 在每次请求后检查账号启用状态、限流锁及退避计数。普通的 400、413、422 不重复请求原账号，最多换一个账号，最终保留上游状态码和响应体。

拒绝连接的套接字始终独占绑定且不监听。主动断流的样本使用另一个长期监听的端口，和正常上游隔开连接池。失败时仅输出各次请求的 HTTP 状态、传输异常类型及枚举、用量尝试状态和耗时。CI 在三个独立进程中完整重放，每轮都必须成功。另有顺序用例在真实拒绝连接、上游断流和客户端关闭后立即重放内部协议计费样本。

