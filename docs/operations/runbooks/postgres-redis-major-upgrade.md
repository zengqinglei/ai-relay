# PostgreSQL 与 Redis 大版本升级

AI Relay 2.0 的生产 Compose 默认使用 PostgreSQL 15 和 Redis 7。先按[停机升级手册](relay-v2.md)在原卷完成应用升级并验收。数据库主版本另选维护窗口。只有添加 `docker-compose.pg18.yml` 时才挂用新卷 `pgdata-18`，挂载点为 `/var/lib/postgresql`。PG18 官方镜像的数据目录为 `/var/lib/postgresql/18/docker`。禁止将 PG15 原卷直接交给 PG18。Redis 版本变更另行安排，换回旧版本前需还原升级前的 Redis 数据。

在项目根目录操作，沿用原 COMPOSE_PROJECT_NAME、环境文件和原卷名。下面按 1.x 升级项目给出命令。常规 PG15 安装若未用外部卷则在第一条函数中去掉升级覆盖文件。

```bash
relay_pg15() { docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.upgrade.yml "$@"; }
relay_pg18() { docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.pg18.yml "$@"; }
```

Compose 给卷名加项目名前缀，下文的 `<旧 PG 卷>`、`<Redis 卷>` 指实际卷名，升级前用 `docker inspect $(relay_pg15 ps -q db) $(relay_pg15 ps -q redis) --format '{{range .Mounts}}{{.Name}} {{end}}'` 记下。按下面的顺序操作，不要在导入之前启动整套服务：

1. 停止写入：只保留旧的 `db` 与 `redis`，其余服务全部停掉（`relay_pg15 stop $(relay_pg15 config --services | grep -vxE 'db|redis')`），另行部署的迁移、恢复作业也一并停掉。
2. 备份 Redis。选择已知代表键，记录其存在性供事后核对。Data Protection 密钥也存在 Redis 中，使用 `exists` 核对，不输出值。
   然后 `relay_pg15 stop redis`，备份卷：`docker run --rm -v <Redis 卷>:/data -v "$PWD":/backup alpine tar czf /backup/redis-data.tgz -C /data .`。
3. 列出要迁移的库：`relay_pg15 exec db psql -U postgres -Atc "select datname from pg_database where not datistemplate and datname <> 'postgres'"`。默认只有业务库 `AiRelay`；独立库租户与控制库在同一台服务器上时，这里还会列出租户库。
4. 逐库导出为归档格式，并另存 `deploy/.env` 等机密：`relay_pg15 exec -T db pg_dump -U postgres -Fc <库名> > <库名>.dump`。角色不在库的导出里：模板只用 `postgres` 与应用角色（`APP_DB_USER`），新库由初始化脚本按同样的环境变量重建；手工另建过角色的，用 `relay_pg15 exec -T db pg_dumpall -U postgres --roles-only --no-role-passwords > roles.sql` 保存定义，在新库按需创建并从密钥管理系统配置口令。
5. 用 `relay_pg15 stop db` 停旧库，保留原卷。确认项目中没有使用过目标卷，再运行 `relay_pg18 up -d --wait db`。用 `docker inspect ai-relay-db --format '{{range .Mounts}}{{println .Name .Destination}}{{end}}'` 确认实际挂载的是全新 PG18 卷。核对源卷与目标卷不同、镜像主版本为 18 且目标库为空，任何一项不符就停止。
6. 导入：业务库已由初始化脚本创建，清掉初始内容后导入，`relay_pg18 exec -T db pg_restore -U postgres --clean --if-exists --exit-on-error -d AiRelay < AiRelay.dump`；其他库连库一起建，`relay_pg18 exec -T db pg_restore -U postgres --create --exit-on-error -d postgres < <库名>.dump`。
7. 核对后放行：抽查关键表的行数，用应用角色连接业务库读写一次；`relay_pg18 up -d redis` 后逐个核对第 2 步的代表键，`dbsize` 只作辅助；最后 `relay_pg18 up -d` 启动其余服务，确认健康检查通过、已登录的会话照常可用。
8. 回退：先像第 1 步一样停掉所有写入方。PostgreSQL 在放行写入之前，把 `db` 换回旧镜像与 `<旧 PG 卷>` 就回到升级前的数据；放行之后旧卷已经落后，不能无损回退，只能从新库的备份恢复。Redis 回退先 `relay_pg18 stop redis`，确认已停止后把 `redis-data.tgz` 解回 `<Redis 卷>`，再用 7 启动并核对代表键，不要在运行中的 Redis 卷上解包，也不能只把镜像标签换回去。整套换回旧 compose 文件时，两项都要做，核对通过后再放行应用。
9. 清理：新库稳定运行、备份就绪后，再 `docker volume rm <旧 PG 卷>`。

本机开发库用 `docker compose -f deploy/docker-compose.dev.yml` 调用，库名是 `airelay`，没有 backend 与应用角色，Redis 也不挂卷。旧卷 `dev-pgdata` 里的数据需要保留时，先停掉本机运行的 API 与迁移、恢复进程，再按上面第 3–6 步导出、`up -d db`、导入（业务库换成 `airelay`），核对后重新 `dotnet run`；不需要就直接删除该卷（同样带项目名前缀）。
