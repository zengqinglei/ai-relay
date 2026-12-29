# 代理后端决定记录

## 代理与存储

- 代理路径只接受 API Key 认证。来源保护仍覆盖会话管理接口。代理响应由厂商协议处理器写出，应用的状态页和静态资源压缩仅作用于各自的路径。
- 2.0 调整 1.x 对自定义 BaseUrl 的请求错误处理。厂商的签名降级、配额、限流等专用判断优先。其余 400、413、422 来自请求本身，不能把其他用户的共享上游计入熔断或退避。同一账号只发一次，允许换一个账号。没有其他候选或第二次仍被拒绝时，返回最后的上游状态码与错误体。
- 沿用 1.x 调度锁的向上取整和 5 至 216000 秒边界。失败处理只计算一次生效时长，账号和模型的缓存、持久化状态、说明及账号熔断事件共享相同起点和时长，消除状态提前或滞后于调度的时间差。0 秒与 3 秒均等待真实到期，超上限场景先核对 60 小时的真实记录，再等量移动缓存与持久化时间以验证最后一秒和恢复后的首笔计费。
- 跨请求用量事件按先后顺序写入单读者队列，关闭时等待消费完成。进程崩溃时内存中尚未处理的事件可能丢失。
- 业务表使用业务库的 airelay schema，先原样移动，再将账号的两列凭据扩容为 text。实体审计、软删除和仓储使用 Leistd 的约定。计费累计使用 PostgreSQL 原子更新，避免覆盖并发修改。
- API Key 查找沿用原密钥与哈希。上游 OAuth 的 Google 客户端机密由部署注入 ProviderOAuth__GeminiSecret 和 ProviderOAuth__AntigravitySecret。上游 HTTPS 连接使用系统信任链，内部签发的证书须配置受信任的 CA。

## 契约连接复用

