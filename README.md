# AI Relay

> **2.0 正在开发中，本分支不能用于部署。** 预览界面使用模拟数据，后端业务仍在迁移。

AI Relay 为 Claude、Gemini、OpenAI 和 Antigravity 等模型服务提供统一代理入口，集中管理上游账号、分组、订阅和调用用量。

2.0 骨架来自 [Leistd v2.1.0-beta.284](https://github.com/zengqinglei/leistd-net/tree/v2.1.0-beta.284)，生成参数见 [来源记录](.leistd/template.json)。[代理契约](contracts/proxy/README.md) 用于后续后端迁移对照。

基于 .NET 10 和 Leistd.* 组件构建的应用，后端采用 Domain、Application、Infrastructure、Api 四层结构。
前端使用 Angular 22。

## 项目结构

```text
AiRelay/
|-- backend/                 # .NET 后端
|-- frontend/                # Angular 前端
|-- deploy/                  # Docker Compose 配置
|-- docs/                    # 项目规范与按需沉淀文档
|-- scripts/                 # 完整回归入口 verify.ps1 与静态检查脚本（Python 3）
|-- .agents/skills/          # 跨工具项目 Skill
|-- .github/workflows/       # CI 薄壳，调用 scripts/verify.ps1，默认分支通过后发布镜像
`-- Dockerfile
```

## 已启用能力

- EF Core 数据访问、审计字段、软删除、仓储与应用服务基座。
- 本地账号、登录、注册和 Cookie 认证。
- 用户、角色、权限以及超级管理员授权模型。
- OpenIddict OAuth 2.0/OIDC Server。
- GitHub、Google 等外部身份提供方登录。
- SMTP 邮件发送、邮箱验证与邮件设置；开启通知时包含通知邮件渠道。
- 后端按 culture 本地化。
- 前端多语言资源与运行时语言切换。

- 仅宿主作用域：业务数据保留 nullable TenantId 与审计字段，认证入口拒绝租户身份。
- 内置操作记录存储、查询、导出及归档；成功记录随业务事务持久化。

## 本地运行

### 后端

```bash
docker compose -f deploy/docker-compose.dev.yml up -d
cd backend
dotnet run --project src/AiRelay.DbMigrator -- --apply   # 首次启动前、拉到新迁移后
dotnet run --project src/AiRelay.Api
```

配置分层与 user-secrets、迁移预演、开发依赖与健康检查见 [后端说明](backend/README.md)。

### 前端

```bash
cd frontend
npm ci
npm start
```

浏览器打开 `http://localhost:4200`，开发代理与 Mock 见 [前端说明](frontend/README.md)。

## 验证

完整回归（随包静态检查、构建、全部测试）只有一个入口，本地与 CI 共用；需要 Docker（集成测试），步骤清单用 `-List` 查看：

```bash
pwsh scripts/verify.ps1
```

运行前提、何时跑全量以及编辑中按改动收窄的命令见 [测试规范](docs/standards/testing.md#11-完整验证由谁承担)。

## AI 协作

项目级 [协作 Skill](.agents/skills/leistd-project-workflow/SKILL.md) 按任务加载开发、验证或环境交付 reference。[项目文档入口](docs/README.md)、源码、配置和测试提供工程事实。

[Codex](https://developers.openai.com/codex/skills) 等原生发现 `.agents/skills/` 的 AI CLI 直接使用。[Claude Code](https://code.claude.com/docs/en/skills#where-skills-live) 读取 `.claude/skills/`：在项目根建一次目录链接并提交到项目仓库，此后克隆、新建工作树即可用，修改或新增 Skill 无需同步：

```bash
mkdir -p .claude && ln -s ../.agents/skills .claude/skills
```

Windows 需开启开发者模式并设置 `git config --global core.symlinks true`，在项目根执行 `mklink /D .claude\skills ..\.agents\skills`；未开启时检出的 `.claude/skills` 是一个文本文件，按此命令重建即可。不要用 `npx skills add ./.agents/skills --agent claude-code` 生成适配：源目录就是 `.agents/skills` 时它复制而不链接，副本不随项目 Skill 更新。AI CLI 完全不支持 Skill 时，在当前会话中明确要求它先读取 `.agents/skills/leistd-project-workflow/SKILL.md`。

使用 `Leistd.*` 组件时，按 [后端说明](backend/README.md#leistd-框架-api) 定位当前 NuGet 包版本的文档和 XML，不根据模型记忆猜测 API。

## 部署

```bash
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.override.yml up --build
```

生产部署前应确认数据库迁移、密钥、管理员密码、HTTPS、健康检查和回滚方案；变量清单、迁移预演与已部署版本的确认方式见[部署说明](docs/deploy/README.md)。
