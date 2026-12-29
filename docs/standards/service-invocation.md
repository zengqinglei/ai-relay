# 服务间调用

本项目使用 Leistd.ServiceClient 的强类型客户端、关联标识、官方 OpenIddict.Client 机器认证及 Token Exchange。身份来自签发方令牌，业务代码面向接口，不直接用 `IHttpClientFactory` 绕开标准管道；随包文档 docs/service-client.md 说明框架入口与错误契约。

## 调用其他服务

引用目标服务的 Client 包，注册工作负载身份，再为返回的 IHttpClientBuilder 明确选择认证模式：

```csharp
builder.Services.AddServiceAuthentication();
builder.Services.AddOrderClient().AddClientCredentials();   // 目标服务 Client 包的注册入口
builder.Services.AddBillingClient().AddTokenExchange();
```

机器调用只代表客户端，范围绑定在 Leistd:ServiceClients:{Name}:Scope。用户调用从 Resource 请求读取已验证的 Bearer；带浏览器会话时也可读取服务端保存的访问令牌并交换，不能通过设置 ICurrentUser、ICurrentTenant 或请求头制造用户凭据。Identity/Standalone 的 Cookie 和后台用户上下文不提供交换证明；用户委托需要已验证的用户访问令牌。

用户委托默认用服务级 scope，表示允许代表用户访问该服务；被调服务仍校验用户本地权限（见[被其他服务调用](#被其他服务调用)），需要更窄的应用委托能力时，显式设计对应的签发与校验契约。
内部服务间的机器调用同样默认用服务级 scope，不为内部通讯逐项细分能力。确有需要（开放给第三方应用、权限边界明显不同）时才按能力细分（如 invoices.read），也不按单个端点机械拆分；细分的 scope 在签发方「开放应用 → 服务 API」登记为独立的服务 API。机器令牌没有用户权限兜底，scope 是主要的能力授权边界，接收端按“机器主体 + scope”判定，资源与租户校验仍须保留。

远端失败以 RemoteServiceException 携带业务码、traceId 和错误字段；取令牌的签发方答复也用它保留真实状态与 OAuth 错误，传输失败归 Unavailable/Timeout。ServiceClientException 按失败来源映射：配置或未分类故障 500，远端拒绝、响应无效或提前中断 502，连接失败 503、超时 504；不从远端状态推断本地状态，URL 与响应片段只留服务端诊断，已知契约可由宿主覆盖。可预期业务失败由本服务明确翻译。

## 认证中心暂时不可用

已就绪服务在连接失败、超时、408/429/5xx 时可用最后确认的状态；明确拒绝立即生效。统一使用 `ServiceClientFailureClassifier.IsUnavailable`，真实 OAuth 错误优先，只有 `server_error` / `temporarily_unavailable` 属暂时故障，不能按本地生成的错误码推断。用旧值记 Warning、按键 30 秒节流；路由与库清单的新鲜期之后最多再用 `MaxStaleness`（默认 1 小时）。连接串不进分布式缓存，依据租户不存在决定删除业务数据仍须权威结果。

路由、库清单、机器令牌续取与偏好读取有可用旧值时，单次回源等待预算固定为 1 秒；超时先用旧值、按键节流 30 秒，原回源继续验证。收到明确拒绝后清除旧值，之后不得回落；无旧值时按常规管道等待（偏好暂时读不到时仍返回未知）。预算按单个缓存操作计算，跨服务链路可能累加；会话续期例外，远端续期最多 10 秒，分布式锁等待另计。项目新增用旧值的调用方按此约定处理。

机器令牌默认 2 小时，过半寿命后的调用续取，失败可用至到期前 60 秒；请求驱动与长时间空闲会缩短可承受的故障时间。用户委托的交换令牌不适用此策略，需认证中心当场参与的调用允许失败，但不能注销本地会话或回退机器身份。新登录允许失败，故障期间冻结发布与迁移；新实例仍需要认证中心首次就绪。网络分区时认证中心仍可能撤销用户/租户，旧状态只在各自截止内生效，本地成员停用照常即时生效。

## 被其他服务调用

路由前缀按调用主体划分：只允许机器主体调用的端点（要求下文的机器 scope 策略）放在 `/internal/v1/` 下，不挂在 `/api` 下，入口只转发 `/api` 时天然到不了；员工、用户以及代表用户的交换令牌调用的端点放在 `/api/v1/` 下。同一端点不同时服务两类主体。路由约定测试双向检查：机器策略端点必须在 `/internal/v1/` 下，该前缀下的端点必须要求机器策略。提供方发布客户端包时，`/internal/v1` 下的端点都由它覆盖，调用方不各自手写接口，改路径只改一处。

接收端验证令牌签名、issuer、audience 和有效期，再从同一个主体读取用户与租户。旧的用户/租户委托头不参与认证与租户判定；机器令牌即使附带伪造头，也不能通过要求自然人的默认策略。纯工作负载端点单独声明机器策略。命名策略不叠加默认策略，带权限策略的控制器仍在类上标 `[Authorize]`；机器端点不能放进类上标了 `[Authorize]` 的控制器，否则会与默认策略叠加成“既是自然人又是机器”，一律被拒。机器调用不会自动转发环境租户，租户须作为路由或请求参数显式传递；机器端点校验调用权限及租户有效性。

机器策略用 `backend/src/AiRelay.Api/DependencyInjection.cs` 的 `AddMachineScopePolicy(policyName, scope)` 登记，在同文件的 `AddApiAuthorization` 里调用。它只接受 Bearer 认证、`sub` 形如 `client:<client_id>` 且令牌 scope 含指定值的主体；不带该 scope 的机器令牌、用户令牌（含 Token Exchange 令牌）、会话 Cookie 与超管 claim 都被拒。不要只判“是不是机器”：那样任何能拿到本服务受众的机器客户端都能调用。服务级 scope 的例子：

```csharp
// Api/DependencyInjection.cs 的 AddApiAuthorization 中；scope 取本服务在签发方登记的服务级 scope
services.AddMachineScopePolicy(OrderPolicies.Machine, "orders-api");
```

```csharp
[Authorize(Policy = OrderPolicies.Machine)]   // 控制器类上不再标 [Authorize]
[Route("internal/v1/orders")]
public sealed class InternalOrderController : ControllerBase
```

下游委托的 Token Exchange 令牌保留用户、租户与身份库的用户名/邮箱/显示名，带 act 说明调用方；不继承来源角色和超管标记。下游使用本地授权主体和权限决定业务操作。非法租户 claim 失败关闭，不回退宿主。诊断入口 GET /api/v1/service-info/whoami 返回当前用户和 client 身份。

## Identity 与资源服务对接

下游资源在 Identity 登记为服务 API：名称（scope）、受众、所属客户端，以及可作交换目标、对外开放、停用；改动立即生效，只能停用不能删除。逐项维护用「开放应用 → 服务 API」与「机器客户端」页签；成批登记、冷启动或在环境之间复制用服务访问清单（界面导入导出或 Identity 的 DbMigrator `--service-access`，见 Identity 配置参考的「服务访问清单」）。调用方的 TokenExchange:Scope 不会据此推断，仍须显式填写（见下方配置说明）。未授予或未登记的交换受众答 `invalid_target`。同一受众仅一个服务 API，客户端可拥有多个。Resource 的 Authentication:Audience 使用资源 Name，Authentication:Issuer 与 Identity 的 OAuth:Issuer 精确一致，含路径与尾斜杠。
Identity 自身 API 的标识是 OAuth:Resource，同名登记为只读的内置服务 API，本服务只接受受众是它的令牌。访问令牌的受众由授予的 scope 推出：标准 scope 与内置 API 固定在 `backend/src/AiRelay.Application/Auth/OAuth/OAuthScopes.cs`，其余服务 API 存在 OpenIddict scope 表，签发、交换归属与开放应用校验都经 `ServiceApiCatalog` 读库。

开放应用仅使用 implicit consent，不提供同意类型输入和同意页。按调用场景登记权限：

- 为带浏览器会话的资源服务登记依赖方：web/confidential、开启会话绑定、authorization code、refresh token、退出端点（ept:end_session）、PKCE；只授予 openid/profile/email/roles/offline_access 与自己的 API scope，登记本服务对外源下完整的 /api/v1/auth/signin、/api/v1/auth/signout 回调，不申请下游 scope。第三方 public client 仍可单独登记。会话绑定客户端只在用户请求中刷新，后台离线刷新使用未绑定的客户端。
- 要出现在系统切换中，浏览器应用还须登记绝对 HTTPS 首页地址并勾选「显示在系统切换中」（开发环境允许 HTTP 回环地址）。两项分别存入 OpenIddict `Properties` 的 `home_uri`、`show_in_switcher`，名称沿用 `DisplayNames` 的当前语言值。首页地址仅补空的建议回调，登记后的回调仍显式保存。Identity 的 `GET /api/v1/systems` 对本人会话开放，资源服务回源读同一份目录用机器入口 `GET /internal/v1/systems`（Identity 服务级 scope）；Identity 自身按 `OAuth:Issuer` 排第一。
- 调用方是「机器客户端」页签里的内部服务，且是来源服务 API（例如 orders-api）的所属客户端；开启令牌交换并勾选交换目标 billing-api，落盘为 Token Exchange grant、ept:token、aud:billing-api、scp:billing-api。subject 令牌必须面向 orders-api，但无需带 billing-api scope；目标权限取调用方应用的登记值。只接受单跳访问令牌，不支持 actor_token 和请求覆盖身份。
- 工作负载在「机器客户端」页签登记为内部服务：勾选 Identity 的内置服务 API（`OAuth:Resource` 的值）并允许直接调用（client credentials），即可调用 Identity 的全部机器接口；交换客户端需要机器回源时同样打开。外部合作方只能勾选对外开放的 API，不能交换，也不能作所属客户端。
- Resource 代表本人写账户偏好时还需开启令牌交换并以 Identity 的内置服务 API 为交换目标。

配置示例（Secret 由 Leistd__ServiceAuth__ClientSecret 注入）：

```json
{
  "Leistd": {
    "ServiceAuth": {
      "Authority": "https://login.example.com/",
      "ClientId": "orders-api"
    },
    "ServiceClients": {
      "Billing": {
        "BaseAddress": "http://billing-api/",
        "TokenExchange": { "Audience": "billing-api", "Scope": "billing-api" }
      }
    }
  }
}
```

工作负载身份全局注册一次，客户端配置名与注册名一致；示例中的 Billing 经 AddTokenExchange 注册。
对等服务地址在基础 `appsettings.json` 里写集群服务名（不带端口），`localhost` 只写在 Development 配置；部署配置只放指向 Identity 的启动引导地址，其余地址与约定不一致时再覆盖。同一下游有多个客户端时用 `configSectionPath` 共用地址节，认证节按客户端名各自配置。
TokenExchange 的 Audience 与 Scope 都必须显式填写，Scope 填签发方为目标资源登记的那一个 scope，只能一个值；Token Exchange 只接受单个 scope、映射单个资源，填空格分隔的多值会被拒绝（按远端故障默认 502）：含未登记的 scope 答 invalid_scope，有未获授的答 invalid_request，都已登记且获授时按单 scope 约束答 invalid_target。机器调用的 Scope 才可以是空格分隔的多值。交换被拒为 invalid_grant 表示 Identity 不再接受本人凭据（会话结束、账号停用），框架抛 `AuthenticationRequiredException`，默认 401，前端整页重新登录；业务代码不要捕获它。

交换 JWT 有效期 120 秒且不超过 subject exp；进程内 `IMemoryCache` 按官方客户端返回的到期时间提前 10 秒失效，键含完整 subject 摘要，不把 Bearer 写入 Redis。没有真实用户令牌时拒绝委托，不回退为机器身份。401 清除缓存，重试由业务层按幂等性决定。

## 发布本服务的 Client 包

`src/AiRelay.Client` 直接引用 `Refit` 17 以启用接口源生成器，DTO 独立于服务内部程序集。新增接口经 Refit 特性声明，并由 `AddRefitServiceClient` 注册，以统一还原远端异常。服务客户端框架携带 `Refit.HttpClientFactory.Reflection` 和 `Refit.Reflection`。Client 注册返回 `IHttpClientBuilder`，由消费宿主选择机器认证或用户交换。以 NuGet 发布并按服务版本升级。

服务同时提供机器端点与用户端点时，按认证方式拆分 Refit 接口与命名客户端，各给一个注册入口；框架要求每个命名客户端只挂一种认证，单模式服务不预建两套接口。拆出的第二个入口用同一个 `configSectionPath` 共用地址节，见[Identity 与资源服务对接](#identity-与资源服务对接)的配置说明。

认证变更需运行本项目已配置的认证与服务调用集成测试，并在部署环境验证跨服务 Token Exchange 正反例、租户成员关系与用户资料一致性。
