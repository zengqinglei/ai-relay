# AiRelay 文档

仅记录源码、配置、测试、Git、CI 无法表达的知识。

## 按任务读取

跨类取并集；`standards/` 见表，其余按主题读。

| 任务 | 必读 | 按需 |
| --- | --- | --- |
| 后端功能或修复 | [通用约定](standards/coding-common.md)、[后端](standards/coding-backend.md)、[测试](standards/testing.md) | 改接口、分页排序或输入验证读 [API](standards/api.md)，批量或统计接口另读 [批量与统计](standards/api-batch-statistics.md)；设置项读 [设置](standards/settings.md)，后台或周期任务读 [后台任务](standards/background-jobs.md)；认证、权限、租户或工作区读 [认证与授权](standards/auth.md)；调用其他服务读 [服务间调用](standards/service-invocation.md)；远端测试读 [容器](standards/testing-containers.md) |
| 调整后端目录 | [后端目录规则 §2](standards/coding-backend.md#2-分层与目录)、[项目目录](standards/project-structure.md) | 按影响面读取测试与相关专题 |
| 前端功能或修复 | [通用约定](standards/coding-common.md)、[前端](standards/coding-frontend.md)（含会话读取与首屏性能）、[测试](standards/testing.md) | 改界面读 [界面/确认框](standards/frontend-ui.md)，按内容读 [列表工具栏、表格与详情](standards/frontend-lists.md)、[表单](standards/frontend-forms.md)（提交校验、时间点与读屏状态）、[导航](standards/frontend-navigation.md)（新页、菜单、外壳与系统切换）、[路由守卫与历史恢复](standards/frontend-routing.md)、[时间、按日筛选、图表与推送](standards/frontend-data.md)，设置偏好读 [设置](standards/settings.md)；加组件、升级 Spartan 读 [Spartan 维护](standards/frontend-spartan.md) |
| 全栈功能 | 以上两行必读的并集与 [API](standards/api.md) | 同上两行 |
| 新增界面文案 | [通用约定](standards/coding-common.md)、[前端](standards/coding-frontend.md)、[前端多语言](standards/frontend-i18n.md)；只改文案由词条闸门验证，不读测试规范 | 校验提示读 [表单](standards/frontend-forms.md) |
| 只审查代码 | 改动所属任务行的必读文档（全栈改动按全栈功能行） | 改动触及的专题 |
| CI、部署、私有化、迁移或回滚 | [部署](deploy/README.md) | [CI 关卡](standards/testing.md#11-完整验证由谁承担)、 [配置查找与覆盖](deploy/configuration.md#配置键的查找与覆盖)、[配置差异](standards/settings.md#部署配置只写差异)、[技术栈](standards/tech-stack.md) |
| 遥测配置与排障 | [遥测导出](deploy/configuration.md#遥测导出) | 业务指标与 Worker 接入读 [后端 §7](standards/coding-backend.md#7-异常与日志) |
| AI Relay 2.0 新装、升级及退回 | [安装与停机升级](operations/runbooks/relay-v2.md) | [决定记录](project/relay-backend.md) |
| 证书轮换、数据库升级等运维操作 | [运维手册](operations/runbooks/)中对应的一份 | |
| 线上查询、客户问题排查、数据修正、事件复盘 | 项目 Skill 的运维操作流程 | [部署](deploy/README.md) |

代理与数据兼容规则见[代理后端决定记录](project/relay-backend.md)。

## 规范归属

`standards/` 是模板提供的工程规范基线，随模板更新，项目内不改写。项目自己的规则写入 `project/{topic}.md`，与 `standards/` 冲突时以它为准。

业务规则、模块契约、运维手册与可复用查询分别写入 `requirements/`、`modules/`，以及 `operations/` 下的 `runbooks/`、`queries/`；除模板自带手册外，首次有内容时创建并登记到上表；事实只维护一处。

`specs/` 与 `operations/` 下的 `data-fixes/`、`incidents/` 是按日期命名的依据文档，仅追溯时读，不登记到本索引。
