using AiRelay.DbMigrator;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Infrastructure;
using AiRelay.Infrastructure.Shared.Security.Aes;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.Extensions.Options;
using AiRelay.DbMigrator.Runners;
using Leistd.DependencyInjection.DynamicProxy.Registration;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

// 默认只读预演，--apply 才写库。迁移是不可逆的生产数据变更，
// "跑一下看看"和"改掉生产库"不能是同一个动作。
var apply = false;
string? relayCommand = null;
var backupConfirmed = false;
Guid? resetTwoFactorUser = null;
Guid? resetTwoFactorTenant = null;
string? serviceAccessManifest = null;
for (var index = 0; index < args.Length; index++)
{
    var argument = args[index];
    switch (argument)
    {
        case "--upgrade-v1" or "--rotate-accounts" or "--rotate-api-keys" or "--clean-usage-headers":
            if (relayCommand != null) { Console.Error.WriteLine("Specify one migration command."); return 2; }
            relayCommand = argument;
            break;

        case "--backup-confirmed":
            backupConfirmed = true;
            break;

        case "--apply":
            apply = true;
            break;

        case "--reset-two-factor":
        case "--tenant":
            if (index + 1 >= args.Length || !Guid.TryParse(args[++index], out var resetId) || resetId == Guid.Empty)
            {
                Console.Error.WriteLine($"{argument} requires a non-empty GUID.");
                return 2;
            }
            if (argument == "--reset-two-factor")
            {
                if (resetTwoFactorUser.HasValue) { Console.Error.WriteLine("Duplicate --reset-two-factor."); return 2; }
                resetTwoFactorUser = resetId;
            }
            else
            {
                Console.Error.WriteLine("--tenant is unavailable in a host-only application.");
                return 2;
            }
            break;
        case "--service-access":
            if (index + 1 >= args.Length || string.IsNullOrWhiteSpace(args[index + 1]) || args[index + 1].StartsWith("--", StringComparison.Ordinal))
            {
                Console.Error.WriteLine("--service-access requires a manifest file path.");
                return 2;
            }
            if (serviceAccessManifest is not null) { Console.Error.WriteLine("Duplicate --service-access."); return 2; }
            serviceAccessManifest = args[++index];
            break;
        case "--help" or "-h":
            WriteUsage();
            return 0;

        default:
            // 不静默忽略：--aply 这类手误若被当成预演，本意是施加的人会以为已经施加了
            Console.Error.WriteLine($"Unknown argument: {argument}");
            WriteUsage();
            return 2;
    }
}

if ((relayCommand != null && (serviceAccessManifest != null || resetTwoFactorUser.HasValue)) ||
    (backupConfirmed && (relayCommand == null || !apply)))
{
    Console.Error.WriteLine("Run the upgrade or rotation separately. Use --backup-confirmed only with --apply.");
    return 2;
}
if (relayCommand != null && apply && !backupConfirmed)
{
    Console.Error.WriteLine("Back up the database and key ring, then pass --backup-confirmed.");
    return 2;
}

if (resetTwoFactorTenant.HasValue && !resetTwoFactorUser.HasValue)
{
    Console.Error.WriteLine("--tenant requires --reset-two-factor.");
    return 2;
}
if (serviceAccessManifest is not null && resetTwoFactorUser.HasValue)
{
    Console.Error.WriteLine("--service-access is a separate command; run it on its own.");
    return 2;
}
// 刻意不把 args 交给宿主：命令行配置提供程序会把 `--apply`（无值开关）当配置键解析。
// 本作业的配置来自环境变量与 appsettings——K8s Job 的标准做法，不需要命令行覆盖。
var builder = Host.CreateApplicationBuilder();
// 管理员命令走正式业务路径，要织入工作单元等拦截器；与 API 一样，生产以外都校验作用域与构建期依赖
var validateServiceProvider = !builder.Environment.IsProduction();
var containerFactory = new DynamicProxyServiceRegistrationCallbackFactory(new ServiceProviderOptions
{
    ValidateScopes = validateServiceProvider,
    ValidateOnBuild = validateServiceProvider
});
if (serviceAccessManifest is not null)
{
    builder.ConfigureContainer(containerFactory);
    builder.Services.AddServiceAccessManifestServices(builder.Configuration, builder.Environment);
}
else
if (resetTwoFactorUser.HasValue)
{
    builder.ConfigureContainer(containerFactory);
    builder.Services.AddTwoFactorResetServices(builder.Configuration, builder.Environment);
}
else
{
    // 迁移后的 Admin 补齐同样走正式写入路径
    builder.ConfigureContainer(containerFactory);
    builder.Services.AddMigratorServices(builder.Configuration, builder.Environment);
}

