# 认证与授权

接口的认证方式、授权与权限侧别、浏览器会话。响应与错误契约见 [API 规范](api.md)，密钥、令牌与个人信息不进日志和响应的边界见 [通用约定](coding-common.md#1-语言与敏感信息)。

## 认证方式与授权要求

### 用户认证

支持本地 Cookie Session 与 OpenIddict Bearer 校验。
- Cookie 会话在服务端登记（`UserSessions`，即个人设置里的「登录设备」）：每个请求都确认会话仍然有效，所以撤销——退出某台设备、退出其他所有设备、修改密码、管理员重置密码、退出登录——对已发出的 Cookie 立即生效。确认结果缓存 1 分钟；多实例部署未配 Redis 时，其他实例上的撤销至多滞后这么久。
- 自签发的访问令牌不在会话撤销的范围内，按有效期自然失效。
- 访问令牌是只签名、不加密的 JWT：资源服务经 discovery/JWKS 本地验签，不需要分发解密密钥。令牌中的 claim 对每个持有者可读（包括获准的 public/native 客户端），不要放入业务机密；授权码与 refresh token 不受此影响，仍然加密。要改为加密令牌，须删除 `DisableAccessTokenEncryption()` 并为每个资源服务配置解密凭据；要改用 introspection，须启用签发端点，并让资源服务以客户端身份调用。两者都要同时改动签发端与资源端。
- 按请求切换认证主体须在认证处理器（自定义认证方案）中完成，不在中间件里替换 `HttpContext.User`：授权策略指定认证方案时，`PolicyEvaluator.AuthenticateAsync` 会重新认证并覆盖它。
- 默认拒绝：未声明授权的端点按默认策略要求登录，匿名端点显式 `AllowAnonymous`。未登录请求未知路径或用错方法、媒体类型也答 401（官方设计），测试 404/405/415 须带登录态。
- 认证失败统一返回 401，不暴露内部认证细节。
- 不指定认证方案的策略（只写权限名的端点、组件端点）匿名被拒时由宿主默认挑战方案回应；调整认证方案时须保证它对无凭据请求仍回 401。
- 默认挑战与认证同一分流：带 Authorization 头由 Bearer 验证回应（401 带 `WWW-Authenticate: Bearer`），否则由会话 Cookie 回应，401/403 不带 `WWW-Authenticate`。这是沿用 Cookie 会话 API 不重定向的约定，不满足 RFC 9110 对 401 携带 challenge 的要求：客户端不能靠它发现 Bearer。需要标准 Bearer challenge 的端点在策略里显式指定 Bearer 方案。

### 授权

- 写操作必须校验资源归属或角色权限。
- 批量操作必须逐项校验权限或明确全局权限。
- 管理接口必须与普通用户接口隔离权限。


## 权限侧别与租户维度

新增权限先按功能归属选侧别，再核对数据隔离。开启多租户时，宿主只做控制面，不承载业务数据与业务菜单；实体带 `TenantId` 不代表业务权限就该用 `Both`。

| 功能归属 | 侧别 |
| --- | --- |
| 宿主与租户共用的管理功能（用户、角色、设置、权限目录） | `Both` |
| 宿主全局，无 `TenantId`，过滤器不生效（租户注册表、OpenIddict 开放应用） | `Host` |
| 开多租户时的业务功能，默认只在租户内成立 | `Tenant` |
| 关闭多租户时的业务功能（只有宿主作用域） | `Both` |

- 侧别是 `AddPermission` 的必填参数，必须按上表显式选择。`Both` 表示租户管理员也拿得到：把宿主全局资源标成 `Both` 就是跨租户越权——租户初始化会把它授予每个租户的管理员，而宿主全局的表不受租户过滤器约束。这只在建了租户之后才暴露，单租户开发与测试发现不了。
- 侧别为 `Host` 时，权限检查本身就是边界：检查按当前侧别判定且与是否授予无关，不在应用服务里再拦一次。
- 只有权限必须保持 `Both`、而它管辖的内容里有一部分是宿主专属时，才在服务内补校验（如分组子权限未登记时由 `App.Settings` 兜底的进程级设置，由设置用例拒绝，错误码 `Setting:HostOnly`；登记了子权限的分组按子权限侧别表达）。判断口径：先问侧别能不能表达；能，就只写侧别。
- 新增子权限不会补授给已有角色（管理员权限只在授权版本为 0 时播种）：升级到按分组划分的系统设置子权限后（包括后来新增的显示分组 `App.Settings.Display`），既有部署的管理员在角色权限页补授（租户管理员也可用 `DbMigrator --restore-tenant-admin <tenant-id>` 补齐）；补授前只持有 `App.Settings` 的角色进得了系统设置页，但没有可管理的分组。
- 收紧侧别不会撤销已授出的记录：管理员权限只在授权版本为 0 时播种，既不补齐也不撤销。把权限从 `Both` 改成 `Host` 时，必须同时为既有部署提供撤销 SQL。

实体的租户维度用同一条判据，问法换成：**这个实体会不会被独立查询？**

| 情形 | 要求 |
| --- | --- |
| 会被独立查询（有自己的仓储 / `DbSet`，或被 `Where` 直接命中） | 必须实现 `IMultiTenant` |
| 只经聚合根访问，没有任何独立查询入口 | 不需要；但必须真的没有入口 |

"当前调用路径恰好都先经过了受过滤的表"不成立：新增一条直查路径就失去隔离，且多租户过滤检查只覆盖 `IMultiTenant` 实体。宿主全局数据（控制面表、OpenIddict 表）不映射进租户上下文，能力边界由权限侧别把守。

## 浏览器认证

浏览器与所属 API 必须同源；开发期 Angular 代理转发 `/api/**`。页面由前端渲染，认证协议由后端处理。浏览器只持有 HttpOnly 会话引用，OAuth access/refresh/id token 留在服务端 `ITicketStore`，不写 URL、前端存储、JSON 响应或 SignalR 参数。唯一的例外是退出：依赖方以自动提交的表单把 id_token 作为 `id_token_hint` 发往 Identity，它只出现在那张表单的正文里，不进地址栏、历史记录与 Referer。SignalR 浏览器连接使用同源 Cookie；机器令牌仅走 Authorization 头，Hub 仅接受请求头中的 Bearer。

### 会话与部署

`DistributedTicketStore` 使用已有分布式缓存与 Data Protection 保护完整票据。多实例必须共享缓存与 Data Protection 密钥；没有 Redis 的本地开发使用内存缓存，重启后需重新登录。缓存票据删除后，复制的旧 Cookie 失效。显式登录更换引用版本，滑动续期保留版本；旧请求不能把已撤销票据重新写回，也不能删除再次登录的新版本。

会话 Cookie 在部署环境名为 `__Host-Http-AiRelay.Auth`，Secure、HttpOnly、`Path=/`、不带 Domain；浏览器只接受经 HTTPS 写入的这个名字，因此对外源必须是 HTTPS，站点不能挂在子路径下。Development 环境为了支持 HTTP 同源调试，名字不带前缀，Secure 跟随请求协议。

两档都签发持久 Cookie。默认档从原认证起固定 24 小时。选择保持登录后，默认空闲 7 天、绝对上限 30 天。Cookie 取绝对截止，空闲由服务端会话按当前租户策略判定。换发模拟会话继承原认证时刻。两步验证使用身份验证器或通行密钥时可记住此设备，默认 30 天。记忆按用户、租户、安全戳和当前时长校验，只用于常规登录第二步。

页签回到前台只重查 `GET /auth/me`（用户与偏好）。401 清会话并登录。权限与设置在刷新或重新登录时更新，权限拦截在服务端。

`SessionCookie:SameSite` 只控制应用会话 Cookie；默认 Lax，放宽到 None 也不会让跨源浏览器认证导航成立。OAuth correlation 与 OIDC nonce Cookie 保持官方 SameSite=None、Secure=Always，HTTPS 回调不可省略。开发回调在 `/api/**` 下，由开发代理转发。

浏览器写 API 请求与实时 Hub（`/hubs/**`，含 WebSocket 握手）检查 Origin，接受本源及显式 `Cors:AllowedOrigins`。使用 `Leistd.Security.AspNetCore` 的显式来源防护，宿主选择 Cookie 会话可达的写路径（模板为 `/api`；新增 `/api` 外接受 Cookie 的写端点时一并加入 `WritePaths`）与 `/hubs` 全方法路径。Authorization 或成功 Bearer 均不豁免；跨源浏览器 Bearer 写请求也须来自允许携带凭据的 CORS 源，否则403。CORS 不约束 WebSocket，Hub 独立检查来源。没有 Origin 时看 `Sec-Fetch-Site`：单值 `same-origin`、`none` 放行，其余值或多值拒绝；两个头都没有的非浏览器调用保持支持。API 写请求不使用 ASP.NET Core antiforgery，也不把 Angular 默认 XSRF 拦截器当成完整防护；唯一用到官方 antiforgery 的是 Identity 的退出确认表单（见下文）。浏览器认证不支持独立跨源 API 地址；进程分离须由部署代理将页面、认证导航、协议回调与 API 暴露在同一个外部源。`environment.api.gateway` 保持空值，以相对路径访问同源 API；其他服务通过同源微服务路由前缀访问。整页认证导航不经过 HTTP 拦截器；不要将任意源加入允许列表。OIDC 回调（`response_mode=query`）由官方处理器消费，依靠 state、correlation 与 nonce 校验。

### 本地账号

账号密码与第二步验证走 `/api/v1/auth/session-login` 等现有会话接口。`GET /api/v1/auth/me` 读取已验证用户，退出撤销服务端会话。第二步完成前不签发最终会话。

**待完成登录**：第一步（口令或外部登录）通过、还要第二步时，服务端只写官方两步登录方案（`IdentityConstants.TwoFactorUserIdScheme`）的临时 Cookie，不写会话 Cookie，响应体里没有能完成登录的凭据。临时 Cookie 部署环境名为 `__Host-Http-AiRelay.TwoFactor`，HttpOnly、Secure、`Path=/`、SameSite=Lax，不持久、不滑动，绝对期限等于挑战到期；票据只放挑战引用，次数、安全版本与一次消费在服务端挑战记录里（`backend/src/AiRelay.Api/Auth/Sessions/PendingSignInCookie.cs`）。它不是正式身份：不进默认方案，需要登录的接口与 userinfo 都不认它。第二步页是独立路由 `/auth/two-factor?returnUrl=<原目标>`，经 `GET /api/v1/auth/two-factor` 取可用方式与打码邮箱，刷新照样接着做；提交（`POST /api/v1/auth/two-factor`）、发码与取通行密钥选项都凭这个 Cookie，入参不带令牌。通过时先删临时 Cookie 再签发会话；返回登录（换账号）调 `POST /api/v1/auth/two-factor/cancel`，幂等。新的一次第一步、单步或免口令登录、退出都先结束同一浏览器上的待完成登录；官方处理器对过期或篡改的票据只返回失败、不删 Cookie，各入口读到失败时显式删掉。取上下文明确答 `Auth:TwoFactorChallengeExpired` 时前端回登录页并保留 `returnUrl`，连不上或服务端故障就地说明、可重试；另一个标签页已完成时提交得到同一个码，前端先刷新当前用户，已登录就直接回到原目标。

待完成登录的期限是邮箱验证码有效期 N（`Registration.EmailCodeExpiryMinutes`）的两倍，创建时按当时的策略算定；输错与重发都不延长。

**登录第二步的方式**：第一步（口令或外部登录）通过后，`session-login` 与外部登录完成端点（以及第二步页读的上下文接口）返回本人此刻能用的方式（`twoFactorMethods`，按系统顺序，恢复码在最后）与默认方式（`defaultTwoFactorMethod`）。默认方式取本人在个人设置里指定的首选（仍能用时），否则按系统顺序（通行密钥、身份验证器、邮箱验证码）取第一个；恢复码只在别无可用方式时作默认。界面直接给出默认方式、不先让本人选；只有一种备选时写明"改用…"，两种以上时收成"换一种验证方式"列表。判定集中在 `TwoFactorMethodResolver`，登录、发码、校验与个人设置同读这一处。

**通行密钥（WebAuthn）**：服务端协议校验用 Fido2NetLib，经领域端口 `IPasskeyProtocol` 接入，依赖方取 `Passkeys` 配置（见部署配置）；没配依赖方时功能不可用（`security-config` 与两步验证状态的 `passkeysAvailable` 为假，各入口返回 `Auth:PasskeyUnavailable`），照常启动。注册与断言都要求用户验证（生物识别或 PIN），一次断言即具备"持有 + 本人"，因此它既是免口令登录（`passkey-login/options` → `passkey-login`，不再走第二步），也是登录第二步与二次验证的一种方式，并满足"要求两步验证"。仪式状态只存服务端分布式缓存、5 分钟有效、只认一次：登记按本人 + 会话 + 安全版本，免口令登录按随机令牌 + 租户，第二步挂在挑战上。免口令登录、第二步、二次验证的通行密钥校验失败均不计入账号失败与锁定，保留失败记录与日志；第二步挑战仍最多 5 次。增删通行密钥都换安全版本、让本人其他会话退出，留操作记录并发安全提醒；组织要求两步验证时不能删掉最后一个独立因子（`Auth:TwoFactorRequiredByPolicy`）。凭据 ID 在租户内唯一，登记过的通行密钥绑定 RP ID。撤掉 `Passkeys` 配置后，仅有通行密钥这一个独立因子且恢复码用尽的账号，须由管理员重置两步验证。

**恢复码是账号级的**：第一个独立因子（身份验证器或通行密钥）出现时发一组，最后一个独立因子去掉时随之清除；换绑身份验证器发新的一组。恢复码只能在登录第二步与二次验证里用掉。

邮箱验证码是可选的补充方式：本人在个人设置里开启（先确认是本人，再输入发到当前邮箱的确认码），要求邮箱已验证、所在组织打开 `Security.AllowEmailTwoFactor`（默认关闭）且部署能发码，任一项不满足时它就不是可用方式，只开了它的人回到单步登录、设置页写明原因。它不满足"要求两步验证"，只有独立因子（通行密钥、身份验证器）满足。第一步不发信：默认方式是邮箱或本人切换过来时，前端调 `POST /api/v1/auth/two-factor/email-code` 才发；码绑定这一次第二步与账号的安全版本，只认最近发出的一个，输错与身份验证器同样计入挑战次数与账号锁定，方式此刻不能用时返回 `Auth:TwoFactorMethodUnavailable`、不计数；没有仍有效的邮件挑战（没发过、已过期、次数用完）时返回 `Auth:EmailCodeExpired`、不计数。登录第二步的发送间隔单独计（找回口令、注册往同一地址发码不占用它）；间隔内再请求沿用仍有效的上一封，回报它的真实剩余有效期与剩余间隔，不延长任何期限；只有待完成登录还剩至少 N 分钟时才新发，每封新码都有完整的 N 分钟，不足时返回 `Auth:EmailCodeResendTooLate`、不计数，也不结束这次登录：已发出的码与其他方式照常可用到原期限，界面就地说明；成功用掉即释放间隔，次数用完或邮件过期则间隔内重新进入第二步仍会被拒为太频繁。邮件在后台投递，凭据锁内只签发挑战。

**邮箱不是独立因子**：找回口令走的也是这个邮箱，能进邮箱的人同时拿到口令与邮箱码。每种方式声明是不是独立因子（`TwoFactorMethods.IsIndependent`：通行密钥、身份验证器、恢复码是，邮箱验证码不是），新增登录因子时一并声明。以下场景第二步只认独立因子，判定同样集中在 `TwoFactorMethodResolver`：

- 当前这一代口令经邮件找回（`User.PasswordSetByEmailRecovery`）：本人或管理员换口令、用独立因子完成一次第二步、或本人在会话里开启一种第二步方式后恢复（找回时还没有第二步的账号随后开启邮箱验证码，不会被挡在门外）；
- 外部登录连接是按已验证邮箱自动关联建立的（`ExternalLoginConnection.LinkedByEmail`）：只在经这条连接用独立因子完成第二步后清除；开启邮箱方式不清除，避免控制邮箱者凭邮箱码进入。可改用口令登录，或在设置解绑后重新绑定；主动绑定不受限；
- 组织要求两步验证、本人有独立因子：邮箱码不给（只开了邮箱的人照旧交码后进入受限会话）。

收口之后一种方式都不剩、本人却开着第二步时拒绝登录（`Auth:TwoFactorIndependentFactorRequired`），发码能力缺失时同样拒绝（`Auth:EmailVerificationUnavailable`），不退回单步；组织关闭邮箱方式、邮箱被标为未验证是管理决定，仍回到单步登录。本人或管理员换邮箱即关闭邮箱验证码、清掉指向它的首选并换安全版本，该账号的其他会话退出（本人改保留当前会话），由本人在新地址上重新开启。登录第二步的入参恰好给验证码、邮箱码、恢复码、通行密钥断言中的一个，多给是字段错误。

**自助注册**按租户开关（`Registration.Enabled`，基线 `UserRegistration:Enabled`）。关闭时注册与注册验证码以 `Auth:RegistrationDisabled`（403）拒绝，前端读匿名的 `GET /api/v1/auth/security-config` 隐藏注册入口、注册页只给说明；界面隐藏不代替后端拒绝。管理员建号与外部登录建号不受它限制。

**账号邮箱不区分大小写**：`User` 写入时经 `EmailPolicy.Normalize` 去首尾空白、转小写，库里只有小写；按邮箱找账号、查重前先把输入同样归一，再做等值比较。已有数据由迁移 `NormalizeUserEmails` 转换，同一租户已有只差大小写或首尾空格的账号时迁移停止并列出用户标识，人工处理后重新执行。

#### 敏感变更的近期认证

敏感操作假设会话可能被盗用，要求近期验证（`IReauthenticationGuard`）：会话 Cookie 带 `amr=mfa` 且 `auth_time` 在有效期内即放行。有效期与开关是租户设置「敏感操作二次验证」（`Security.RecentVerification.Enabled`，默认开；`Security.RecentVerification.WindowMinutes`，默认 5、范围 1–60），改了下一次判定即生效。不满足时：本人有第二因子回 `Auth:RecentVerificationRequired`（403），界面经二次验证端点（见“多因素”）把会话就地升为多因素再重发原请求；组织要求两步验证而本人没有因子回 `Auth:TwoFactorSetupRequired`；没有因子的，有效期内放行，超出时有本地口令回 `Auth:ReauthenticationRequired`（`POST /api/v1/auth/me/reauthentication/password` 的 `password`，错误计入登录锁定，通过后刷新 `auth_time`、去掉残留的 `amr=mfa`），只有外部登录的回 `Auth:SignInAgainRequired`。工作区会话按 `home_sub` 的宿主账号判定因子与口令，策略取工作区租户的。模拟登录的会话不算近期验证过。请求体不再携带口令、验证码或通行密钥。

- 开关控制（管理他人）：角色增删改与角色授权替换；带 `roleIds` 新建用户、启停、换角色、批量启停与批量分配角色（整批判定一次）；改他人邮箱或标为已验证、重置他人口令与两步验证；租户人员访问的授予与移除。
- 始终要求：本人换邮箱、改口令、两步验证与通行密钥的变更、外部账号绑定与解绑、设置第一个口令；在「用户」页改自己；机器客户端与服务 API 的写入；敏感设置的写入与清除（含这两项设置本身，设置写入端点的过滤器 `SensitiveSettingVerification`）。
- 登记第一个因子（还没有独立因子时的身份验证器、通行密钥，没有任何因子时的邮箱验证码，含开始与确认）只要求 `auth_time` 在有效期内，超出回 `Auth:SignInAgainRequired`；已有因子后的换绑、增删与重发恢复码要求近期多因素。
- 修改这两项后，有通知功能时向本组织其他持有安全设置权限的管理员发安全提醒。

受限会话（组织要求两步验证而本人未设置）是端点限制，与认证时间无关：它调不到资料与绑定接口，服务端以 `Auth:TwoFactorSetupRequired` 拒绝；它自己的首次设置照常按自己的认证时间判定。受限与否不写进会话，由每个请求的会话 Cookie 校验得出：按会话所属租户（或宿主）读“要求两步验证”这一个开关，开着时再按主键读本人是否已启用，两者都不进会话有效性缓存。所以打开或关闭要求、本人完成设置，提交之后的下一个请求即生效，不必重新登录、不换发 Cookie，没有共享缓存的多实例同样成立；打开要求的管理员自己没启用的话也立即受限。`GET /api/v1/auth/me` 的 `twoFactorSetupRequired` 与服务端拦截是同一个判定。模拟登录的会话不受限。限制只作用于会话 Cookie（含实时连接 `/hubs/**` 的新握手；已建立的连接不中途断开），Bearer 请求不受此约束。

界面把受限会话带去 `/auth/two-factor-setup?returnUrl=<原目标>`：应用路由守卫、登录、第二步与外部登录完成都带上原目标；会话中途变成受限时，HTTP 拦截器收到 `Auth:TwoFactorSetupRequired` 先刷新当前用户再去设置页。设置页守卫每次进入都重新读当前用户，不受限就回到原目标或默认页；完成设置后先刷新用户、权限与设置再回去。原目标只接受站内地址，空、外站或指向设置页、第二步页自身的回到默认页，`/connect/*` 整页回到服务端。地址里只有导航目标，口令、验证码与待提交的修改不进 URL 或持久存储。

#### 凭据并发

口令、安全版本、邮箱与两步验证凭据的改写，以及凭它们登记会话的路径（口令登录、登录第二步、已有账号的外部登录），都在同一把用户级凭据锁（`UserCredentialLock`）内读取最新的用户行、决定并提交。撤销会话只撤得掉当时已有的会话；串行之后，改口令、重置口令、启用两步验证、解绑之后不会再冒出凭旧状态登记的会话，邮箱确认也只确认得了此刻账号上的地址。近期验证只读会话，不持锁、不写入。受限会话完成两步验证设置后沿用原会话：不换发 Cookie、不登记新会话，会话标识与认证时间都不变。

#### 忘记口令

登录页的「忘记密码？」进入 `/auth/forgot-password`，凭账号**已验证**邮箱上的验证码设置新口令：

- **发码**（`POST /api/v1/auth/password-reset/send-code`，匿名，先过图形验证码）：不论邮箱是否对应一个能找回的账号（已验证、启用、未被管理员锁定，且第二步不只有邮箱验证码），都签发挑战、占用发送间隔并计入上限，响应相同；只有能找回的账号在后台收到信，投递失败只记日志、不退配额。第二步只有邮箱验证码的账号收到的是一封请它联系管理员重置的告知信：找回后第二步只认独立因子，它没有。验证码的有效期、发送间隔与尝试次数沿用注册分组的设置，不受自助注册开关影响；另有每个邮箱（按租户）10 次的固定窗口上限，窗口自本窗口第一次发码起算 24 小时。
- **设置口令**（`POST /api/v1/auth/password-reset`）：挑战绑定发码时的账号与安全版本。码在挑战锁内消费，之后在该账号的凭据锁内核对安全版本未变、邮箱未换、仍能找回，任一不符都是 `Auth:EmailCodeInvalid`；因此一次找回、本人改口令或管理员重置之后，此前发出的码全部作废。成功时按口令策略写入新口令、解除登录失败触发的临时锁定（管理员锁定与停用不受影响），撤销该账号的全部会话与已签发令牌，记 `auth.password.recovered`；不签发会话；新口令记为经邮件找回，此后登录第二步只认独立因子（见上文"邮箱不是独立因子"）。只经外部登录、还没有口令的账号由此设置第一个口令。
- **提醒**：与本人改口令同一政策，只发 `PasswordRecovered` 安全提醒（启用通知时站内必达、邮件按本人偏好；未启用通知时不发），不另发强制邮件。
- 部署缺验证码摘要密钥时（`emailVerificationAvailable` 为 false），找回页只说明请管理员重置。界面在域名定案租户之前不发码；`returnUrl` 在登录页与找回页之间原样转交，由登录完成时判定。

#### 换邮箱的提醒

本人或管理员把账号邮箱换成另一个地址（只改大小写不算）、修改提交之后提醒本人；修改回滚不发。旧地址与它是否已验证在凭据锁内的业务事务里从库中读取，不取自请求。

- **旧地址邮件**：旧地址在修改前已验证时，向它直接发送一封账号安全邮件，不受普通通知偏好影响；未验证的旧地址（含外部登录建号时的占位地址）不发。投递尽力而为：发送失败只记日志，不让已提交的修改报错，发送器返回成功也不保证进入收件箱。
### 依赖方的登录与退出

授权（`/connect/authorize`）和退出（`/connect/logout`）启用 OpenIddict 请求缓存。首个请求校验后写入控制库，再以 `client_id`、`request_uri` 回到同一端点。跨站 POST 转为顶层 GET 后可带 Lax 会话 Cookie。缓存寿命为 1 小时。重入不能改写缓存，请求只兑现一次。失效且无法按协议回调时显示友好页，可返回登记的 `HomeUrl`。令牌清理任务删除过期记录。

已登录但受限（见“本地账号”）的会话在授权端点拿不到授权码：带 `prompt=none` 的请求按协议返回 `interaction_required`；交互请求转到设置页 `/auth/two-factor-setup`，`returnUrl` 是同一个缓存请求（只带 `client_id`、`request_uri` 与已有的重新认证证明），设置完成后整页回到这里继续授权。`/connect/logout` 照常可用。这条限制只管本地 Cookie 会话发起的新授权：已签发的令牌，以及在受限生效前签发的授权码的兑换，走既有令牌与授权链路，不受本地 Cookie 的设置要求约束，会话撤销与到期规则照旧；令牌交换可以代表用户、结果可能带委托方（`act`），也按既有链路处理；client_credentials 这类机器凭据不会被设置要求挡住。不新增跨协议的全量撤销。

没有有效会话（或要求重新认证）而浏览器带着有效的待完成登录时，交互请求转到第二步页 `/auth/two-factor`，`returnUrl` 是同一个缓存请求（只带 `client_id`、`request_uri` 与已有的重新认证证明），各依赖方各带自己的；静默请求按协议返回 `login_required`。临时身份不构造依赖方主体、不签授权码。临时 Cookie 失效（过期、篡改、挑战记录已不在）时先删掉它，再按原逻辑回登录页，不会循环；有效会话旁残留的临时 Cookie 在授权时一并删掉。

请求要求重新认证（`prompt=login`，或 `max_age` 已超过）时，跳转登录页的回跳地址带一份受保护的证明：绑定这一个 `request_uri`，只有证明签发之后才开始的会话或待完成登录（即一次新的口令或外部登录）能兑现它，签发前就已存在的都不行，更早的待完成登录连同临时 Cookie 作废。判据是会话开始时间与挑战签发时间（完整精度），不是只到秒的 `auth_time` 或 Cookie 签发时间。证明只抵消 `prompt=login` 与 `max_age=0` 的"每次都要认证"；正数 `max_age` 在回跳时仍按当前认证年龄判断。登录、第二步验证与外部登录都回到同一地址；没有新认证就回跳会再次要求登录，证明挪给别的请求无效。

**多因素（`acr_values`）**：会话经过多因素认证时（完成登录第二步、通行密钥登录、二次验证通过、在设置页启用身份验证器或登记通行密钥；记住设备跳过第二步的不算），会话主体带 `amr=mfa`。上面的无会话与重新认证分支不变，之后对有效会话：请求的 `acr_values`（按空格分隔）含框架默认 acr（`StepUpOptions.Acr`，即 `mfa`，资源服务用同一个默认值）时，会话须是多因素且满足 `max_age` 才签发，否则按登录第二步的方式解析器分流——有因子的去 `/auth/step-up`，没有任何因子的去设置页 `/auth/two-factor-setup`，`returnUrl` 都是同一个缓存请求；静默请求回 `interaction_required`。这类请求的正数 `max_age` 超期只要第二因子，不要求重新登录。

- 二次验证页复用登录第二步的组件，端点 `GET /api/v1/auth/step-up`（可用方式，开着第二步却一种都用不了时按登录的原因拒绝）、`POST .../step-up/passkey-options`、`POST .../step-up/email-code`、`POST /api/v1/auth/step-up`；只收第二因子，输错计入登录失败与锁定。通过后当前会话就地升为多因素、`auth_time` 取此刻（改写服务端票据，Cookie 与会话期限不变），整页回到授权请求。设置页的登记只把会话升为多因素，不改 `auth_time`。
- 签发：授权码、刷新、令牌交换与工作区令牌统一按源凭据（会话或被换的令牌）写 `auth_time`（整数秒）、`amr`（字符串数组）与 `acr`（源带 `amr=mfa` 时为配置的多因素值），进访问令牌与 id_token；刷新与交换保留源凭据的认证时刻，不因换令牌而显得刚认证过（`AuthenticationContextClaims`）。
- 令牌端点的换码、刷新与两种交换另按此刻重算二次验证状态，只进访问令牌（`StepUpStateClaims`）：因子口径同上（没有可用方式且没有拒绝原因才为 false），策略取令牌所属租户。

退出时，`id_token_hint` 中的会话标识（`sid`）与当前 Identity 会话一致才直接退出并回到登记的退出回调；没有 hint、hint 属于别的会话时转到确认页 `/auth/logout-confirm`（RP-Initiated Logout 1.0 §2）。确认页的地址只有 `request_uri` 与受保护的确认凭据，后者绑定该退出请求与当前会话的用户、租户、会话标识，有效 10 分钟。页面经 `GET /api/v1/auth/logout-confirmation` 核对凭据并取得 antiforgery 令牌，确认时整页 POST 到 `/connect/logout`。提交时绑定不符须重新确认。重载页且凭据失效时显示退出失效页，只提供 Identity 首页。旧确认页无法结束新会话。取消会保留 Identity 会话，依赖方已清除的会话不会恢复。没有会话时直接回到退出回调。

开放应用的"会话绑定"（`sessionBound`，创建与更新都必须显式给值，缺失或 null 返回 400）决定授权是否跟随签发时的 Identity 会话：

- 开启时，授权码、刷新令牌与 id_token 带上会话标识（访问令牌不带）；换取或刷新令牌时会话已退出、被撤销或空闲到期即返回 `invalid_grant`。判定不记活跃，后台续期不会延长 Identity 会话。服务端会话类客户端（BFF，如 Resource 的浏览器登录）应开启：用户在 Identity 退出后，它在访问令牌到期时随之收敛。
- 关闭时授权与会话无关，适合需要持续离线续期的客户端（桌面端、原生应用）。管理界面新建 Web 应用默认开启，桌面端与服务模板默认关闭。
- 授权按签发时的事实处理：开启前签发的刷新令牌在开启后被拒，客户端须重新授权；签发时已绑定的授权在关闭后仍受约束。早于该设置的登记读作未设置（按关闭处理），编辑时须明确选择。
- 修改登记只在当前实例立即生效，多实例须滚动重启 Identity（见部署文档）。

依赖方的登记见 [服务间调用](service-invocation.md#identity-与资源服务对接)。退出确认、重新认证证明与 Cookie 都依赖 Data Protection，多实例 Identity 须共享的资源见 [配置参考](../deploy/configuration.md#配置与机密的分层)。
### 外部账号

Google 使用微软官方 AddGoogle（UserInfo v3）；GitHub 使用 aspnet-contrib 的 AddGitHub（`AspNet.Security.OAuth.GitHub`），显式启用 S256 PKCE。处理器自带的邮箱补取已关闭，因为它只给地址、不给 verified，且失败即中断登录；主邮箱及其 verified 由 `OnCreatingTicket` 查询 `/user/emails` 取得，查询失败时只是不按邮箱关联。定制 github scheme 时用 `Configure<GitHubAuthenticationOptions>`，不是 `OAuthOptions`。添加提供商时在组合根注册官方远程处理器：scheme 名为 `AuthenticationSchemeNames.ExternalProviderPrefix + provider`（provider 使用小写），`SignInScheme` 指向 `ExternalCookie`，`CallbackPath` 在 `/api/**` 下，并在 `OnCreatingTicket` 把规范化 `ExternalUserInfo` 序列化到 `context.Properties.Items[ExternalAuthenticationExtensions.UserInfoKey]`。目录从该专用前缀的远程 scheme 得出，Cookie/Bearer/策略 scheme 均不开放。注册时明确协议失败响应、所需 PKCE 与资料验证；账号关联、锁定、用户名生成与第二步验证仍由领域/应用层决定。

**启用与配置**：每个提供商有启用开关和 `ClientId`、`ClientSecret`（配置节 `ExternalAuth:{Github|Google}`），部署配置给基线（开关默认关闭），宿主管理员可在「系统设置 → 外部登录」运行期覆盖，密钥是机密设置、只写不回显。开关打开且两项凭据齐全时提供商才**可用**；凭据不全不拒绝写入、也不阻止启动，只是不提供该入口并记警告日志（列出缺失的键）。设置页的状态部件显示开关、凭据是否已配置（含部署配置提供的密钥）、本实例是否生效与回调地址（`GET /api/v1/settings/external-login/status`，仅宿主）。

启动时始终调用 `AddGoogle`、`AddGitHub` 装配处理器与官方选项链；运行期的 scheme 目录由 `ExternalSchemeSynchronizer` 按可用性增删，并作废命名选项缓存，凭据每次重建选项时读 `IOptionsMonitor<ExternalAuthOptions>`；不能把不可用的 scheme 留在目录里，认证中间件每个请求都会初始化它并触发官方的必填校验。多实例经宿主级设置的周期刷新各自收敛。停用只关闭新的入口：再发起 challenge 返回 503（`ExternalAuth:ProviderNotConfigured`），已跳到提供商、停用后才回调的请求落到 `/api/**` 兜底返回 404，已签发的外部票据在五分钟有效期内仍可完成。停用前注意：只靠该提供商登录、又没有密码的用户将无法登录。这类用户事先可以在账户与安全里设置口令（保留当前会话、撤销其他会话并发“口令已修改”提醒）。
事后可经「忘记密码」用已验证邮箱设置口令，或靠别的仍可用的外部绑定、由管理员重置口令。

新增提供商除了上面的 scheme 登记，还要补设置定义、`HostSettingBindings` 绑定行、`ExternalAuthOptions` 节、同步器与状态端点里的提供商、前端入口与 Mock。

0. 登录页匿名读取 `GET /api/v1/auth/external/providers`，只为可用的提供商显示入口；列表为空时登录页、注册页不显示入口与分隔文案，账户与安全不显示外部账号区块；读取失败时单独提示并可重试（5xx 附追踪 ID），不当作"未配置"。登录页只内置 GitHub、Google 两个入口，新增提供商时要同时补前端入口和 `getExternalLoginUrl` 的提供商类型。
1. 浏览器导航至 `GET /api/v1/auth/external/{provider}/challenge`，可带站内 `returnUrl`（外站地址返回 400）。绑定使用 `GET /api/v1/auth/external/{provider}/link/challenge`，要求通过自然人策略的非受限会话。
2. 提供商回调至 `/api/v1/auth/external/{provider}/signin`，官方处理器完成 code/state/correlation/PKCE 与 UserInfo，签发五分钟外部票据引用，然后重定向前端 `/auth/external-callback/{provider}?intent=...`。用户在提供商处取消或协议校验失败（state、correlation 等）时，不签发外部票据，重定向前端 `/auth/external-callback/{provider}?intent=...&error=cancelled|failed`：登录意图显示原因并提供返回登录入口（会话仍有效时直接回到应用，例如后退键重放旧回调），绑定意图回到安全设置页并提示。业务提示中的提供商名使用官方 scheme 的显示名（`ExternalUserInfo.ProviderDisplayName`）。
3. 前端 `POST /api/v1/auth/external/{provider}/complete` 或受保护的 `POST /api/v1/auth/external/{provider}/link/complete`。请求体为空对象；绑定要求近期验证，见“敏感变更的近期认证”。后端匹配受保护的提供商、意图、绑定发起者与租户，先一次消费外部票据，再执行账号政策；登录签发会话，或（还要第二步时）只写待完成登录的临时 Cookie 并返回可用方式，都附受保护的 `returnUrl`：前端前者直接接续该地址，后者带它去第二步页；绑定成功为空响应（HTTP 200），结果以绑定列表为准。登录与第二步的会话 Cookie 统一由 `backend/src/AiRelay.Api/Auth/Sessions/SessionCookieIssuer.cs` 签发：先结束当前会话与待完成登录再签发，要求第二步时只写临时 Cookie、不签发最终会话。

完成端点失败也不能重用票据，须重新 challenge；唯一的例外是绑定要求近期验证（`Auth:RecentVerificationRequired` 等）：判定在消费票据之前，验证后重试同一个请求即可；票据消费之后不再因认证时间拒绝。查询参数不能改变保护过的登录/绑定意图。提供商后台需分别登记上述完整 HTTPS signin 地址。Google v3 使用 `sub/email_verified`。邮箱接口失败或未验证邮箱不允许按邮箱关联账号。

没有对应账号的人首次外部登录默认自动建号。只允许已有账号时，在「注册」设置按租户关闭「外部登录自动创建账号」（`ExternalRegistration.Enabled`，基线 `UserRegistration:ExternalEnabled`），以 `ExternalAuth:RegistrationDisabled`（403）拒绝；已绑定的与能按邮箱关联的不受影响。

按邮箱自动关联是模板的产品政策：提供商确认邮箱已验证、且本地账号的邮箱也已确认时，首次用该外部账号登录直接关联到这个本地账号。它信任的是“受信提供商 + 双方已验证的同一邮箱”，不是通用的账号同一性证明；因此本地邮箱的变更要求近期认证，确认要求发到该地址的验证码，两者与自动关联的判定和写入共用同一把凭据锁（见“本地账号”下的“敏感变更的近期认证”“凭据并发”）。账号绑定过同一提供商（含已解绑）时不再自动关联，解绑因此不会被下一次外部登录撤销。自动关联与本人绑定、解绑一样记操作记录、发安全提醒。不接受这一政策的项目，改为邮箱命中已有账号时返回 `ExternalAuth:AccountExistsSignInToLink`，由本人登录后在账号设置里绑定。
