# 配置参考

## 配置键的查找与覆盖

框架键与代码默认值看组件随包文档的 `## 配置项（<配置节路径>）`，定位方法见 [后端说明](../../backend/README.md#leistd-框架-api)。
模板自身 Options 的可调键见本文按主题列出的用途与默认值，实际环境覆盖以 `appsettings*.json` 为准。
部署变量与必填项看 `deploy/.env.example`，未列出的调优项沿用推荐默认值。

Compose 清单外的键：非机密写 `backend/src/AiRelay.Api/appsettings.Production.json` 并重新构建镜像；机密或按环境变化的值在 `deploy/docker-compose.yml` 的目标服务 `environment` 加标准键（如 `Section__Key=${VARIABLE}`），使用新变量时同步 `.env.example`。清单内的键已由 Compose 覆盖，改用 Production 档前先删对应 environment 行。
Kubernetes：非机密放 ConfigMap，机密放 Secret，以 `Section__Key` 环境变量注入；证书文件通过卷挂载。

## 模板可调键

默认值就是推荐值，需要调整时才覆盖；管理界面已有的设置优先在界面调整。

| 配置节与键 | 用途与默认值 |
| --- | --- |
| `RequestLogging:Enabled` | 是否记录正常完成的请求，默认 `true`；关闭后 5xx 仍记录，可在系统设置的「运维」面板覆盖（见[日志](#日志)） |
| `SessionCookie:SameSite` | 浏览器会话策略默认 `Lax`。安全边界见 [浏览器认证](../standards/auth.md#浏览器认证) |
| `SessionCookie:SessionHours`、`KeepSignedInDays`、`IdleDays`、`RememberDeviceMaxDays` | 默认分别为 24 小时、30 天、7 天、90 天。记住设备默认 30 天。升级时把旧 `ExpireDays` 的租户空闲部署基线迁到 `IdleDays`。 |
| `DisplayDefaults:Language`、`TimeZone` | 界面语言与展示时区（IANA 名）的部署基线；默认空，浏览器跟随设备，服务端回落请求文化与 UTC；组织与个人可覆盖，非法值启动失败，修改基线需重启各实例 |
| `UserRegistration:Enabled`、`CaptchaExpiryMinutes` | 自助注册默认开放，图形验证码默认有效 5 分钟；注册开关可在「注册设置」覆盖 |
| `UserRegistration:ExternalEnabled` | 外部登录默认自动创建账号；可在「注册设置」覆盖 |
| `UserRegistration:EnableEmailVerification`、`EmailCodeExpiryMinutes`、`EmailCodeSendIntervalSeconds`、`EmailCodeMaxAttempts` | 邮箱验证默认关闭；验证码有效期 5 分钟，发送间隔 60 秒（不应长于有效期），最多错误 5 次；验证开关在「注册设置」覆盖，开启前先提供摘要密钥（见下文） |
| `Passkeys:RelyingPartyName` | 通行密钥显示的站点名称，默认 `AiRelay`；域名与来源见下文 |
| `OAuth:Issuer` | 对外签发方地址，默认从请求 host 取得；跨服务验证时显式配置 |
| `OAuth:ClientCredentialsAccessTokenLifetime` | 机器客户端访问令牌寿命，默认 2 小时；用户访问令牌另由 `OAuth:AccessTokenLifetime` 控制 |

## 日志

代码写 `ILogger`，宿主用 .NET 内置提供程序：控制台输出，启用导出时经 OpenTelemetry 一并推送（见[遥测导出](#遥测导出)）。级别与格式都在 `appsettings.json` 的 `Logging` 节：

- `Logging:LogLevel:Default` 是全局最小级别，系统设置「运维」面板的"最小日志级别"覆盖的就是它，写入即生效，清除回到部署配置；按类别列出的键（如 `Microsoft.EntityFrameworkCore`）不受该设置影响，要单独调整就覆盖对应的 `Logging__LogLevel__<类别>`。
- `OpenIddict` 类别默认 `Warning`：它的 Information 事件逐个记录协议请求（如令牌请求已发送），只适合排障。临时调回 `Information` 时，参数值已由 OpenIddict 替换为 `[redacted]`，但渲染后的消息带参数名（如 `client_secret`），按"敏感词带值"扫描日志的平台应把 `[redacted]` 视为已掩码。
- 控制台默认 `Logging:Console:FormatterName=simple`，作用域按 `键:值` 输出（关联标识 `leistd.correlationId`、租户 `leistd.tenantId`）。日志平台需要结构化输出时只覆盖为 `json`，两种格式共用 `Logging:Console:FormatterOptions`；`simple` 不能删成空值，否则旧的 `IncludeScopes=false` 兼容逻辑会关掉作用域。

请求完成日志用内置 HTTP 日志：每个请求一条 Information 级记录，只含方法、路径（不含查询串）、状态码与耗时，带关联标识与本请求的租户，不记录请求头与正文。边界：

- 开关 `RequestLogging:Enabled` 关闭后，状态码低于 500 的请求不记，5xx 仍记。
- 模板为 `Microsoft.AspNetCore.HttpLogging` 单列了 `Information`，全局级别调到 `Warning` 不影响请求完成日志；要少记普通请求用上面的开关。
- 把 `Microsoft.AspNetCore.HttpLogging` 类别调到 `Warning` 或 `None` 会关掉全部请求完成日志，包括 5xx。

路径机密：端点声明 `WithSensitiveRoute()` 后，请求完成日志与追踪的 `url.path` 只记路由模板（见[后端规范 §7](../standards/coding-backend.md#7-异常与日志)）。另需部署侧保证：

- `Microsoft.AspNetCore.Hosting.Diagnostics` 保持 `None`：它的请求作用域会把原始路径带进每条日志。代价是该类别的日志全部关闭，包括 Web 宿主自己的启动异常日志；通用宿主仍以 Error 记录启动失败，异常照常抛出并由运行时输出，启动完成前 OTLP 不发送。
- 保护只在请求选中带声明的端点时生效：方法不符（如对只收 POST 的地址发 GET）时路由可能选中框架的 405 拒绝端点，它不带声明，原始路径照常记录。网关对这类路径限制请求方法。
- 生产不开 `Microsoft.AspNetCore.Routing`、`Microsoft.AspNetCore.Mvc` 的 Debug，它们记录原始路径与路由值。
- 网关、ingress 的访问日志由部署侧对这些路径另行脱敏。

## 遥测导出

Api 采集 ASP.NET Core、HttpClient 与 .NET 运行时的指标和追踪，以及全部 `ILogger` 日志；三路信号经 OTLP（协议固定 `http/protobuf`）推送到同一个基地址，各信号追加 `/v1/logs`、`/v1/metrics`、`/v1/traces`。日志记录带当前追踪的 TraceId/SpanId，可在观测平台里与追踪互跳。DbMigrator 不接遥测。

导出开关、基地址与认证头可在系统设置「运维」面板运行期修改，不需要重启或重新部署，适合定期轮换平台 Key；认证头加密保存、只写不回显。部署配置是兜底：

| 部署配置 | 用途 |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP/HTTP 基地址（如 `http://collector:4318`）；系统未覆盖开关时，配置了它即启用导出 |
| `OTEL_EXPORTER_OTLP_HEADERS` | 认证头，官方格式 `key1=value1,key2=value2`；系统设置里填写后整组替换它 |
| `Telemetry:Export:Enabled` | 导出开关的部署值，通常不配，由上面的地址推导 |
| `OTEL_SDK_DISABLED` | OpenTelemetry 官方开关，`true` 时整体不注册采集与导出（零开销），系统设置里也没有导出项；只在启动时读取，改了要重启 |
| `OTEL_SERVICE_NAME` | 服务名；不配时取工作负载身份 `Leistd:ServiceAuth:ClientId`，再不配取 Api 程序集名，三路一致 |

- 只支持"一个基地址、按信号追加路径"；各信号地址完全不同的平台经 Collector 接入。`OTEL_EXPORTER_OTLP_PROTOCOL` 与 `OTEL_EXPORTER_OTLP_{LOGS,METRICS,TRACES}_*` 不生效。
- 确定不导出的部署设 `OTEL_SDK_DISABLED=true`。保留运行期开关时，未启用导出也尽早丢弃：追踪由采样器丢弃（不记录，传播用的上下文照常，日志里仍有 TraceId），日志不交给 OpenTelemetry 的日志提供程序（不排队、不序列化），指标只在内存里聚合、发送前丢弃；控制台日志不受影响。OpenTelemetry 日志提供程序外面包了一层门控，按别名 `Logging:OpenTelemetry:LogLevel` 写的过滤规则照常生效，按其完整类型名写的规则不匹配。宿主启动完成之前的发送尝试就地丢弃（那时系统设置还没加载）。
- 地址只写基地址，不带凭据（`user:pass@`）、查询串与片段，凭据放认证头；写入不合规时报错不回显原值。
- 导出被拒（非 2xx）或发不出去时，每路信号记一条 Warning（不含认证头），持续失败不重复记，恢复时记一条 Information。
- 改设置后本实例的下一次导出即用新值，其他副本按宿主设置的刷新周期跟上。
- 有 Collector 的部署推荐把平台 Key 配在 Collector，应用只连集群内的 Collector。

Compose 只转发 `backend.environment` 显式列出的变量；需要部署兜底时将上表变量加入该清单，按需要同步 `.env.example`。仅写入 `.env` 不会传入容器。例如在 `backend.environment` 添加：

```yaml
OTEL_EXPORTER_OTLP_ENDPOINT: ${OTEL_EXPORTER_OTLP_ENDPOINT:-}
OTEL_SERVICE_NAME: ${OTEL_SERVICE_NAME:-AiRelay}
OTEL_EXPORTER_OTLP_HEADERS: ${OTEL_EXPORTER_OTLP_HEADERS:-}
```

排障时，导出已开启的话先在系统设置的运维分组点“测试”：它用当前生效的地址与认证头发一个空的追踪请求，按结果区分未配置、认证被拒、连不上与意外状态。测试区随导出地址一行出现，导出开关关闭或部署设了 `OTEL_SDK_DISABLED=true` 时没有这个按钮，此时从部署变量查起：看三项的当前值，确认容器实际收到部署变量，然后检查地址、Collector 的 HTTP 接收端（默认 4318）、接收管道与服务名称；采集器不可达不会阻止应用启动。

自建 Collector 建议仅集群内可达；托管端点按服务商要求配置认证与网络。进入 Prometheus 可经 Collector 转换或使用其 [OTLP 接收能力](https://prometheus.io/docs/guides/opentelemetry/)。本项目不暴露 `/metrics`；确需拉取时自行采用 [Prometheus ASP.NET Core 导出器](https://github.com/open-telemetry/opentelemetry-dotnet/blob/core-1.20.1/src/OpenTelemetry.Exporter.Prometheus.AspNetCore/README.md)，端点放单独内部端口，网关不转发，预发布包的维护由项目承担；Worker 不使用仅面向开发内循环的 HttpListener 导出器。

健康端点 `/healthz/live`、`/healthz/ready` 不导出服务端 span，也不计入 `http.server.request.duration`；活动请求数与 Kestrel 连接指标不在排除范围内。业务采集命名与 Worker 接入见 [后端规范 §7](../standards/coding-backend.md#7-异常与日志)。

## 配置与机密的分层

各环境共用同一套配置键，只换值的来源。浏览器页面与所属 API 必须同源（同镜像托管，或分进程经部署代理统一外部源），前端构建不注入 API 地址；同源、Cookie 与 SameSite 规则见 [浏览器认证](../standards/auth.md#浏览器认证)。

口令哈希使用 Identity 原生 IdentityV3 格式（PBKDF2-HMAC-SHA512），模板默认迭代 220,000 次。通过 `PasswordHash__IterationCount` 按部署硬件调整成本；提高成本后，存量口令在正确且允许登录时自动重新哈希，保留安全版本与已有会话。算法与格式由原生实现维护，参数政策见 [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#pbkdf2)。

多系统退出不会即时通知其他依赖方：模板没有 OIDC back-channel logout。登记为会话绑定的依赖方在 Identity 会话结束后，于访问令牌到期时续期失败而收敛；未绑定的依赖方持有的刷新令牌不受影响。

授权与退出请求缓存在控制库的令牌表里（request token），重新认证证明、退出确认凭据与 Cookie 由 Data Protection 保护；重新认证证明比较签发时刻与会话开始时间，各副本的时钟须同步。多实例 Identity 之间一次登录或退出可能落在不同副本，因此除共享缓存外，还要共享同一个控制库、同一套令牌证书、同一个 Data Protection 密钥环与应用名，以及分布式锁。修改开放应用登记后滚动重启 Identity：OpenIddict 应用缓存只在本进程失效。

| 环境 | `ASPNETCORE_ENVIRONMENT` | 非机密配置 | 机密 |
| --- | --- | --- | --- |
| 本机开发 | `Development` | `appsettings.Development.json`（随仓库提交，全队共用） | `dotnet user-secrets`（每人一份，见 [后端说明](../../backend/README.md#开发配置)） |
| 集成测试 | `Testing` | 测试夹具显式给出 | 测试夹具给出确定性的假值 |
| 测试 / 预发 | `Staging` | 环境变量，需要时加 `appsettings.Staging.json` | CI/CD 的 secret 注入为环境变量 |
| 生产 | `Production` | 环境变量与 `appsettings.Production.json`（只放非机密） | 密钥管理系统，经环境变量或挂载文件注入 |

## 部署环境的必填项

新版本必须能在旧部署配置上启动（只换镜像的发布不会同步部署配置）：只在宿主设置里提供的值不做启动期校验；新增或改名的必填部署键要么给代码默认值，要么在发布说明里写明需要先同步部署配置。启动测试覆盖「Production、只给 `.env.example` 必填键、不填任何设置」能通过启动校验。

开发环境以外，下列只在单机上成立的回落缺配即启动失败：

- Data Protection 密钥必须落在 Redis 或共享持久目录（`DataProtection:KeysPath`），并随数据一同备份。`KeysPath` 只替代密钥的存储位置，不替代 Redis 承载的分布式缓存与锁。存储位置应只允许本服务访问：Redis 不对外发布端口，跨主机或使用托管 Redis 时设口令并开启 TLS；目录用文件系统权限限制到运行身份。显式指定存储位置后框架不再自动加密密钥，需要静态加密时按官方 `ProtectKeysWith*` 在 `AddAiRelayDataProtection` 里追加。机密设置（如 OTLP 认证头）在所有形态下都用它加密。
- 未配置 `ConnectionStrings:Redis` 不阻止启动：单实例配 `KeysPath` 是合法部署。此时分布式缓存与分布式锁回落到进程内存，启动日志各有一条 Warning；多副本必须配置 Redis，并共享 Data Protection 密钥。
- Redis 只用默认库（集群模式不支持选库），应用之间靠 `Redis:KeyPrefix` 区分，默认取应用名、原样使用：缓存与认证票据在 `{前缀}` 下，锁 `{前缀}lock:`，实时背板 `{前缀}signalr:`，Data Protection 密钥 `{前缀}data-protection-keys`。共用一个 Redis 的服务前缀必须各不相同；同一服务的 API、Worker 与所有迁移、恢复作业必须同值；同一份代码起的不同宿主各自覆盖。环境之间用独立的 Redis 实例，前缀不带环境名。旧部署里的 `Leistd:Lock:Redis:KeyPrefix` 不再生效，可删除。
- TLS 在网关、ingress 或负载均衡终结时，所有形态（含 Standalone）都须在 `ForwardedHeaders:KnownProxies` / `KnownNetworks` 登记 API 实际看到的紧邻一跳，否则转发头被忽略（默认只信环回）。优先登记代理的确切地址或代理专用网段（同机反向代理经环回转发不用配置；云负载均衡直连 Pod 时是它所在的子网，可能不在 RFC1918 内，不要按私网猜）。登记的网段里还有其他能直连 API 的实例时（Docker 子网、Pod 网段、与云主机共用的负载均衡子网），先用防火墙、安全组或 NetworkPolicy 把 API 入站限定给代理，否则这些实例都能自报协议、地址与主机。来源不确定时把 `Logging:LogLevel:Microsoft.AspNetCore.HttpOverrides` 调到 `Debug`，按 "Unknown proxy" 日志里的地址登记。
  - 只信紧邻一跳（`KnownNetworks` 填 `0.0.0.0/0` 与 `::/0`）仅在以下都成立时使用：API 端口只有紧邻代理能访问；代理对 `X-Forwarded-For` 追加而不是透传；代理覆盖 `X-Forwarded-Proto` 与 `X-Forwarded-Host`。
  - `X-Forwarded-Host` 决定请求主机（子域名解析与生成的绝对地址），API 的每条入站路径上都要有代理覆盖或剥离客户端自带的值。直接接收浏览器请求的 Nginx 写 `proxy_set_header X-Forwarded-Host $http_host`（保留外部端口，否则非默认端口下浏览器写请求的来源校验会失败）；不处理该头的负载均衡（如 AWS ALB）前面再加一层会覆盖它的代理，并限制负载均衡只接收这层代理的请求。
  - 不要设置 `ASPNETCORE_FORWARDEDHEADERS_ENABLED`：它会在管道最前面另挂一个转发头中间件，并移除默认的环回信任项。
  浏览器写请求的 Origin 校验同样依赖这些转发头；来源拒绝返回 Problem Details，Warning 日志给出收到的 Origin 与计算出的本源。
- 令牌签名与加密证书必须显式提供（`OAuth:SigningCertificates`、`OAuth:EncryptionCertificates` 各至少一项，每项 `Path`、`Password`），与 HTTPS 证书分开；开发证书只用于本机开发。任何一项缺路径、无法加载或没有 RSA 私钥，启动失败并指出带下标的键名。
- TLS 在网关或 ingress 终结时不要打开 `OAuth:DisableHttpsRequirement`：OpenIddict 要求生产环境即使在反向代理后也不关闭传输安全检查，按上一条配置转发头即可。
- 发信基线指向本机邮件捕获器（`localhost:1025`）。部署时覆盖 `Leistd:Email:Smtp` 的 `Host`、`Port`、`DefaultFromAddress`；`EnableSsl` 默认 `true`，仅 Development 为本机 Mailpit 关闭；`Username` 与 `Password` 成对提供或都不提供；compose 以 `SMTP_HOST`、`SMTP_PORT`、`SMTP_FROM_ADDRESS` 为必填，账号口令只填一项时启动失败。
- 在「系统设置 → 注册设置」开启邮箱验证前必须提供 `Leistd:Security:VerificationCodes:Key`（compose 的 `VERIFICATION_CODES_KEY`）：Base64、至少 32 字节，所有实例相同且跨重启不变，可用 `openssl rand -base64 32` 生成。缺失时界面开启被拒绝；非空无效密钥始终在启动时失败。若直接配置 `UserRegistration:EnableEmailVerification=true`，缺失密钥也会启动失败并报出键名。
- 外部登录提供商（`ExternalAuth:Github`、`ExternalAuth:Google`）默认关闭，`Enabled`（compose 的 `GITHUB_LOGIN_ENABLED`、`GOOGLE_LOGIN_ENABLED`）打开且 `ClientId`、`ClientSecret` 都提供时才生效；缺一项不阻止启动，只是不提供该入口并记警告日志。宿主管理员也可在「系统设置 → 外部登录」运行期覆盖开关与凭据，清除覆盖值即回到这里的部署配置。从只填凭据的旧版本升级时，要显式打开开关才会继续提供入口。提供商后台登记的回调地址是 `https://<站点对外地址>/api/v1/auth/external/{github,google}/signin`，设置页的状态部件按当前请求地址显示。
- 通行密钥的依赖方在 `Passkeys`：`RelyingPartyId` 是站点的可注册域名（不含协议与端口），`Origins` 列出浏览器页面的来源（协议 + 域名 + 端口，须落在 RP ID 之下，除环回地址外只收 https）；compose 的 `PASSKEY_RP_ID`、`PASSKEY_ORIGIN`。两项都不填时通行密钥不可用、照常启动；填了却不合法即启动失败并指出键名。登记过的通行密钥绑定 RP ID，部署后改它会让已登记的全部失效；多租户按子域名部署时 RP ID 取共同的父域；配置 `Leistd:MultiTenancy:DomainFormat` 后，每次仪式在静态 `Origins` 上加入当前租户的来源，协议与端口取各配置来源。仅当前租户的子域有效，不接受通配域；多项静态来源可用 `Passkeys__Origins__N` 配置。

## 生产边界

- 密钥和生产凭据由环境变量或密钥管理系统提供，不写入仓库。
- 浏览器整页进入授权端点，发现文档、JWKS、令牌与 UserInfo 由 Resource 后端访问，不要求为这些服务端协议通信开放浏览器 CORS。本机 Angular 开发代理将 `/api/**` 转到 API。
  生产 API 的 `Cors:AllowedOrigins` 默认为空；仅供显式需要的其他 API 集成使用，不负责浏览器认证导航。
- 下游资源服务与各类客户端的登记见 [服务间调用](../standards/service-invocation.md#identity-与资源服务对接)。服务 API、机器客户端与授权以库为准，逐项在开放应用页维护，成批登记用下面的[服务访问清单](#服务访问清单)。
- 发现文档的 `scopes_supported` 只公布标准 scope 与 `OAuth:Resource`；界面登记的服务 API 不公布，能否申请以登记与客户端授权为准。
- 各类撤销在下游资源服务上生效的时间不同。资源服务只验签，不回本服务查状态；Access Token 有效期由 `OAuth:AccessTokenLifetime` 决定（默认 10 分钟）。
  调短它让下面的窗口收敛更快，代价是依赖方续期更频繁；它必须是整秒且长于 1 分钟——资源服务的浏览器会话在令牌剩余 1 分钟时续期，
  不长于这个窗口时每个请求都要续期，启动时拒绝并指出该键。测试与 CI 要观察真实到期时，用环境变量把它缩短（如 `OAuth__AccessTokenLifetime=00:01:30`），
  并从实际签发的令牌（`exp - iat`）确认已生效，不要靠等满默认寿命。
  - **停用或删除账号**：同时撤销该用户已签发的令牌，本服务立即拒绝；资源服务要等 Access Token 过期，之后也刷新不到新令牌。
  - **停用或删除租户**：本服务每个请求都查注册表，立即拒绝，刷新令牌也换不到新令牌；资源服务同样要等 Access Token 过期。
  - **撤销会话（含"退出其他设备"、退出登录与空闲到期）**：作废本服务的登录会话，不撤销已签发的访问令牌。之后是否还能刷新取决于开放应用的"会话绑定"：绑定的客户端（授权时记下了会话）刷新随即被拒，下游访问在访问令牌到期时结束；未绑定的客户端不受影响，刷新令牌默认 14 天有效且滑动续期，持续刷新可以一直访问下去，调短 Access Token 有效期也改变不了这一点。

  停用或删除账号、租户之后无法再刷新，所以这两类的窗口可以靠调短 Access Token 有效期来缩短。资源服务改用令牌内省（`UseIntrospection()`）能让**已撤销的令牌**即时失效，所以对停用或删除账号有效；租户停用还要先在停用时撤销该租户的令牌才行。
- 操作记录默认**只增不减**。需要保留期时打开 `Leistd:OperationRecords:Retention:Enabled`（或由宿主管理员在系统设置的「审计」面板打开），
  到期记录会被搬进 `OperationRecordArchives` 表而不是删除；归档表不参与日常查询，但数据仍在库里，容量规划要把它算进去。
  配置里的开关与保留天数是基线，界面上的设置优先，归档任务每轮读取；执行时刻与批大小只在配置里。
  归档逐个进入宿主库与每个独立库，某个库失败只记错误、最迟在下一个调度时段重做（按截止时间扫描，积压会一并搬走）；
  多副本部署经分布式锁每轮只跑一份，要求配置 Redis，否则每个副本各跑一遍。
- **多个服务共用一个 Redis 时，每个服务的 `Redis:KeyPrefix` 必须互不相同**（见上文部署环境的必填项）。
  周期任务的锁键是固定的作业名（如 `operation-records.archive`），前缀相同的两个服务会互相抢同一把锁——
  抢不到的那个当轮直接跳过自己的库，而两边日志各自都正常。
- 「只增不减」由应用契约保证。需要数据库层也保证时，把 Runtime Secret 对 `OperationRecords` 表的权限收敛到 INSERT／SELECT；
  代价是归档要从原表删除，**收敛权限与启用保留期不能同时成立**，二选一并在部署记录里写明。
- 操作记录表增长到按时间范围查询变慢时，再按时间分区（数据库层 DDL，由 `DbMigrator` 的 DDL 身份执行），不预先做。
- 原始 IP 保存在三处，各有各的期限，合规评估按这三处分别写明：
  - **会话表**：会话过期后不再使用，由登录时的本人清理或每天的 `auth.sessions.cleanup` 作业删除（逐库执行，含停用租户的库），作业正常运行时最长比有效期多留约一天；
  - **操作记录**（会话撤销等记录的目标名里带 IP）：跟随操作记录的保留期，见上；
  - **用户的最近登录 IP**：是当前状态字段而非历史，随用户记录保留、不单设保留期。删除用户是软删除，**不会**清掉它；合规要求删除时须物理删除用户记录或显式清空该字段。
- 模板不内置限流。匿名认证端点（`captcha`、`passkey-login/options`、`session-login` 等）由网关按来源 IP 限流；应用内的失败计数按账号聚合，轮换账号的撞库不会触发它。


## 服务访问清单

一份 JSON 声明服务 API 与内部服务客户端（不含内置 API、外部合作方与密钥），用于冷启动、在环境之间复制和评审「谁能调谁」。字段与界面同名，导出按名称排序：

```json
{
  "version": 1,
  "serviceApis": [
    { "name": "orders.read", "audience": "orders-api", "displayName": "Orders", "ownerClientId": "orders-service",
      "exchangeTarget": true, "external": false, "disabled": false }
  ],
  "serviceClients": [
    { "clientId": "orders-service", "displayName": "Orders", "scopes": ["orders.read"],
      "clientCredentials": true, "tokenExchange": true, "exchangeTargets": ["orders.read"] }
  ]
}
```

- 应用是声明的目标状态：缺的新建、不一致的对齐（API 按 `name`、客户端按 `clientId` 定位），当前环境多出来的项只列出、不删除。整份按「当前目录 + 清单」校验，任一项不过整份拒绝，错误码与界面编辑一致；受众登记后不可修改。已停用、不可作交换目标的 API 也能如实授予。
- 新建的客户端当场生成密钥，只输出一次；已存在的客户端保持原密钥。`secret` 字段只在执行方的宿主是开发环境时接受（只用于新建），其他环境整份拒绝。
- 界面：「开放应用 → 机器客户端」的导出与导入（选文件 → 预览新建、对齐、多出三类 → 确认）。导入要求近期验证，记操作记录 `service-access.imported`（不含密钥）。
- DbMigrator：`--service-access <文件>` 只读预演（库还没迁移时按空目录加内置 API 计算）；加 `--apply` 依次执行 schema 迁移、对齐内置 API、在一个事务里应用清单（清单提到的旧镜像行在这个事务里接管，被拒绝时原样保留），新密钥打印到标准输出。控制库连接与 API 相同，不要设置 `ConnectionStrings:MigrationTarget`。
- 内置 API 是 `OAuth:Resource`：DbMigrator 读自己的配置，默认值与 API 的 `appsettings.json` 相同。改过 API 的这个值时，执行清单的 Migrator 必须传同一个值（如 `-e OAuth__Resource=<值>`），否则预演与对齐按默认值计算，引用内置 API 的清单会被拒绝。

主 Compose 的 `db-migrator` 服务与 API 共用同一镜像。`run` 的参数会覆盖默认的 `--apply`。

```bash
docker compose -f deploy/docker-compose.yml run --rm -v "$PWD/service-access.json:/manifest.json:ro" db-migrator --service-access /manifest.json
docker compose -f deploy/docker-compose.yml run --rm -v "$PWD/service-access.json:/manifest.json:ro" db-migrator --service-access /manifest.json --apply
# 改过 API 的 OAuth:Resource 时，两条命令都加：-e OAuth__Resource=<与 API 相同的值>
```

主 Compose 默认是 Production：把打印的密钥交给调用方（`Leistd__ServiceAuth__ClientSecret`）。本机联调想用清单里的固定 `secret` 时，给这条命令加 `-e DOTNET_ENVIRONMENT=Development`。全新部署可在 `up` 之前执行（`--apply` 自己先迁移），已有部署随时执行，改动立即生效。

**从 `OAuth:ApiResources` 升级（破坏性变更）**：该配置项与启动时的初始登记已删除，删掉 compose、环境变量里的 `OAuth__ApiResources__*`。旧配置项与清单的映射是 `name = Scope ?? Name`、`audience = Name`、`ownerClientId = OwnerClientId ?? Name`。旧版本镜像出的 scope 行在新版 API 启动时按没配 `OwnerClientId` 的情况补齐：所属客户端取该行保存的受众（原 `Name`，不是行名）、可作交换目标，原有授权与交换照旧。显式配置过 `OwnerClientId` 的部署，在新版 API 首次启动前按上述映射写一份清单，用上面的命令先预演（旧行显示为「对齐」）再 `--apply`。
