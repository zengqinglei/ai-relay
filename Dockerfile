# syntax=docker/dockerfile:1
# -----------------------------------
# Stage 1: Build Frontend (Angular)
# -----------------------------------
# 取当前 Node LTS；Angular CLI 要求 Node ^22.22.3、^24.15.0 或 >=26。
FROM node:24-alpine AS frontend-build
WORKDIR /app

# 锁定文件是前端构建的唯一依赖基线。
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm,sharing=shared npm ci --ignore-scripts --no-audit

# 复制源代码并构建；前端以相对路径访问同源 API，不注入独立 API 地址
COPY frontend/ ./
RUN npm run build -- --configuration=production

# -----------------------------------
# Build Backend (.NET)
# -----------------------------------
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS backend-restore
WORKDIR /src

# 先拷还原输入。私有源配置可放在 backend/NuGet.Config，本地包源可放在 backend/.local-feed/。
# 包也需写入可导出的层，新的 builder 命中还原层时仍能用 --no-restore 发布。
ENV NUGET_PACKAGES=/opt/nuget/packages
COPY --parents backend/Directory.*.props backend/Directory.Build.[rt]* backend/[Nn]u[Gg]et.[Cc]onfig backend/[.]local-feed/*.nupkg backend/src/**/*.csproj ./
RUN --mount=type=cache,target=/root/.local/share/NuGet/http-cache,sharing=shared \
    --mount=type=cache,target=/tmp/NuGetScratchroot,sharing=shared \
    export NUGET_SCRATCH=/tmp/NuGetScratchroot \
    && dotnet restore backend/src/AiRelay.Api/AiRelay.Api.csproj \
    && dotnet restore backend/src/AiRelay.DbMigrator/AiRelay.DbMigrator.csproj

FROM backend-restore AS backend-source
COPY --parents backend/[.]editorconfig backend/src/ ./
# 发布身份由流水线传入。APP_VERSION 写入程序集版本，APP_REVISION 写入运行镜像标签。
ARG APP_VERSION=1.0.0

FROM backend-source AS api-build
WORKDIR "/src/backend/src/AiRelay.Api"
RUN dotnet publish "AiRelay.Api.csproj" -c Release --no-restore -o /app /p:UseAppHost=false /p:Version=$APP_VERSION

FROM backend-source AS migrator-build
WORKDIR "/src/backend/src/AiRelay.DbMigrator"
RUN dotnet publish "AiRelay.DbMigrator.csproj" -c Release --no-restore -o /app /p:UseAppHost=false /p:Version=$APP_VERSION

# -----------------------------------
# Migrator Runtime Image
# -----------------------------------
# DbMigrator 引用 Microsoft.AspNetCore.App，运行镜像必须包含 ASP.NET Core 共享框架。
FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS migrator
ARG APP_VERSION=1.0.0
ARG APP_REVISION=
LABEL org.opencontainers.image.version=$APP_VERSION org.opencontainers.image.revision=$APP_REVISION
WORKDIR /app
COPY --from=migrator-build /app .
# 以镜像自带的非 root 用户（UID 1654）运行；程序目录只读即可
USER $APP_UID
ENTRYPOINT ["dotnet", "AiRelay.DbMigrator.dll"]

# -----------------------------------
# API Runtime Image
# -----------------------------------
FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS api
ARG APP_VERSION=1.0.0
ARG APP_REVISION=
LABEL org.opencontainers.image.version=$APP_VERSION org.opencontainers.image.revision=$APP_REVISION
WORKDIR /app

EXPOSE 8080

# 拷贝后端构建结果
COPY --from=api-build /app .

# 拷贝前端构建结果到后端的 wwwroot 目录，让 ASP.NET Core 直接托管静态 SPA 文件
# Angular >= 17 生产构建会输出到 dist/<project>/browser 目录
COPY --from=frontend-build /app/dist/airelay-web/browser ./wwwroot

# 以镜像自带的非 root 用户（UID 1654）运行：程序与静态文件只读；挂进来的证书要对它可读，
# 用文件目录保存 Data Protection 密钥时该目录要对它可写（见 docs/deploy/README.md）
USER $APP_UID
ENTRYPOINT ["dotnet", "AiRelay.Api.dll"]
