# AI Relay 2.0 安装与停机升级

## 先确定数据库和镜像

从仓库根目录运行。Compose 使用 2.24.4 或以上版本，以支持 [覆盖卷配置](https://docs.docker.com/reference/compose-file/merge/)。镜像由 API 和迁移程序共用，UID 1654，程序目录只读，`/data` 保存运行时文件。生产环境将 `BACKEND_IMAGE` 固定到已验收的镜像摘要。以下命令中的环境文件应保存在受限目录，勿提交或打印配置展开结果。

- **全新安装**。复制 `deploy/.env.example` 为 `deploy/.env`，填入配置、两张独立的 PFX 证书和随机生成的密钥。在新项目名下运行 `docker compose -p relay-new -f deploy/docker-compose.yml -f deploy/docker-compose.pg18.yml up -d`。PostgreSQL 18 使用新卷 `pgdata-18`，挂到 `/var/lib/postgresql`。初次安装使用数据库初始化脚本建立单独的应用账号。无 PG18 覆盖文件时使用 PostgreSQL 15。
- **原有 Compose 部署**。保留 1.x 的 `backend`、`db`、`redis` 服务名与 `ai-relay`、`ai-relay-db`、`ai-relay-redis` 容器名。新加 `db-migrator` 服务。默认沿用 PostgreSQL 15 和 `pgdata`，Redis 7 和 `redis-data`。升级覆盖文件按实际卷名使用 [外部卷](https://docs.docker.com/reference/compose-file/volumes/)，找不到就停止。不要把 PG15 卷挂给 PG18。直接在原项目执行普通迁移会识别原表并提示使用升级命令。
- **外部数据库**。不启动 Compose 的数据库服务。为 API 和迁移作业分别注入指向同一物理数据库的 `ConnectionStrings__Default`。迁移用户须有 DDL、表所有权、授予权限，API 用户只需 DML。提前创建可登录的 API 角色，在迁移环境设置 `Upgrade__ApplicationRole`。迁移作业执行 `dotnet migrator/AiRelay.DbMigrator.dll` 加下文各参数，工作目录为 `/app`。若通过镜像入口启动，省略 `dotnet`。无需为升级新增 Redis，单副本无 Redis 时持久挂载 `/data`。

## 升级前必须准备 HTTPS 入口

1.x 官方 Compose 用 `80:8080` 对外提供 HTTP，并跟随 `latest`。先把 1.x 镜像固定到当前的具体版本或摘要，保存原 Compose 文件、环境和入口配置。2.0 默认只发布 `127.0.0.1:8080`，生产登录、授权码和令牌需要 HTTPS。直接替换镜像不能完成升级。

1. 准备公开域名、DNS 和浏览器信任的 TLS 证书，在 443 端口部署反向代理并记录原上游地址。先在维护环境用同样的代理方式验证。对外 TLS 证书与 OIDC 令牌签名、加密证书用途各异。
2. 核对原 issuer、登记的回调地址、`OAUTH_ISSUER`、`PASSKEY_ORIGIN` 及 `PASSKEY_RP_ID`。原先仅开放 HTTP 的站点要在升级前完成 HTTPS 接入，核对原应用的发现文档及回调配置后再切换。
3. 宿主机代理使用 `RELAY_BIND=127.0.0.1:8080` 和上游 `http://127.0.0.1:8080`。同一 Compose 网络的代理使用 `http://backend:8080` 并指定代理容器固定 IP，宿主机发布端口仍限制为回环地址。端口已占用时可改为其他空闲回环端口并同步修改宿主机反代上游。不要对公网发布裸 HTTP 端口。
4. 按[反向代理](#反向代理)设置相邻可信地址，保留原站点配置以供回退。确认新子网和宿主机、VPN、其他容器网段均不重叠。切换前停止外部流量，完成备份后使用原项目和原文件执行 `docker compose down` 释放旧网络，**不要加 `-v`**。若原网络还连接了外部代理，先按原配置断开，再将代理接入重建后的网络。

## 配置对照

| 1.x 运行时配置 | 2.0 部署配置 | 处理 |
| --- | --- | --- |
| ConnectionStrings__Default、POSTGRES_PASSWORD | MIGRATOR_DB_PASSWORD、APP_DB_USER、APP_DB_PASSWORD | 沿用旧库与原管理员连接，不能通过更改环境变量重置旧卷口令。新建低权限 API 角色。 |
| ConnectionStrings__Redis | ConnectionStrings__Redis | Compose 默认服务 redis。持久化附加日志及卷必须备份。 |
| ENCRYPTION_KEY 或 Encryption__Key | ENCRYPTION_KEY、PREVIOUS_ENCRYPTION_KEY、INCLUDE_LEGACY_FALLBACK | Compose 将第一项映射到目标 Encryption__Key，第二项映射到 Encryption__PreviousKey。独立进程仅给一种写法时作为目标，同时提供两种时旧变量作为来源。 |
| DefaultAdmin__Username、DefaultAdmin__Password | DEFAULT_ADMIN_USERNAME、DEFAULT_ADMIN_PASSWORD | 有超级管理员沿用标记，否则按原用户名匹配。升级不创建新管理员或重置原密码。新装必须给入口令。 |
| OAuth__Issuer | OAUTH_ISSUER | 使用原发现文档中的完整 HTTPS issuer，包括末尾斜线。Jwt__Issuer 不能代替 OpenIddict 的签发地址。 |
| OAuth__SigningCertificatePath、OAuth__SigningCertificatePassword | OAUTH_SIGNING_CERTIFICATE_FILE、OAUTH_SIGNING_CERTIFICATE_PASSWORD | Compose 挂载为 OAuth__SigningCertificates__0__Path，口令对应数组第 0 项。 |
| OAuth__EncryptionCertificatePath、OAuth__EncryptionCertificatePassword | OAUTH_ENCRYPTION_CERTIFICATE_FILE、OAUTH_ENCRYPTION_CERTIFICATE_PASSWORD | 同上，配置段为 OAuth__EncryptionCertificates。原证书可继续使用，确保 UID 1654 可读。 |
| ExternalAuth__Github、ExternalAuth__Google | GITHUB_LOGIN_ENABLED、GITHUB_CLIENT_ID、GITHUB_CLIENT_SECRET 及 GOOGLE 对应项 | 保留原应用和用户绑定，核对提供商后台回调 URL。 |
| Google 上游 OAuth | PROVIDER_GEMINI_SECRET、PROVIDER_ANTIGRAVITY_SECRET | 映射到 ProviderOAuth__GeminiSecret、ProviderOAuth__AntigravitySecret。按已有账号配置。 |
| Smtp__Host | SMTP_HOST | Leistd__Email__Smtp__Host |
| Smtp__Port | SMTP_PORT | Leistd__Email__Smtp__Port |
| Smtp__Username | SMTP_USERNAME | Leistd__Email__Smtp__Username |
| Smtp__Password | SMTP_PASSWORD | Leistd__Email__Smtp__Password，和用户名同时提供或同时留空 |
| Smtp__FromAddress | SMTP_FROM_ADDRESS | Leistd__Email__Smtp__DefaultFromAddress |
| Smtp__EnableSsl | SMTP_ENABLE_SSL | Leistd__Email__Smtp__EnableSsl，默认 true，465 端口使用隐式 TLS，其他端口使用 STARTTLS |
| 验证码和通行密钥 | VERIFICATION_CODES_KEY、PASSKEY_RP_ID、PASSKEY_ORIGIN | 见[配置参考](../../deploy/configuration.md)，旧 Jwt__SecretKey 不作为验证码密钥。 |

**必须配置可用的发信服务。** 1.x 的 SMTP 占位默认值不能用于 2.0。按上表填写实际参数，先在隔离环境向管理员控制的测试邮箱发送验证码，确认收信、认证和传输加密均正常。预演只检查配置，不能替代实际投递。仅本机开发收信服务可关闭 TLS。

每个部署显式提供独立的 32 字节随机加密密钥，使用 Base64 或 64 个十六进制字符编码。若更换，保留来源密钥并填入 PREVIOUS_ENCRYPTION_KEY。若预演识别出回退密钥记录，确认后临时启用 INCLUDE_LEGACY_FALLBACK，混合库可同时指定。升级后移除这两项。备份数据库时分别托管当时的加密密钥、证书、Data Protection 密钥环。**丢失旧密钥可能使相应备份无法使用。** 模板的两步验证、机密设置等仍使用密钥环。Compose 的 Redis 启用 AOF 并挂载具名卷，不可将它当成可清空的缓存。文件密钥环部署要单独备份 `/data/keys`。

## 预演报告邮箱冲突时

升级按去除首尾空格并转小写后的邮箱判重，包括已软删除的用户。先在原 1.x 库运行下列只读查询，对照预演报告的用户 ID。它只显示分组编号、用户 ID 和删除标记。

```sql
WITH checked AS (
    SELECT "Id", "IsDeleted",
           dense_rank() OVER (ORDER BY lower(btrim("Email"))) AS conflict_group,
           count(*) OVER (PARTITION BY lower(btrim("Email"))) AS copies
    FROM public."Users" WHERE btrim("Email") <> ''
)
SELECT conflict_group, "Id", "IsDeleted" FROM checked
WHERE copies > 1 ORDER BY conflict_group, "IsDeleted", "Id";
```

管理员核实归属并完成备份后，在**旧库**修正冲突。升级程序只报告并退出，绝不自动变更邮箱、合并账号或删除记录。

- `Duplicate email among active users` 表示至少两个未删除账号重复。逐一向账号所有人确认归属，保留原地址给正确用户，为其他账号设置独立可验证地址并重新验证。不要沿用旧地址的验证状态。
- `Duplicate email held by deleted user` 指明已删除记录，`Email also held by deleted user` 指明受影响的未删除记录。先核实恢复与留存要求。确认无需沿用后，由管理员为已删除记录改用唯一的不可投递归档地址并清除邮箱验证标记，保留用户 ID、删除状态和关联。若需要恢复，先按原系统流程恢复，再按多个有效账号处理。
- 同组可能同时出现两类冲突。修正后再次只读查询、备份和预演，无冲突才进入正式升级。

## 按原卷升级

源版本 v1.11.0 至 v1.13.2 均直接支持。迁移程序校验完整 1.x 历史，允许 AddOpenIddictOAuthServer 或 AddUserIsSuperAdmin 终点。前者在升级事务内补列和迁移记录。其他状态须先核对原版本和迁移历史，勿自行伪造记录。

1. 保留原镜像摘要、配置、项目名及卷名。用 `docker inspect --format '{{range .Mounts}}{{println .Name .Destination}}{{end}}' ai-relay-db` 记录真实数据卷名称，填入 LEGACY_PGDATA_VOLUME。用 `docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' ai-relay-db` 记录原项目名，设置 shell 的 `COMPOSE_PROJECT_NAME`。停止所有原 API 和写入者，保留数据库与卷，做好校验过的备份。下例假定数据库名为 AiRelay，备份目录仅运维可读。

```bash
umask 077
docker stop ai-relay
docker exec ai-relay-db pg_dump -U postgres -d AiRelay -Fc > relay-before-v2.dump
docker exec -i ai-relay-db pg_restore --list < relay-before-v2.dump > /dev/null
```

2. 准备 2.0 的环境文件。若原库有 Gemini 或 Antigravity OAuth 账号，必须沿用对应 1.x OAuth 客户端的同一组值。管理员从原部署的机密托管系统取得，使用官方 1.x 内置客户端的部署可在原镜像对应标签的 `backend/src/AiRelay.Infrastructure/Shared/OAuth/Google/GoogleAuthConfigService.cs` 核对相应厂商客户端，向维护该客户端的管理员取得配套机密。将它们分别注入 PROVIDER_GEMINI_SECRET、PROVIDER_ANTIGRAVITY_SECRET，不要替换成控制台第三方登录的配置。漏配时预演拒绝继续，运行中的宿主在启动时告警，授权和刷新返回配置错误。更正环境文件并重建 API 容器使配置生效，账号无需手工恢复。确保迁移与运行身份不同，原安装目录使用同一个项目名。启动原卷上的数据库和 Redis。旧卷不会自动执行 initdb 脚本，需要显式执行一次，建立低权限应用角色并设置未来新表的默认权限。升级程序会为移动的表和序列补齐授权。

```bash
relay_compose() {
  docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.upgrade.yml "$@"
}
relay_compose up -d --wait db redis
relay_compose exec -T db sh /docker-entrypoint-initdb.d/01-create-app-role.sh
relay_compose run --rm db-migrator --upgrade-v1
```

3. 审查预演。用量表使用统计估算，其他表精确计数。逐项解决管理员匹配、重复邮箱、身份关联、应用角色、密钥来源与配置缺失问题。确认旧非 Admin 授权的数量和角色，升级后按新权限目录重新授予。用备份在隔离环境完整试跑并计时。确认备份可恢复后执行。

```bash
relay_compose run --rm db-migrator --upgrade-v1 --apply --backup-confirmed
```

4. 主事务先用 NOWAIT 锁定业务表、旧身份表、权限与历史表。锁冲突需排查残留读写者后重试。表通过 SET SCHEMA 移动，账号和订阅单独轮换，不重写用量大表。失败自动回滚。成功后清空 PREVIOUS_ENCRYPTION_KEY，将 INCLUDE_LEGACY_FALLBACK 置为 false，然后启动新 API，在线清理历史请求头。清理按 500 行独立提交，失败时单独重跑，勿重跑已提交的升级。接口在清理结束前也会过滤敏感头。

```bash
relay_compose up -d --wait backend
relay_compose run --rm db-migrator --clean-usage-headers --apply --backup-confirmed
relay_compose run --rm db-migrator --clean-usage-headers
```

5. 先在维护模式下把反向代理上游切换为新地址并重载，保留原公开域名。通过 HTTPS 检查 `/.well-known/openid-configuration` 的 issuer、授权和令牌地址，走一遍登录、授权回调和换令牌并核对客户端 IP，确认没有代理信任告警。检查 `/api/health`、`/healthz/ready`、原密码和绑定、管理员与普通用户权限、原密钥代理请求和用量。旧授权、会话、访问与刷新令牌记录不迁移。用户和对接系统应重新登录或重新获取令牌，旧刷新令牌返回 `invalid_grant` 时启动完整授权。原客户端密钥继续使用。之后更换加密密钥时停机设置新旧密钥，先运行 `--rotate-api-keys`，确认备份后加 `--apply --backup-confirmed`。订阅和账号凭据在同一事务内轮换。

## 停机与磁盘开销参考

[50 万条用量演练](https://github.com/zengqinglei/ai-relay/actions/runs/52455465835/job/162271489644)使用 GitHub 托管的 ubuntu26（20261214.36.1）运行器，4 vCPU（AMD EPYC 9V45）、15.61 GiB 内存、144.35 GiB 根文件系统，PostgreSQL 15.20。用 v1.13.2 镜像在隔离库创建合成账号并完成一笔代理请求，再扩展至 50 万条用量、50 万条尝试及各自的详情。100 万条详情都需要清理。升级前数据库约 604 MiB。四张表在升级前后的行数和物理文件标识均相同。

| 操作 | 命令耗时 | 数据库净增长（字节） | 同期 WAL 写入（字节） |
| --- | ---: | ---: | ---: |
| 只读预演 | 1.020 秒 | 0 | 19,848 |
| 正式升级 | 1.609 秒 | 1,032,192 | 946,336 |
| 在线清理请求头 | 35.925 秒 | 1,343,488 | 269,043,808 |

计时包含启动迁移容器。数据库净增长用 pg_database_size 前后差值，WAL 为同期实例写入位置之差，可能包含后台活动。两者均不能直接推算磁盘峰值。为备份、临时文件和未回收的 WAL 单独留足空间。清理可在主事务提交并恢复服务后执行。

**不能把 1.609 秒用作生产停机窗口。** 此次合成数据只覆盖少量身份、账号和订阅，使用相同长度的请求头。用近期备份在相同规格的隔离环境计时，纳入停写、备份、正式升级、服务启动、HTTPS 验证和必要的恢复时间。要重新测量合成数据，在 Actions 的 Relay image smoke 手动运行中勾选 scale。常规 CI 不执行此场景。

## 退回原版

先将反向代理切回维护模式，停止 2.0 写入。恢复之前保留当前库供核对。用原 PostgreSQL 15 在新空库还原已测试的备份。恢复原配置和对应时期密钥，改连接串指向恢复库并启动**升级前的同一镜像版本**，将代理上游改回记录的 1.x 地址并重载，核验原 API Key、登录、issuer 和回调后才恢复流量。若原部署曾直占 80 端口，先解除端口冲突，保持公网 HTTPS 接入并将旧容器端口限制在本机。回退到备份时点会遗漏之后的新写入，应在恢复流量前完成决策。不可将 1.x 直接连到已升级库。

```bash
docker exec ai-relay-db createdb -U postgres AiRelayRestore
docker exec -i ai-relay-db pg_restore -U postgres --exit-on-error -d AiRelayRestore < relay-before-v2.dump
```

## 以后单独升级 PostgreSQL

先在 PostgreSQL 15 验收 2.0。详细命令见[数据库主版本升级](postgres-redis-major-upgrade.md)。另选停机窗口，停止写入，使用 [pg_dump 与 pg_restore](https://www.postgresql.org/docs/18/backup-dump.html) 对已验收的库做逻辑迁移。使用新的项目、主机或停用旧容器后的独立 PG18 卷。使用 `docker-compose.pg18.yml` 覆盖文件新建 PG18 空库，保留 PG15 原卷。保持数据库角色名一致，将备份还原到没有预建业务对象的空库，确认应用角色、授权和序列可用，再重启同版 2.0。初始化脚本会预建 airelay schema，可另建空数据库作为还原目标并在连接串中指定。退回时停止 PG18 上的写入，切回 PG15 原库、原密钥与原 2.0 镜像。切回前先处理两边的写入差异。

## 反向代理

Compose 使用[显式 IPAM 配置](https://docs.docker.com/reference/compose-file/networks/#ipam)固定 `RELAY_SUBNET` 与 `RELAY_GATEWAY`，默认分别为 `172.30.240.0/24` 和 `172.30.240.1`。更换网段时同时更改网关。取值以容器实际收到的最近一跳为准。

- 宿主机反代经端口映射进入 Linux 网桥时，留空 `TRUSTED_PROXY` 默认信任 `RELAY_GATEWAY`。用 `docker inspect --format '{{range .NetworkSettings.Networks}}{{println .Gateway}}{{end}}' ai-relay` 确认地址。宿主机回环地址与容器看到的网关不同。
- 同网络反代在 Compose 的 `networks.ai-relay-network.ipv4_address` 下分配该子网内的[固定地址](https://docs.docker.com/reference/compose-file/services/#ipv4_address-ipv6_address)，例如 `172.30.240.254`。用 `docker inspect --format '{{range .NetworkSettings.Networks}}{{println .IPAddress}}{{end}}' 代理容器名` 核对共享网络上的 IP，将它填入 `TRUSTED_PROXY`。信任单个代理，勿填整个子网或公网网段。
- 直连地址未受信时会记录 `Ignored forwarded headers from untrusted peer` 及连接对端地址，忽略转发头。核对对端身份、容器网桥和端口映射后再修改信任项并重建后端，不能仅凭告警添加地址。生产环境以 HTTPS 实测登录、发现文档、回调和 IP。参考 [ASP.NET Core 转发头文档](https://learn.microsoft.com/aspnet/core/host-and-deploy/proxy-load-balancer?view=aspnetcore-10.0)。

保持原始 Host 与公开 HTTPS 地址。非 Compose 部署可通过 ForwardedHeaders__KnownProxies__0 或 ForwardedHeaders__KnownNetworks__0 指定。宿主只取最近一跳。边缘覆盖客户端提供的转发头，关闭代理响应缓冲和代理缓存，访问日志排除查询字符串及认证头。Nginx 的代理 location 可使用下列指令。另按[部署说明](../../deploy/README.md#对外暴露)禁止公网访问内部路径和探针。

```nginx
proxy_pass http://127.0.0.1:8080;
proxy_http_version 1.1;
proxy_set_header Host $http_host;
proxy_set_header X-Forwarded-Host $http_host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_buffering off;
proxy_cache off;
proxy_read_timeout 600s;
```
