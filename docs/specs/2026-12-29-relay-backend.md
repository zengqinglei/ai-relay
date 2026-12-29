# AI Relay 后端迁移
状态：已实现 · 风险档：高 · 关联：feature/2.0-backend

## 1. 需求

1. 给定 contracts/proxy 下的所有合成报文，向实际宿主发送请求时，代理的请求、响应、断流、并发与用量终态须逐项符合原样本。由 ProxyContracts 和 UsageConcurrencyTests 验收。
2. 给定带权限和不带权限的用户，调用管理接口时，应限制可见范围并记录变更。由管理接口集成测试验收。
3. 给定旧账号和客户端，登录或换取令牌后，原身份、授权与用户信息应保持可用。由身份与升级测试验收。
4. 给定 v1.11.0 至 v1.13.2 的完整已知迁移序列，预演时不写入，确认备份后升级，失败应整体回滚。用镜像冒烟验证空库、两种历史终点及恢复。

## 2. 方案

保留 767e5fe 的路由选择、流协议处理与结算规则。新宿主负责接入框架仓储、事件、锁、映射和认证。旧业务表按原物理布局移动，单独迁移两列账号凭据以容纳加密长度。身份数据按新模型转换。停机升级，回退使用升级前备份。

## 3. 计划

先在 PostgreSQL 和 Redis 上重放契约，再按管理、身份、迁移、交付顺序验证各入口。仅在 Actions 生成和验证迁移。发布只准备工作流。

## 4. 结果

### 实现与验证