[506063b 运行](https://github.com/zengqinglei/ai-relay/actions/runs/52451511158)中 bill-internal-json 耗时约 6 秒，返回 503。原日志没有上游各次状态和异常类型，**原因未确认**。拒绝连接样本一直绑定不监听的独立端口，直到整个夹具销毁才释放。模拟上游同样在整个夹具内存活，代理样本处于同一个串行测试集合。已排除测试主动提前释放端口和样本并发关闭该宿主，不能据耗时断定发生了连接拒绝。

普通断流样本与计费样本按监听端口分隔。另用独立夹具强制复用同一个客户端、上游端口与 HTTP 处理管线。提前准备数据，在上游中断与客户端关闭后直接发送内部协议计费请求，每类 20 次。断言计费请求只触达上游一次且金额和用量正确。失败时记录各次 HTTP 状态、传输异常类型与套接字错误枚举、实际接收数和用量尝试状态，不记录请求内容、头值、URL 或异常消息。CI 逐轮重放，不用失败重试替代稳定性验证。

[47701cb 的第二轮回放](https://github.com/zengqinglei/ai-relay/actions/runs/52455465853/job/162271490054)另观察到计费成功且只有一次用量尝试，模拟上游收到两次请求，依次返回 200、400。该日志没有记录路径，无法由此认定发生了传输重试。Leistd [周期任务调度器](https://github.com/zengqinglei/leistd-net/blob/v2.1.0-beta.284/framework/components/background-jobs/Leistd.BackgroundJobs.InProcess/Recurring/RecurringJobScheduler.cs)对首次执行加入随机延迟，周期 5 分钟的配额任务可在启动后 30 秒内访问同一 Gemini 账号，消耗只有一份应答的测试脚本。代理夹具通过 BackgroundJobOptions.DisabledJobs 仅停用 relay.accounts.quota 的定时触发。单独的 QuotaTrafficTests 在同一地址显式调用实际配额服务，检查计费及配额路径和各自的响应。生产调度与连接池配置不变，同池断流测试仍统计该脚本收到的全部请求，不按路径排除任何流量。

## 资源访问与用量

- 根据权限目录和 [接口对照](../api-contract.md) 对平台操作分别授权。只有明确标注平台范围且有权限的动作可跨用户查询。工作区从当前身份取用户标识，即使调用者是管理员也只查本人数据。可见分组接口隐藏成员清单，聊天按当前分组和模型授权校验，不缓存用户的授权结果。
- 分组按 provider 筛选时只匹配有未删除账号的关联。用量按原有 SessionId 索引精确匹配，工作区同时按当前用户过滤。
- 上游客户端配置由整个部署共享。使用 IOptionsMonitor 获取最新配置，启动时仅针对已有对应 OAuth 账号的厂商告警。授权与刷新前检查必要配置，漏配及厂商拒绝客户端时返回 HTTP 503。账号状态和调度失败计数保持不变，修正配置生效后可立即重试。
- 厂商授权按发起用户、厂商及新建或指定账号隔离。获取地址与领取时按用途校验创建或修改权限。沿用模板 PasskeyCeremonyStore 的缓存、时钟和分布式锁，在调用厂商之前取出并删除本次会话。有效期为 30 分钟，交换失败也必须重新获取地址。
- 按模板的操作记录组件记录账号、订阅与分组变更，目标只写资源标识。账号编辑时保留没有重新提交的凭据，读取账号只提供尾号和公开属性。用量详情排除认证头，对结构化载荷的敏感字段做遮盖。
- 平台与工作区用同一用户范围统计当前周期和上一等长周期。直接返回已有趋势计算的 previousRequests，让调用方区分无基数与翻倍两种情况，保留 requestsTrend 原口径。
- 1.x 的工作区和管理端共用用量明细。2.0 按端点范围返回独立的工作区字段清单。保留本人请求、合规的最终响应、分组、模型、状态码与用量，排除账号名、认证方式、上游地址及请求响应。工作区不按账号名检索，不按认证方式筛选。管理员进入工作区同样受限。
- 工作区聊天错误事件在 code 中给出 Relay:InvalidRequest 或 Relay:Unavailable。只允许向用户显示 400、413、422 的公开结构化消息，最多 500 字符。HTML、非文本和内部异常改用本地化通用提示。失败的助手消息不写入历史。管理端模型测试及诊断保留原范围。
- 用量的 totalTokens 在列表、详情和仪表盘统一按最终尝试的厂商计算。输入加输出后，Claude 另加缓存读取量。OpenAI 与 Google 的输入已经包含缓存读取量。缓存写入沿用单独的计费项。
- 以运行时端点清单为授权检查依据，匿名例外逐项枚举。测试对每个管理动作分别以匿名和普通用户发起请求，验证状态码和业务行版本。针对工作区另测跨用户读取、修改、消息发送及只读查询。

## 身份衔接

- 通过模板的密码验证结果触发透明升级。旧格式只有在验证成功后才切换，未登录用户保留原验证值。
- 使用 OpenIddict 内置服务目录承载 s2s。外部服务令牌 sub 取原客户端标识，服务器验签后用受保护的授权类型声明区分本地机器主体。通过与用户标识相同的客户端标识验证隔离。
- 原开放应用保留 consentType，授权流程沿用模板的 implicit。对接方继续使用同一公开地址及 issuer。userinfo 的 GET、POST 均覆盖姓名、用户名、邮箱、邮箱验证状态及角色数组。

## 1.x 数据升级决定记录

逐标签核对了 v1.11.0 至 v1.13.2 的 15 个版本。v1.11.0 至 v1.11.2 的终点为 AddOpenIddictOAuthServer，其后各版为 AddUserIsSuperAdmin。DbMigrator 核对完整迁移序列，前者在同一事务补布尔列和 10.0.7 迁移记录。仅在没有有效超级管理员时，按 DefaultAdmin__Username 匹配原用户，匹配不到立即退出。保留旧身份表和成员关系，Admin 角色按宿主权限目录完整授予，其他角色无平台授权。外部提供商名转小写，用户标识与客户端密钥哈希保留。

- 预演 `--upgrade-v1` 在 PostgreSQL 只读事务核对每张表的数量、列类型、冲突行、管理员和 API Key 来源。用量表读取统计估算，避免停机前扫描大表。输出只含汇总、分类和冲突行标识。
- 正式执行 `--upgrade-v1 --apply --backup-confirmed` 前停所有写入并备份。对 14 张业务表、6 张身份与 OpenIddict 表、权限表和迁移历史共 22 张表申请 ACCESS EXCLUSIVE NOWAIT，冲突立即退出。锁持有至提交，期间这些表的读写均阻塞。根据 [PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html) 用 SET SCHEMA 移动表与索引。只移除历史迁移为补充已有行设置、且当前模型未声明的列默认值。已有数据不变。主事务不扫描用量详情，耗时主要取决于身份、API Key 和账号数量。
- 在已有 PostgreSQL 事务内调用 [EF 的显式事务迁移方式](https://learn.microsoft.com/ef/core/what-is-new/ef-core-9.0/breaking-changes#exception-is-thrown-when-applying-migrations-in-an-explicit-transaction)。互斥由升级锁承担。先用两个 IHistoryRepository 建立历史表，再由 EF 逐项迁移。[NpgsqlMigrator](https://github.com/npgsql/efcore.pg/blob/v10.0.0/src/EFCore.PG/Migrations/Internal/NpgsqlMigrator.cs#L93-L96) 会在基类建立历史表之前查询它，缺表会使外部事务失效。管理权限与业务数据均随外层事务提交。
- 指定新的 Encryption__Key。旧密钥可由 Encryption__PreviousKey 或 ENCRYPTION_KEY 传入。只有一个变量时用作目标密钥。仅在已确认存在旧回退密钥数据时显式提供 Encryption__IncludeFallbackKey=true。按原算法解密并校验每条记录及软删除行，轮换只改两列，随后从数据库重新验证。任何一条失败则整体回滚。
- 上游账号沿用部署托管的 Encryption__Key，使用 .NET [HKDF](https://learn.microsoft.com/dotnet/api/system.security.cryptography.hkdf) 按用途派生独立密钥，用 [AES-GCM](https://learn.microsoft.com/dotnet/api/system.security.cryptography.aesgcm) 为每次写入生成随机 nonce 并认证字段名。单独的 EF 迁移将两列扩容为 text，保证原最大长度内容也可加密保存。按 [EF Core 模型缓存说明](https://learn.microsoft.com/en-us/ef/core/modeling/dynamic-model) 将配置实例纳入模型缓存键。换密钥时使用 `--rotate-api-keys`，确认备份后追加 `--apply --backup-confirmed`，订阅与账号在一个事务内轮换。两步验证等模板功能继续使用 Data Protection。旧密钥与密钥环均需随备份保管。
- 升级提交后运行 `--clean-usage-headers --apply --backup-confirmed`。新写入与接口返回始终过滤敏感头。历史详情按主键每批最多 500 条独立提交，仅更新有变化的字段，允许在线重跑。预演省略两个写入开关，报告待处理数量。扫描时间随非空详情数量增长，写入量随受影响行增长，独立于升级停机时间。

## 部署和发版

- 按原 Compose 服务名、PostgreSQL 主版本和数据目录沿用原卷，升级时指定现有的外部卷名。单独覆盖文件给新安装选择 PostgreSQL 18。步骤与配置映射见[安装与停机升级](../operations/runbooks/relay-v2.md)。
- API 和 DbMigrator 共用非 root 镜像，写入集中在持久卷和临时目录。数据库分别用运行账号与迁移账号。升级后主动重新授权，旧会话、授权及令牌记录保留在原库，旧刷新令牌返回 `invalid_grant`。
- 按 [ASP.NET Core 单跳转发](https://learn.microsoft.com/aspnet/core/host-and-deploy/proxy-load-balancer?view=aspnetcore-10.0)及 [Compose IPAM](https://docs.docker.com/reference/compose-file/networks/#ipam) 固定网络与网关。可信来源仅增加宿主机网关或另行指定的反代 IP。Nginx 覆盖客户端传来的转发头，非可信对端的诊断只记录连接地址。
- 旧版官方 Compose 保持原镜像，直接替换时启动检查会指向升级手册。按版本读取发布说明，默认保留 latest 标签，只有显式选择 update_latest 才会移动它。
- 发版只允许 main 手动启动。先校验 VERSION 是尚未发布的稳定版本，完整验证和镜像冒烟均成功后才使用已验证的同一镜像发布。分支验证只构建运行器本地镜像。

