using System.Text;
using System.Text.Json;
using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.OpenApplications;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Infrastructure.Persistence;
using Leistd.ExceptionHandling;
using Microsoft.EntityFrameworkCore;

namespace AiRelay.DbMigrator.Runners;

/// <summary>按服务访问清单登记服务 API、内部服务客户端与授权：默认只读预演，<c>--apply</c> 才写入。</summary>
/// <remarks>
/// <para>预演只读：OIDC 表还不存在时按「空目录 + 内置定义」计算；库里缺内置行时，内置行列为待新建，不写库。</para>
/// <para>应用顺序：先执行现有的 schema 迁移，再只对齐固定 scope（含内置 API），最后在一个事务里整份校验并应用清单。
/// 清单里同名的旧镜像行在这个事务里接管；清单被拒绝时旧行保持原样。
/// schema 迁移与清单数据是两个事务边界。新建客户端的密钥只在这里打印一次。</para>
/// <para>控制库连接沿用 API 的配置；<c>ConnectionStrings:MigrationTarget</c> 只迁业务 schema，执行清单时不要设置。</para>
/// </remarks>
internal sealed class ServiceAccessManifestRunner(
    DatabaseMigrationRunner migrationRunner,
    OpenIddictDbContext openIddictDbContext,
    BuiltInScopeAligner scopeAligner,
    ServiceAccessManifestApplier applier)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    /// <param name="path">清单文件。</param>
    /// <param name="apply">false 只预演，不写库。</param>
    /// <param name="cancellationToken">取消令牌。</param>
    /// <returns>退出码与要打印的报告。</returns>
    public async Task<(int ExitCode, string Output)> RunAsync(string path, bool apply, CancellationToken cancellationToken = default)
    {
        ServiceAccessManifestDto manifest;
        try
        {
            manifest = JsonSerializer.Deserialize<ServiceAccessManifestDto>(await File.ReadAllTextAsync(path, cancellationToken), JsonOptions)
                ?? throw new JsonException("The manifest is empty.");
        }
        catch (Exception exception) when (exception is JsonException or IOException)
        {
            return (2, $"Cannot read the service access manifest '{path}': {exception.Message}");
        }

        var output = new StringBuilder();
        try
        {
            if (!apply)
            {
                // 直接看预演要读的 scope 表在不在：库还没迁移时去查迁移历史会留下一条失败的 SQL 日志
                var scopeTable = $"\"{DatabaseSchema.Name}\".\"OpenIddictScopes\"";
                var migrated = await openIddictDbContext.Database
                    .SqlQuery<bool>($"SELECT to_regclass({scopeTable}) IS NOT NULL AS \"Value\"")
                    .SingleAsync(cancellationToken);
                var preview = migrated ? await applier.PreviewAsync(manifest, cancellationToken) : applier.PreviewEmpty(manifest);
                output.AppendLine("=== Dry run: service access manifest ===");
                if (!migrated)
                    output.AppendLine("The OIDC tables do not exist yet: compared against an empty catalog with the built-in APIs.");
                Write(output, preview);
                output.AppendLine("Dry run complete. No change was applied. Re-run with --apply to execute.");
                return (0, output.ToString());
            }

            var migration = await migrationRunner.RunAsync(apply: true, cancellationToken);
            output.AppendLine($"Schema migrations applied to {migration.Plans.Count(plan => plan.PendingMigrations.Count > 0)} target(s).");
            await scopeAligner.AlignFixedScopesAsync(cancellationToken);

            var result = await applier.ApplyAsync(manifest, cancellationToken);
            output.AppendLine("=== Service access manifest applied ===");
            Write(output, result.Preview);
            foreach (var secret in result.Secrets)
                output.AppendLine($"  secret for {secret.ClientId}: {secret.ClientSecret}");
            if (result.Secrets.Count > 0)
                output.AppendLine("The secrets above are shown only once. Hand them to the callers now.");
            return (0, output.ToString());
        }
        catch (BusinessException exception)
        {
            // 整份拒绝：错误码与界面编辑一致，消息里带出违规的项
            return (1, $"The manifest was rejected ({exception.Code}): {exception.Message}. Nothing was applied.");
        }
    }

    private static void Write(StringBuilder output, ServiceAccessPreviewOutputDto preview)
    {
        if (preview.Created.Count + preview.Aligned.Count == 0)
            output.AppendLine("No change: the environment already matches the manifest.");
        foreach (var item in preview.Created)
            output.AppendLine($"  create {item.Kind} {item.Name}");
        foreach (var item in preview.Aligned)
        {
            output.AppendLine($"  align  {item.Kind} {item.Name}");
            foreach (var change in item.Changes)
                output.AppendLine($"           {change.Field}: {change.Current ?? "(none)"} -> {change.Desired ?? "(none)"}");
        }

        foreach (var item in preview.Extra)
            output.AppendLine($"  extra  {item.Kind} {item.Name} (not in the manifest; kept)");
    }
}