| 批次 | 主要提交 | 证据 |
| --- | --- | --- |
| B1 代理 | 75a2418、b084529、6909a86、68f8486、a419de4、2b0fa09、06f3cd1 | [业务表迁移](https://github.com/zengqinglei/ai-relay/actions/runs/52434347651)，[完整验证](https://github.com/zengqinglei/ai-relay/actions/runs/52439061247)。100/100 个代理样本通过，未修改原有期望值。 |
| B2 管理 | 06f3cd1、14a0412、beb527f、2790d28、332fd6d、e793502、d7ce450、f6e0fc8、9058616、1b917a5、24ac65e、9638bed、cae2774、173f749、77fdced | [完整验证](https://github.com/zengqinglei/ai-relay/actions/runs/52439061247)，[分组、工作区和授权会话复验](https://github.com/zengqinglei/ai-relay/actions/runs/52447749874) |
| B3 身份 | 711e42c、128bc7c、1c9fd24、9c45328 | [服务主体、用户和过期授权会话](https://github.com/zengqinglei/ai-relay/actions/runs/52443040438) |
| B4 升级 | 5193178、ba3b2d8、897f410、9c45328、fa57b50、a80ce95、55332a6、5c7e2da、1b200ba | [凭据列迁移](https://github.com/zengqinglei/ai-relay/actions/runs/52441964709)，[双终点升级与轮换](https://github.com/zengqinglei/ai-relay/actions/runs/52446377770) |
| B5 部署 | 27b480f、cc74b5a、c7b032a、b9e9c89、e21ab35、506063b、9e7982d、5537429 | [镜像验证](https://github.com/zengqinglei/ai-relay/actions/runs/52446377723)，[安装、升级和退回手册](../operations/runbooks/relay-v2.md) |

B4 与 B5 在 5537429 的[完整 CI](https://github.com/zengqinglei/ai-relay/actions/runs/52452649880)和[同版镜像演练](https://github.com/zengqinglei/ai-relay/actions/runs/52452649976)通过。镜像演练包括宿主机与容器网络两种 TLS 反向代理、旧 Compose 启动保护、双版本备份恢复。

[完整验证](https://github.com/zengqinglei/ai-relay/actions/runs/52445309011)包含两个 PostgreSQL 迁移终点，后续[专项复验](https://github.com/zengqinglei/ai-relay/actions/runs/52447749874)另含内存与双实例 Redis 并发领取。[列表与会话筛选验证](https://github.com/zengqinglei/ai-relay/actions/runs/52448815208)另覆盖分组厂商及工作区会话隔离，[镜像测试](https://github.com/zengqinglei/ai-relay/actions/runs/52448815192)与该验证使用同一提交。完整 CI 保留全部用例。两份 EF 迁移均由本分支的临时 Actions 工作流生成，产物提交后移除生成工作流。运行条件与算法依据见[决定记录](../project/relay-backend.md)。管理字段和访问权限以[接口约定](../api-contract.md)为准。

### 后续联调与专项验证

- b2ea820、733902c、5bf7849、47701cb、7d345ec 增加请求错误和工作区数据范围验证、断流后同池计费、熔断恢复及独立配额请求。每轮覆盖原有 100 份契约、新增 6 份、流式基线、固定顺序回放、同池回放、6 个恢复场景和独立配额查询。每组同池回放含上游中断和客户端关闭各 20 次，紧接原计费样本。保留所有原有断言和期望值。历史偶发 503 的确切原因仍未确认，见[连接复用记录](../project/relay-backend.md#契约连接复用)。
- 3a843d9 增加手动规模场景。[47701cb 镜像演练](https://github.com/zengqinglei/ai-relay/actions/runs/52455465835)验证四张大表各 50 万行以及 100 万条详情的过滤结果。耗时和磁盘变化见[升级手册](../operations/runbooks/relay-v2.md#停机与磁盘开销参考)。完成测量后移除分支专用的临时触发条件。

### 升级和退回验证

- [独立诊断](https://github.com/zengqinglei/ai-relay/actions/runs/52445309112)在首段业务库合并迁移脚本复现 42601。正式执行器改用 EF 迁移并由外层事务持有全部锁。LegacyUpgradeTests 用真实 PostgreSQL 的两个独立数据库分别跑两种迁移终点，验证预演、写入中途出错、整体回滚和重试。
- 新镜像在 PostgreSQL 18 空库部署，代理请求经本地模拟上游完成并结算。两个旧镜像分别在 PostgreSQL 15 造数，原配置密钥、历史回退密钥和混合来源均升级成功。普通迁移拒绝旧库。只读预演前后比较逻辑备份，写入冲突时停止，模拟账号写入失败后确认备份一致。
- 验证原 API Key、账号、用量、密码、第三方绑定、管理权限、低权限数据库账号及 OAuth 客户端。1.11.0 的开放应用表没有对应的创建接口，合成客户端由另一个隔离库中的 1.13.2 生成，旧库直接升级。1.13.2 的原刷新令牌返回 invalid_grant，重新授权经同源请求缓存回到原回调页。对照空库检查升级后全部表的列、默认值、索引和约束，恢复备份并用各自原版镜像验证原 API Key。

### 与 1.x 的差异

- 账号和模型统一按调度锁的有效时长计算恢复时间。Retry-After 向上取整后最短 5 秒、最长 216000 秒，原先持久化状态和调度锁可能使用不同的时长。
- 自定义上游判断请求本身有误时，400、413、422 最多补偿切换一次，保留错误体，不影响共享账号状态。原有 100 个样本期望不变，另加 6 个请求错误样本。工作区按字段清单返回用量，聊天错误带公开 code，隐藏内部诊断。
- 管理分页、枚举、操作记录和授权目录沿用新模板，工作区按登录用户隔离。其他角色和个人的旧授权在预演中列出，升级后需按目录重新授予。账号编辑不回传原凭据，订阅密钥仅限获准的详情请求。厂商重新授权取地址时传 accountId，会话按用户、厂商和用途隔离。分组支持按 provider 筛选。用量接口新增 totalTokens、previousRequests 与 sessionId 精确查询。
- 使用 PostgreSQL 持久化。原身份表保留，业务表迁入 airelay。首次验证成功后升级用户密码哈希，外部登录保留绑定，旧令牌与会话需要重新获取。开放应用保留原密钥哈希。
- 配置中必须提供部署专用密钥。缺少密钥时启动失败，原先测试自动回退的单元测试改为验证拒绝启动。仅迁移时允许显式启用历史来源。上游账号访问和刷新凭据加密存储，超长密文由 text 列容纳。历史详情按批次在线清理，请求头读写立即过滤。
- Google 上游授权的客户端机密由环境提供。缺少配置时告警并停止授权与刷新，账号状态不变。出站 TLS 使用系统信任链。镜像同时携带迁移程序，PG15 使用原卷，PG18 独立安装。发布版本由 VERSION 明确指定。旧版默认的公网 HTTP 端口改为回环端口，须配置 HTTPS 反向代理与可信上一跳。发布说明跟随仓库中的版本文件，latest 默认不变。

### 验证范围

真实旧镜像、隔离数据库和合成账号用于 Actions 验证。未接入生产数据、真实第三方登录或计费用的厂商端点。两个历史终点之外的中间版本仅对照迁移链。未执行正式发布。合成规模演练不代表实际生产容量或停机时长。
