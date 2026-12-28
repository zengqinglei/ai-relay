<div align="center">

# AI-Relay

**🚀 现代化的 AI 大模型代理服务 | 多供应商统一接入、智能调度与精细化运营中心**

[![Container Image](https://img.shields.io/badge/ghcr.io-zengqinglei%2Fai--relay-181717?logo=github)](https://github.com/zengqinglei/ai-relay/pkgs/container/ai-relay)
[![License](https://img.shields.io/github/license/zengqinglei/ai-relay)](LICENSE)
[![GitHub Stars](https://img.shields.io/github/stars/zengqinglei/ai-relay)](https://github.com/zengqinglei/ai-relay/stargazers)
[![Docker](https://img.shields.io/badge/docker-ready-brightgreen.svg)](https://hub.docker.com/r/zengql/ai-relay/tags)

AI-Relay 通过 Angular 21 + .NET 10 + PostgreSQL + Redis 组合，实现 Claude/Gemini/OpenAI/Antigravity 兼容 API 代理、智能负载均衡、实时监控与自动化管理，帮助团队安全、可观测地管理多家 AI 服务商。

[在线预览 (Mock)](https://zengqinglei.github.io/ai-relay/#/auth/login) · [快速开始](#-快速开始) · [使用文档](#-开始使用)

</div>

---

## 📑 目录

<table>
<tr>
<td width="50%">

**快速导航**
- 🎯 [项目概述](#-项目概述)
- ⚡ [核心功能](#-核心功能)
- 🚀 [快速开始](#-快速开始)
- 🏗️ [架构说明](#️-架构说明)

</td>
<td width="50%">

**使用指南**
- 💻 [本地开发](#-本地开发)
- 📖 [开始使用](#-开始使用)
- ⚙️ [配置说明](#️-配置说明)
- ❓ [常见问题](#-常见问题)

</td>
</tr>
</table>

## 🎯 项目概述

AI-Relay 是一个现代化的主流 AI 大模型代理服务。它能提供多种智能代理能力，旨在帮助您在各种应用中更有效地使用大模型，目前已经支持的主流模型厂商如下：

- **Claude**（官方：OAuth、Api Key 模式：支持接入各种中转站）
- **Gemini**（官方：OAuth、Api Key 模式：官方以及各种中转站）
- **OpenAI**（官方：OAuth、Api Key 模式：官方以及各种中转站）
- **Antigravity**（官方反代）

**🌊 无缝瀑布流与弹性路由机制 (Waterfall Routing & Pools)**

当客户端将请求投递至网关时，网关不仅能够无感接管多种客户端（OpenClaw、Codex CLI、Gemini 官方插件），还可以实现极具弹性的调度：
- **同模混合 (Same-Model Pooling)**：为一个 API Key 绑定多个持有 Claude Opus 的账号分组。当一个账号遇到高并发、Rate Limit 或内部网络异常时，系统瞬间在资源池内重试或平滑切号，前端零感知。
- **跨模兜底 (Cross-Model Failover)**：允许你在订阅时，将优先级 1 设置为 Claude 资源池，优先级 2 设置为 OpenAI 资源池。当 Claude 全线崩溃或受限时，**Ai-Relay 会将 Anthropic API 请求即时无缝同构转化 (Protocol Translation) 为 OpenAI 协议**，直接调用备用池的 GPT-4 充当兜底，实现史无前例的降级容灾体验！

## ⚡ 核心功能

- 🌊 **瀑布流寻址与无缝容灾 (Waterfall Failover)**：独创式瀑布流路由引擎，API Key 可按优先级（Priority）无缝串联多个"资源池"：
  - **跨平台穿透降级**：当第一优先级资源池（如 Claude 池）触发限流、宕机或额度耗尽时，系统自动安全穿透至下一优先级备用池（如 OpenAI / Gemini 池）实施兜底。
  - **动态智能校验**：路由层具备“原子化检测”能力，对并发满载或异常的节点快速跳过，保障服务 99.99% 的高可用性。
- 🤖 **资源池内负载均衡**：支持资源池内部多种调度策略：
  - 动态自适应并发选号
  - 成本优先与加权随机
  - 多模态/长文本粘性会话 (Sticky Session)
- 🧩 **多平台合流代理**：零侵入式兼容接入 Claude、Gemini、OpenAI、Antigravity，底层差异在网关层完成统一平扫与协议同构。
- 🛡️ **资源池 (Pools) 抽象**：将单薄的 API Account 打包为富能力的“资源池”，支持混合模式（同平台多账号备用/跨平台多模型混编）。
- 📊 **实时观测台**：仪表盘详尽追踪 Token 过境情况、每小时耗时分布、错误率，实时掌握系统链路生命指征。
- 🔑 **下游订阅分发**：以 API Key 为粒度颁发通行证，提供额度管控、独立算账与时效强控。

## 🚀 快速开始

### 环境要求

- Docker 与 Docker Compose（推荐使用最新版本）
- PostgreSQL 14+：512+ MB, 0.2+ 核
- Redis 7+：64+ MB, 0.1+ 核
- 可选（本地开发）：Node.js 20+，.NET SDK 10

### 最低配置要求

- **CPU**：0.2+ 核
- **内存**：256+ MB
- **硬盘**：128+ MB

### 🐳 Docker Compose 部署（✨ 推荐方式）

Docker Compose 是**首选部署方式**，自动配置数据库、Redis 和应用服务，无需手动安装依赖，适合生产环境快速部署。

1. **下载配置文件**

   ```bash
   # 下载 docker-compose.yml
   wget https://raw.githubusercontent.com/zengqinglei/ai-relay/main/deploy/docker-compose.yml
   ```

2. **编辑环境变量**

   ```bash
   # 编辑配置文件
   nano docker-compose.yml
   ```

   **必须修改的配置项**：
   - `ENCRYPTION_KEY`：启动 Compose 前在部署环境中设置。新部署请[生成并保存密钥](#api-key-加密密钥)，已有数据库请先确认原密钥或按下文轮换。
   - `DefaultAdmin__Password`：管理员密码
   - `Jwt__SecretKey`：JWT 密钥（至少 32 字符）
   - `ConnectionStrings__Default`：PostgreSQL 连接字符串

   **可选配置**
   - `ConnectionStrings__Redis` 用于配置 Redis 连接字符串，支持缓存、分布式锁和账号并发控制。

3. **启动服务**

   ```bash
   # 启动所有服务
   docker-compose up -d

   # 查看服务状态
   docker-compose ps

   # 查看日志
   docker-compose logs -f backend
   ```

4. **访问应用**

   - **管理后台**：`http://localhost:8080`
   - 使用配置的管理员账号登录

### 🐋 Docker 部署

先通过密钥管理器向当前环境注入 `Encryption__Key`，再将其传入容器。

```bash
docker run -d \
  --name ai-relay \
  -p 8080:8080 \
  -e TZ=Asia/Shanghai \
  -e ASPNETCORE_ENVIRONMENT=Production \
  -e Encryption__Key \
  -e ConnectionStrings__Default="Host=your-db-host;Database=AiRelay;Username=postgres;Password=YourPassword;GSS Encryption Mode=Disable" \
  -e ConnectionStrings__Redis="your-redis-host:6379,password=YourRedisPassword" \
  -e DefaultAdmin__Password="YourAdminPassword" \
  -e Jwt__SecretKey="YourSecretKey-MinimumLength32Characters!" \
  ghcr.io/zengqinglei/ai-relay:latest
```

## 🏗️ 架构说明

### 技术栈

**前端**
- Angular 21 + PrimeNG 21
- Tailwind CSS 4
- TypeScript

**后端**
- .NET 10 + ASP.NET Core
- Entity Framework Core
- PostgreSQL 15+
- Redis 7+

**部署**
- Docker + Docker Compose
- Kubernetes（可选）

### 高层架构

```
客户端 / CLI / 第三方系统
        │
        ▼
ASP.NET Core API (中继服务)
        │
        ├─ 认证与授权 (JWT)
        ├─ 账户管理与分组
        ├─ 智能调度引擎
        ├─ 熔断器与故障转移
        └─ 监控与统计
        │
多供应商 (Claude / Gemini / OpenAI / Antigravity) + PostgreSQL + Redis
```

### 核心组件

1. **认证层**：JWT Token 验证，支持自定义 API Key
2. **调度引擎**：根据权重、优先级、健康状态选择最佳供应商
3. **熔断保护**：自动检测故障并切换到备用供应商
4. **监控系统**：实时统计 Token 使用、成本与请求状态
5. **缓存层**：Redis 缓存热点数据，提升响应速度

## 💻 本地开发

本地开发环境搭建：

- **前端项目启动**：参考 [frontend/README.md](frontend/README.md)
- **后端项目启动**：参考 [backend/README.md](backend/README.md)

## 📖 开始使用

Ai-Relay 采用 **协议自动寻址 (Protocol Interception)** 机制。无论您的下游客户端使用何种协议（Anthropic / Google / OpenAI / Antigravity），Ai-Relay 都会自动拦截并根据您在“订阅管理”中配置的 **资源池瀑布流** 进行动态分发。

### 统一网关地址 (Base URL)
所有客户端统一指向：`http://your-server-ip:5240`

### Claude 客户端集成
**方式一**（推荐）：`~/.claude/settings.json`

```json
{
  "env": {
    "ANTHROPIC_AUTH_TOKEN": "sk-xxx...",
    "ANTHROPIC_BASE_URL": "http://localhost:5240"
  }
}
```

**方式二**：环境变量

```powershell
# Windows PowerShell
$env:ANTHROPIC_BASE_URL = "http://localhost:5240"
$env:ANTHROPIC_AUTH_TOKEN = "sk-xxx..."
```

```bash
# Linux/macOS
export ANTHROPIC_BASE_URL="http://localhost:5240"
export ANTHROPIC_AUTH_TOKEN="sk-xxx..."
```

### Gemini CLI

**方式一**（推荐，各操作系统通用）：`~/.gemini/.env`

账户 OAuth 方式，享受官方每日 1000 次免费配额：

```env
GEMINI_MODEL="gemini-3-pro-preview"
CODE_ASSIST_ENDPOINT="http://localhost:5240"
GOOGLE_CLOUD_ACCESS_TOKEN="sk-xxx..."
GOOGLE_GENAI_USE_GCA="true"
```

Api Key 方式：

```env
GEMINI_MODEL="gemini-3.1-pro-preview"
GOOGLE_GEMINI_BASE_URL="http://localhost:5240"
GEMINI_API_KEY="sk-xxx..."
```

### Codex CLI

在 `~/.codex/config.toml` 文件开头添加以下配置：

```toml
model_provider = "airelay"
model = "gpt-5.2"
model_reasoning_effort = "high"
disable_response_storage = true
preferred_auth_method = "apikey"

[model_providers.airelay]
name = "airelay"
base_url = "http://localhost:5240"  # 根据实际填写你服务器的 IP 地址或者域名
wire_api = "responses"
requires_openai_auth = true
```

在 `~/.codex/auth.json` 文件中配置 API 密钥：

```json
{
  "OPENAI_API_KEY": "订阅管理创建的 Api Key"
}
```

### OpenClaw

配置文件：`~/.openclaw/openclaw.json`

```json
{
  "models": {
    "mode": "merge",
    "providers": {
      "ai-relay-claude": {
        "baseUrl": "http://localhost:5240",
        "apiKey": "sk-xxx...",
        "api": "anthropic-messages",
        "models": [
          {
            "id": "claude-opus-4-6",
            "name": "claude-opus-4-6 (Custom Provider)",
            "reasoning": false,
            "input": ["text", "image"],
            "contextWindow": 200000
          }
        ]
      },
      "ai-relay-openai": {
        "baseUrl": "http://localhost:5240",
        "apiKey": "sk-xxx...",
        "api": "openai-completions",
        "models": [
          {
            "id": "gpt-5.4",
            "name": "gpt-5.4 (Custom Provider)",
            "reasoning": false,
            "input": ["text", "image"],
            "contextWindow": 128000
          }
        ]
      }
    }
  }
}
```

## ⚙️ 配置说明

### 核心环境变量

| 变量                          | 默认值      | 说明                                                      |
| ----------------------------- | ----------- | --------------------------------------------------------- |
| `ASPNETCORE_ENVIRONMENT`      | `Production` | 运行环境（Development/Production）                        |
| `Encryption__Key` | 部署时提供 | 当前 API Key 加密密钥，Compose 读取必填变量 `ENCRYPTION_KEY` |
| `Encryption__PreviousKey` | 未设置 | 仅轮换时设置，Compose 读取 `ENCRYPTION_PREVIOUS_KEY` |
| `Encryption__IncludeFallbackKey` | `false` | 仅轮换旧版固定回退数据时开启，Compose 读取 `ENCRYPTION_INCLUDE_FALLBACK_KEY` |
| `DefaultAdmin__Password`      | -           | **必须修改**：管理员密码                                  |
| `Jwt__SecretKey`              | -           | **必须修改**：JWT 密钥（至少 32 字符）                    |
| `ConnectionStrings__Default`  | -           | PostgreSQL 连接字符串                                     |
| `ConnectionStrings__Redis`    | -           | Redis 连接字符串（可选，用于缓存、分布式锁和账号并发控制） |
| `Serilog__MinimumLevel__Default` | `Information` | 日志级别（Verbose/Debug/Information/Warning/Error）    |

### API Key 加密密钥

**新部署**请为每套环境单独生成 32 字节随机密钥，使用 Base64 或 64 位十六进制字符串。以下命令将新密钥保存在当前 shell 变量中，不会打印到终端：

```bash
export ENCRYPTION_KEY="$(openssl rand -base64 32)"
```

请在首次启动前将密钥安全保存到密钥管理器，并验证备份能够恢复。所有实例和后续重启都必须使用同一把密钥。不要在启动脚本中重复生成，也不要将密钥提交到仓库或复制到日志中。**密钥丢失后，仅凭数据库备份无法恢复原有 API Key。**

**已有部署升级**时，如暂不轮换，请沿用原来显式配置的密钥。Compose 使用上表中的大写变量。直接部署使用 `Encryption__Key`、`Encryption__PreviousKey` 和 `Encryption__IncludeFallbackKey`，对应配置项 `Encryption:Key`、`Encryption:PreviousKey` 和 `Encryption:IncludeFallbackKey`。如果原部署使用旧版固定回退，请按下文轮换到独立密钥。

升级时保留原有 Compose 环境变量，逐项合入新配置，避免直接覆盖部署文件。若已有超级管理员，修改 `DefaultAdmin__Username` 不会重命名该用户或创建第二个管理员。没有超级管理员时，初始化程序会按配置的用户名查找用户，找到则提升权限，找不到则创建新管理员。

**轮换步骤（PostgreSQL）**

请先确认创建 API Key 时使用的版本和配置。不同版本创建的行可能使用不同的密钥。

- `v1.11.0` 及更早的 1.x 版本读取 `ENCRYPTION_KEY`。未设置时使用内置固定回退。轮换这些记录时开启 `IncludeFallbackKey` 即可，无需计算或填写回退值。
- 从 `v1.11.1` 起读取 `Encryption:Key`。`v1.11.1` 至 `v1.13.2` 的基础配置值不符合密钥格式，正常创建和验证 API Key 需要部署时显式配置。请从原部署环境的 `Encryption__Key` 或对应的密钥管理器取得原密钥。当前配置格式无效时，启动日志会提示设置 `Encryption__Key`。

1. 暂停写入，备份数据库，确认备份和原密钥均可恢复。
2. 生成并保存新密钥，在待启动的配置中填入 `Key`。若原来显式设置了密钥，将其填入 `PreviousKey`。若有固定回退记录，设置 `IncludeFallbackKey=true`（Compose 使用 `ENCRYPTION_INCLUDE_FALLBACK_KEY=true`）。两种来源可同时启用，一次完成轮换。新密钥不能与原密钥或固定回退相同。
3. 使用新镜像和待启动配置运行 `docker compose run --rm --no-deps backend --check-encryption`，或运行 `dotnet AiRelay.Api.dll --check-encryption`。保持 PostgreSQL 可访问。此操作仅开启只读事务，不迁移或启动服务。分别查看未删除行（active）及软删除行（deleted）的当前密钥（current）、原密钥（previous）、固定回退（fallback）和不可用（unavailable）计数，最多列出 20 个不可用行 ID。**仅在退出码为 0 时继续。** 有 fallback 行时须开启回退开关；有 unavailable 行时请核实原配置，再次预演。
4. **停止全部旧实例后再启动一个新实例，禁止滚动升级。** 新旧配置的实例不能同时提供服务。应用会在数据库迁移后、接收请求前轮换并校验全部 API Key，包括软删除记录。
5. 确认应用启动成功，使用原有 API Key 发起一次请求并验证结果。保留相同配置再次启动时，已完成轮换的行会跳过。
6. 移除 `PreviousKey`，关闭 `IncludeFallbackKey`，仅保留新密钥。用一致的配置重新启动所有实例，验证后恢复流量。旧备份仍需要原密钥，请按备份保留期妥善保管。

**失败退回**时保持流量暂停，停止全部实例。任一行验证失败都会回滚轮换事务并终止启动。如需退回，请恢复轮换前的数据库备份和原部署配置，换回原密钥（原来使用固定回退时恢复原版本的未设置状态），移除 `PreviousKey` 和 `IncludeFallbackKey`，再启动原版本并验证。

### PostgreSQL 连接字符串格式

```bash
Host=localhost;Port=5432;Database=AiRelay;Username=postgres;Password=YourPassword;GSS Encryption Mode=Disable
```

### Redis 连接字符串格式

Compose 内置 Redis 通过内部网络访问，无需向宿主机映射端口。

```text
redis:6379,abortConnect=false
```

外部 Redis 如需密码和 TLS，请将以下示例中的地址和端口换成服务商提供的值，并通过部署环境注入 `REDIS_PASSWORD`。

```yaml
- ConnectionStrings__Redis=redis.example.com:6380,password=${REDIS_PASSWORD:?Set REDIS_PASSWORD},ssl=true,abortConnect=false
```

> **注意**：未配置 Redis 时，系统使用内存缓存和内存锁，锁仅在**单个进程内**互斥。多进程或多实例部署时请配置 Redis。
>
> 未配置 Redis 时，账号的“最大并发数”和排队等待均不生效，请求不会因达到上限而被拒绝或排队。需要限制账号并发时，单实例部署也要配置 Redis。


## 🤝 贡献指南

欢迎通过 Issue / PR 参与开发！提交前请确保：

- 代码符合项目规范
- 提交信息遵循 Conventional Commits
- 已通过本地测试

## 📜 许可证

本项目采用 [MIT License](LICENSE)，可自由使用与二次开发。