try
{
    builder.Services.AddRelayEncryption(builder.Configuration, upgrading: relayCommand == "--upgrade-v1");
    if (relayCommand != null)
    {
        if (relayCommand == "--rotate-api-keys")
        {
            builder.Services.AddScoped<ApiKeyEncryptionCheck>();
            builder.Services.AddScoped<ApiKeyRotationService>();
        }
        else if (relayCommand != "--clean-usage-headers")
        {
            if (relayCommand == "--upgrade-v1" && !apply)
                builder.Services.AddSingleton<IDataProtectionProvider>(new EphemeralDataProtectionProvider());
            else
            {
                builder.Services.AddAiRelayDataProtection(builder.Configuration, builder.Environment);
                if (!apply)
                    builder.Services.AddDataProtection().DisableAutomaticKeyGeneration();
            }
            builder.Services.AddScoped<LegacyUpgradeRunner>();
        }
    }
    using var host = builder.Build();
    await using var scope = host.Services.CreateAsyncScope();
    var encryption = host.Services.GetRequiredService<IOptions<EncryptionOptions>>().Value;
    if ((apply || relayCommand != null) && (!encryption.IsKeyFormatValid() || encryption.UsesDefaultKey(null)))
    {
        Console.Error.WriteLine("Provide a unique 32-byte Encryption:Key or ENCRYPTION_KEY.");
        return 2;
    }
    if (relayCommand != null)
    {
        var services = scope.ServiceProvider;
        var stopping = host.Services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping;
        if (relayCommand == "--rotate-api-keys")
        {
            var result = await services.GetRequiredService<ApiKeyEncryptionCheck>().CheckAsync(stopping);
            Console.WriteLine($"Active {result.Active}. Deleted {result.Deleted}.");
            foreach (var id in result.UnavailableIds)
                Console.Error.WriteLine($"Cannot verify API key {id}.");
            if (!result.Ready)
                return 1;
            if (apply)
            {
                var count = await services.GetRequiredService<ApiKeyRotationService>().RotateAsync(stopping);
                Console.WriteLine($"Rotated API keys: {count}.");
            }
            return 0;
        }
        if (relayCommand == "--clean-usage-headers")
        {
            await UsageHeaderCleanup.RunAsync(builder.Configuration, apply, stopping);
            return 0;
        }
        if (relayCommand == "--rotate-accounts" && apply)
        {
            // 先增加新密钥，保留旧密钥。即使后续事务回滚，原密文仍能读取。
            var now = DateTimeOffset.UtcNow;
            var lifetime = services.GetRequiredService<IOptions<KeyManagementOptions>>().Value.NewKeyLifetime;
            services.GetRequiredService<IKeyManager>().CreateNewKey(now, now.Add(lifetime));
        }
        return await services.GetRequiredService<LegacyUpgradeRunner>()
            .RunAsync(relayCommand == "--upgrade-v1", apply, stopping);
    }
    if (serviceAccessManifest is { } manifestPath)
    {
        // 预演只读；--apply 先迁移 schema、对齐内置 API，再在一个事务里应用清单
        var (exitCode, output) = await scope.ServiceProvider.GetRequiredService<ServiceAccessManifestRunner>()
            .RunAsync(manifestPath, apply, host.Services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping);
        (exitCode == 0 ? Console.Out : Console.Error).WriteLine(output);
        return exitCode;
    }
    if (resetTwoFactorUser is { } resetUser)
    {
        // 启动期闸门（包括必需日志级别）必须在写入前成立。
        await host.StartAsync();
        // 收到 SIGTERM 等停止信号时取消等锁与提交前的写库，作业以非零码退出；提交一旦开始不再响应取消，可能照常完成
        var result = await scope.ServiceProvider.GetRequiredService<TwoFactorResetRunner>()
            .RunAsync(resetUser, resetTwoFactorTenant, apply, host.Services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping);
        Console.WriteLine(result);
        await host.StopAsync();
        return 0;
    }
    var report = await scope.ServiceProvider
        .GetRequiredService<DatabaseMigrationRunner>()
        .RunAsync(apply);

    WriteReport(report, apply);
    // 单库模式（MigrationTarget）只为一个库建表，不枚举其他库，也不补齐
    if (!string.IsNullOrWhiteSpace(builder.Configuration.GetConnectionString("MigrationTarget")))
    {
        return 0;
    }

    // 预演时有待执行的迁移：授权表可能还不存在或结构未更新，补齐在施加之后才能算准
    if (!apply && report.Plans.Any(plan => plan.PendingMigrations.Count > 0))
    {
        Console.WriteLine("Admin permission top-up is checked after the pending migrations are applied.");
        return 0;
    }

    var topUp = await scope.ServiceProvider
        .GetRequiredService<AdminGrantTopUpRunner>()
        .RunAsync(apply);
    WriteTopUpReport(topUp, apply);
    return topUp.Succeeded ? 0 : 1;
}
catch (OperationCanceledException)
{
    // 取消可能发生在任何阶段（含提交之后的分发），这里不推断是否已写入，由运维按实际状态核实
    Console.Error.WriteLine("The command was cancelled. Check the current state before running it again.");
    return 1;
}
catch (Exception exception) when (relayCommand != null)
{
    // 驱动异常的详情可能包含业务字段。只输出类型、错误码和表名。
    var diagnostic = exception is Npgsql.PostgresException postgres
        ? $"{postgres.SqlState} {postgres.TableName}" : exception.GetType().Name;
    Console.Error.WriteLine($"Database command failed ({diagnostic}). Verify database and key ring settings.");
    return 1;
}
catch (Exception exception)
{
    // 只写类型名不足以定位：迁移失败时运维需要知道是哪个目标、哪一条迁移。
    // 连接串不会出现在这里——目标以 SHA256 指纹标识，解密失败的消息也不含明文。
    Console.Error.WriteLine($"Database command failed: {exception.GetType().Name}: {exception.Message}");
    for (var inner = exception.InnerException; inner is not null; inner = inner.InnerException)
    {
        Console.Error.WriteLine($"  caused by {inner.GetType().Name}: {inner.Message}");
    }

    return 1;
}

