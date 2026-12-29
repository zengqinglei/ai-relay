using System.Data;
using AiRelay.Application.Users.Options;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Infrastructure.Persistence;
using AiRelay.Infrastructure.Shared.Security.Aes;
using Leistd.Authorization.Definitions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
using Npgsql;

namespace AiRelay.DbMigrator.Runners;

/// <summary>停机升级。所有数据库命令共用一条连接，DDL、授权与凭据写入由同一事务提交。</summary>
internal sealed class LegacyUpgradeRunner(
    IConfiguration configuration,
    IPermissionDefinitionManager permissions,
    IOptions<EncryptionOptions> encryption)
{
    internal async Task<int> RunAsync(bool apply, CancellationToken ct)
    {
        var connection = configuration.GetConnectionString("Default");
        if (string.IsNullOrWhiteSpace(connection) || configuration.GetControlPlaneConnectionString() != connection ||
            !string.IsNullOrWhiteSpace(configuration.GetConnectionString("MigrationTarget")))
            return Reject("Use a single Default connection for identity and business data.");

        var settings = new NpgsqlConnectionStringBuilder(connection) { CommandTimeout = 1800 };
        await using var db = new NpgsqlConnection(settings.ConnectionString);
        await using var context = DatabaseMigrationRunner.CreateBusinessContext(connection);
        var tables = LegacyDatabaseLayout.Tables(context);
        var names = LegacyIdentity.Tables.Concat(tables.Select(table => table.Name)).ToArray();
        await db.OpenAsync(ct);
        await using var transaction = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        if (apply)
        {
            // LOCK 是事务内第一条语句，取得互斥锁之后才允许建立数据快照。
            var targets = string.Join(", ", names.Concat(["PermissionGrants", "__EFMigrationsHistory"])
                .Select(name => $"public.\"{name}\""));
            try
            {
                await ExecuteAsync(db, $"LOCK TABLE {targets} IN ACCESS EXCLUSIVE MODE NOWAIT", ct);
            }
            catch (PostgresException error) when (error.SqlState is PostgresErrorCodes.UndefinedTable or PostgresErrorCodes.LockNotAvailable)
            {
                return Reject("Expected all 1.x source tables to exist and be idle. Stop writers before upgrading.");
            }
        }
        else
        {
            await ExecuteAsync(db, "SET TRANSACTION READ ONLY", ct);
        }
        var early = await LegacyDatabaseLayout.NeedsAdminColumnAsync(db, ct);
        if (early == null)
            return Reject("Expected the complete 1.x history ending in AddOpenIddictOAuthServer or AddUserIsSuperAdmin and an empty target schema.");
        Console.WriteLine(early.Value ? "Source: AddOpenIddictOAuthServer." : "Source: AddUserIsSuperAdmin.");
        foreach (var table in tables)
            if (!await LegacyDatabaseLayout.MatchesAsync(db, table, ct))
                return Reject($"Unexpected 1.x table layout: {table.Name}.");
        var appRole = configuration["Upgrade:ApplicationRole"];
        if (string.IsNullOrWhiteSpace(appRole))
            return Reject("Set Upgrade:ApplicationRole to the existing application role.");
        await using var role = new NpgsqlCommand("SELECT quote_ident(rolname) FROM pg_roles WHERE rolname = $1 AND rolcanlogin", db);
        role.Parameters.AddWithValue(appRole);
        if (await role.ExecuteScalarAsync(ct) is not string identifier)
            return Reject("Upgrade:ApplicationRole does not identify an existing login.");
        if (!await ValidateConfigurationAsync(db, ct))
            return 1;

        if (!apply)
            await ReportAsync(db, names, ct);
        var username = configuration["DefaultAdmin:Username"] ?? new DefaultAdminOptions().Username;
        var administrator = await LegacyIdentity.FindAdministratorAsync(db, username, early.Value, ct);
        if (!administrator.HasValue)
            return Reject("No existing administrator matches DefaultAdmin:Username. Configure the original administrator username.");
        var valid = await LegacyIdentity.CheckAsync(db, ct);
        valid &= await CheckApiKeysAsync(db, ct);
        if (!valid)
            return Reject("Resolve the reported rows before applying the upgrade.");

        if (apply)
        {
            if (early.Value)
                await LegacyDatabaseLayout.CompleteAdminMigrationAsync(db, ct);
            await LegacyDatabaseLayout.MoveAsync(transaction, ct);
            Console.WriteLine("Upgrade phase identity data.");
            await LegacyIdentity.CopyAsync(db, administrator.Value, permissions, ct);
            Console.WriteLine("Upgrade phase database grants.");
            await ExecuteAsync(db, $"""
                GRANT USAGE ON SCHEMA airelay TO {identifier};
                GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA airelay TO {identifier};
                GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA airelay TO {identifier};
                """, ct);
            Console.WriteLine("Upgrade phase key rotation.");
            var rotated = await ApiKeyRotationService.RotateDuringUpgradeAsync(transaction, encryption, ct);
            Console.WriteLine($"Rotated API keys: {rotated}.");
            if (await AccountCredentialStore.ProcessAsync(db, encryption.Value, true, true, ct) != 0)
                return Reject("Could not protect all accounts.");
        }
        await transaction.CommitAsync(ct);
        Console.WriteLine(apply ? "Committed." : "Read-only preview completed.");
        return 0;
    }

    private async Task<bool> ValidateConfigurationAsync(NpgsqlConnection db, CancellationToken ct)
    {
        var required = new List<string>
        {
            "OAuth:Issuer", "Leistd:Security:VerificationCodes:Key", "Leistd:Email:Smtp:Host",
            "Leistd:Email:Smtp:Port", "Leistd:Email:Smtp:DefaultFromAddress"
        };
        if (!configuration.GetValue<bool>("OAuth:UseDevelopmentCertificates"))
            required.AddRange(["OAuth:SigningCertificates:0:Path", "OAuth:EncryptionCertificates:0:Path"]);
        if (string.IsNullOrWhiteSpace(configuration.GetConnectionString("Redis")))
            required.Add("DataProtection:KeysPath");
        foreach (var provider in new[] { "Github", "Google" })
            if (configuration.GetValue<bool>($"ExternalAuth:{provider}:Enabled"))
                required.AddRange([$"ExternalAuth:{provider}:ClientId", $"ExternalAuth:{provider}:ClientSecret"]);
        await using var providers = new NpgsqlCommand("""
            SELECT DISTINCT "Provider" FROM public."AccountTokens" WHERE "AuthMethod" = 'OAuth'
              AND NOT "IsDeleted" AND "Provider" IN ('Gemini', 'Antigravity')
            """, db);
        await using var reader = await providers.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            required.Add($"ProviderOAuth:{reader.GetString(0)}Secret");
        var missing = required.Where(key => string.IsNullOrWhiteSpace(configuration[key])).ToArray();
        if (missing.Length > 0)
            Console.Error.WriteLine($"Required configuration missing: {string.Join(", ", missing)}.");
        return missing.Length == 0;
    }

    private static async Task ReportAsync(NpgsqlConnection db, string[] names, CancellationToken ct)
    {
        foreach (var name in names)
        {
            var estimate = name.StartsWith("UsageRecord", StringComparison.Ordinal);
            var query = estimate
                ? $"SELECT greatest(reltuples, 0)::bigint FROM pg_class WHERE oid = 'public.\"{name}\"'::regclass"
                : $"SELECT count(*) FROM public.\"{name}\"";
            await using var count = new NpgsqlCommand(query, db);
            Console.WriteLine($"{name}{(estimate ? " (estimate)" : "")}: {await count.ExecuteScalarAsync(ct)}");
        }
        await using var grants = new NpgsqlCommand("""
            SELECT coalesce(r."Name", 'user or unknown principal'), count(*)
              FROM public."PermissionGrants" p LEFT JOIN public."Roles" r
                ON p."ProviderName" = 'Role' AND p."ProviderKey" = r."Id"::text
             WHERE r."Name" IS DISTINCT FROM 'Admin' GROUP BY r."Name"
            """, db);
        await using var reader = await grants.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            Console.WriteLine($"Reassign permissions for {reader.GetString(0)}: {reader.GetInt64(1)}.");
    }

    private static int Reject(string reason)
    {
        Console.Error.WriteLine(reason);
        return 1;
    }

    private async Task<bool> CheckApiKeysAsync(NpgsqlConnection db, CancellationToken ct)
    {
        var result = await ApiKeyEncryptionCheck.CheckLegacyAsync(db, encryption, ct);
        Console.WriteLine($"Active {result.Active}. Deleted {result.Deleted}.");
        if (result.NeedsFallbackKey)
            Console.Error.WriteLine("Legacy fallback rows require explicit Encryption:IncludeFallbackKey=true.");
        foreach (var id in result.UnavailableIds)
            Console.Error.WriteLine($"Cannot verify API key {id}.");
        if (result.UnavailableIds.Count != 0)
            Console.Error.WriteLine("Check the original key. Supply Encryption:PreviousKey or ENCRYPTION_KEY alongside the new Encryption:Key.");
        return result.Ready;
    }

    private static async Task ExecuteAsync(NpgsqlConnection db, string sql, CancellationToken ct)
    {
        await using var command = new NpgsqlCommand(sql, db);
        await command.ExecuteNonQueryAsync(ct);
    }
}