static void WriteUsage()
{
    Console.WriteLine("Usage: dotnet AiRelay.DbMigrator.dll [--apply]");
    Console.WriteLine();
    Console.WriteLine("  (no argument)  Dry run: report pending migrations and the SQL, change nothing.");
    Console.WriteLine("  --apply        Apply the pending migrations.");
    Console.WriteLine("  --upgrade-v1   Check a supported 1.x schema and report incompatible rows.");
    Console.WriteLine("  --clean-usage-headers  Check or clean historical headers in batches after upgrade.");
    Console.WriteLine("  --rotate-accounts  Check protected accounts and rotate the key ring on apply.");
    Console.WriteLine("  --rotate-api-keys  Check API key encryption and re-encrypt on apply.");
    Console.WriteLine("  Upgrades and rotations write only with --apply --backup-confirmed.");
    Console.WriteLine("  --reset-two-factor <user-id>  Preview turning off a user's two-factor authentication");
    Console.WriteLine("                 (secret, recovery codes and sessions) when no one can reset it online; add --apply to persist.");
    Console.WriteLine("  --service-access <file>  Preview registering the service APIs, internal service clients and grants");
    Console.WriteLine("                 declared in the manifest; add --apply to migrate the schema and apply it in one transaction.");
    Console.WriteLine("                 New client secrets are printed once.");
}

static void WriteTopUpReport(AdminGrantTopUpRunner.TopUpReport report, bool apply)
{
    Console.WriteLine(apply ? "=== Admin permissions topped up ===" : "=== Dry run: Admin permissions to top up ===");
    foreach (var failure in report.Failures)
    {
        Console.WriteLine($"  FAILED {Scope(failure.TenantId)}: {failure.Reason}");
    }

    if (report.SkippedTenants.Count > 0)
    {
        // 租户软删除不清理业务库：这些 Admin 行属于已删除的租户，不是失败
        Console.WriteLine($"Skipped {report.SkippedTenants.Count} deleted or missing tenant(s): {string.Join(", ", report.SkippedTenants)}");
    }

    var gaps = report.Admins.Where(admin => admin.Permissions.Count > 0).ToList();
    if (gaps.Count == 0)
    {
        Console.WriteLine($"All {report.Admins.Count} Admin role(s) already hold every available permission.");
        return;
    }

    foreach (var admin in gaps)
    {
        Console.WriteLine($"  {Scope(admin.TenantId)}: {(apply ? "granted" : "would grant")} {admin.Permissions.Count}: {string.Join(", ", admin.Permissions)}");
    }

    static string Scope(Guid? tenantId) => tenantId is { } id ? $"tenant {id}" : "host";
}

static void WriteReport(DatabaseMigrationRunner.MigrationReport report, bool apply)
{
    var plans = report.Plans;
    var pendingPlans = plans.Where(x => x.PendingMigrations.Count > 0).ToList();

    Console.WriteLine(apply ? "=== Migrations applied ===" : "=== Dry run: pending migrations ===");

    if (pendingPlans.Count == 0)
    {
        Console.WriteLine($"All {plans.Count} target(s) are up to date. Nothing to do.");
        return;
    }

    foreach (var plan in pendingPlans)
    {
        Console.WriteLine($"[{plan.Scope}] target {plan.Target}: {plan.PendingMigrations.Count} migration(s)");
        foreach (var migration in plan.PendingMigrations)
        {
            Console.WriteLine($"    {migration}");
        }
    }

    if (apply)
    {
        return;
    }

    // SQL 按「scope + 脚本内容」去重输出，并列出每组适用的目标——
    // 分组键为什么必须含脚本本身，见 DatabaseMigrationRunner.GroupScripts
    Console.WriteLine();
    foreach (var group in DatabaseMigrationRunner.GroupScripts(pendingPlans))
    {
        Console.WriteLine($"--- SQL for scope '{group.Scope}' ({group.Targets.Count} target(s)) ---");
        foreach (var target in group.Targets)
        {
            Console.WriteLine($"    applies to target {target}");
        }

        Console.WriteLine(group.Script);
    }

    Console.WriteLine("Dry run complete. No change was applied. Re-run with --apply to execute.");
}
