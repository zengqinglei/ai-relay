using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Migrations.Operations;
using AiRelay.Infrastructure.Persistence;
using Npgsql;

namespace AiRelay.DbMigrator.Runners;

/// <summary>仅识别完整的最终版本，不能据最后一行推断中间迁移全部存在。</summary>
internal static class LegacyDatabaseLayout
{
    private const string RelayMigration = "20261229023714_Relay";
    private const string PrecedingMigration = "20261225100000_NormalizeUserEmails";

    internal static IReadOnlyList<string> SupportedHistory => Array.AsReadOnly(History);

    private static readonly string[] History =
    [
        "20260228100701_InitialCreate",
        "20260313092620_UpdateAccountMaxConcurrencyNotNull",
        "20260313135538_AddAllowOfficialClientMimicToProviderGroup",
        "20260313153406_MoveUpRequestUrlToMainTable",
        "20260315144227_RemoveTokenObtainedTimeAndExpiresIn",
        "20260324105030_AddModelWhitesAndModelMapping",
        "20260326025710_MoveAllowOfficialClientMimicToAccountToken",
        "20260326103843_AddUsageStatsToAccountTokenAndApiKey",
        "20260326105905_AddUsageRecordAttempt",
        "20260326115723_RemoveAttemptPlatform",
        "20260326151122_MakeProviderGroupNullable",
        "20260326172037_AddUsageRecordUpModelId",
        "20260327000001_AddCurrentAccountToUsageRecord",
        "20260327000002_RefactorUsageRecordToAttempt",
        "20260327015557_RemoveUsageRecordUpModelId",
        "20260402125043_AddCheckStreamHealth",
        "20260404161914_AddDownStatusCodeToUsageRecord",
        "20260408160204_MigrateToProviderAndAuthMethod",
        "20260409040819_UpdateApiKeyGroupBindingPriority",
        "20260409085904_UpdateUsageRecordSessionId",
        "20260409115217_AddStartTimeToUsageRecordAttempt",
        "20260409122321_UpdateDeleteBehaviorToCascade",
        "20260409123053_AddProviderGroupApiKeyBindingsNavigation",
        "20260415153758_RenameUserAvatarToAvatar",
        "20260416082900_SimplifyProviderGroupScheduling",
        "20260417081744_AddAccountModelRateLimitScope",
        "20260422052841_AddUserScopeForApiKeyAndUsageRecord",
        "20260422154656_AddWorkspaceChatTablesAndUserScope",
        "20260422155020_BackfillUserIdForHistoricalApiKeysAndUsageRecords",
        "20260424170237_ConsolidateProviderGroupAssignedUsers",
        "20260424174031_MakeWorkspaceChatProviderGroupOptional",
        "20260428181908_AddChatMessageReasoningContent",
        "20260430030949_AddOpenIddictOAuthServer",
        "20260509093000_AddUserIsSuperAdmin"
    ];

    internal static async Task RefuseOrdinaryMigrationAsync(string connection, CancellationToken ct)
    {
        await using var db = new NpgsqlConnection(connection);
        try
        {
            await db.OpenAsync(ct);
        }
        catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.InvalidCatalogName)
        {
            return;
        }
        await using var command = new NpgsqlCommand("""
            SELECT to_regclass('public."__EFMigrationsHistory"') IS NOT NULL
              AND (to_regclass('public."ApiKeys"') IS NOT NULL OR to_regclass('public."AccountTokens"') IS NOT NULL)
            """, db);
        if (await command.ExecuteScalarAsync(ct) is true)
            throw new InvalidOperationException("An existing 1.x database requires --upgrade-v1. Do not run ordinary migrations first.");
    }

    internal static async Task<bool?> NeedsAdminColumnAsync(NpgsqlConnection db, CancellationToken ct)
    {
        await using var check = new NpgsqlCommand("""
            SELECT to_regclass('public."__EFMigrationsHistory"') IS NOT NULL
                AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace = to_regnamespace('airelay'))
            """, db);
        if (await check.ExecuteScalarAsync(ct) is not true)
            return null;

        await using var history = new NpgsqlCommand("""
            SELECT array_agg("MigrationId"::text ORDER BY "MigrationId" COLLATE "C")
            FROM public."__EFMigrationsHistory"
            """, db);
        if (await history.ExecuteScalarAsync(ct) is not string[] applied)
            return null;
        if (History.SequenceEqual(applied))
            return false;
        return History[..^1].SequenceEqual(applied) ? true : null;
    }

    internal static async Task CompleteAdminMigrationAsync(NpgsqlConnection db, CancellationToken ct)
    {
        await using var command = new NpgsqlCommand("""
            ALTER TABLE public."Users" ADD COLUMN "IsSuperAdmin" boolean NOT NULL DEFAULT false;
            INSERT INTO public."__EFMigrationsHistory" ("MigrationId", "ProductVersion")
            VALUES ('20260509093000_AddUserIsSuperAdmin', '10.0.7');
            """, db);
        await command.ExecuteNonQueryAsync(ct);
    }

    internal static CreateTableOperation[] Tables(AiRelayDbContext context)
    {
        var migrations = context.GetService<IMigrationsAssembly>();
        var migration = migrations.CreateMigration(migrations.Migrations[RelayMigration], context.Database.ProviderName!);
        return migration.UpOperations.OfType<CreateTableOperation>().ToArray();
    }

    internal static async Task<bool> MatchesAsync(NpgsqlConnection db, CreateTableOperation table, CancellationToken ct)
    {
        await using var columns = new NpgsqlCommand("""
            SELECT a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull
            FROM pg_attribute a
            JOIN pg_class t ON t.oid = a.attrelid
            WHERE t.relnamespace = 'public'::regnamespace AND t.relname = $1 AND t.relkind = 'r'
              AND a.attnum > 0 AND NOT a.attisdropped
            """, db);
        columns.Parameters.AddWithValue(table.Name);
        await using var reader = await columns.ExecuteReaderAsync(ct);
        var expected = table.Columns.ToDictionary(c => c.Name);
        while (await reader.ReadAsync(ct))
        {
            if (!expected.Remove(reader.GetString(0), out var column) ||
                reader.GetString(1) != column.ColumnType || reader.GetBoolean(2) != column.IsNullable)
                return false;
        }
        return expected.Count == 0;
    }

    // 由正式迁移创建身份表。Relay 对应的表已经逐列校验，直接移动原表和索引，保留 OID。
    internal static async Task MoveAsync(NpgsqlTransaction transaction, CancellationToken ct)
    {
        // 源表的互斥锁已由外层事务持有。两个上下文都借用该事务，让 EF 逐条施加正式迁移命令。
        var db = transaction.Connection!;
        var business = new DbContextOptionsBuilder<AiRelayDbContext>()
            .UseNpgsql(db, pg => pg.MigrationsHistoryTable(DatabaseSchema.BusinessMigrationsHistoryTable, DatabaseSchema.Name))
            .ConfigureWarnings(w => w.Log(RelationalEventId.MigrationsUserTransactionWarning));
        var options = new DbContextOptionsBuilder<OpenIddictDbContext>()
            .UseNpgsql(db, pg => pg.MigrationsHistoryTable(OpenIddictDbContext.MigrationsHistoryTable, DatabaseSchema.Name))
            .ConfigureWarnings(w => w.Log(RelationalEventId.MigrationsUserTransactionWarning))
            .UseOpenIddict();
        await using var context = new AiRelayDbContext(business.Options, serviceProvider: null);
        await using var tokens = new OpenIddictDbContext(options.Options);
        await context.Database.UseTransactionAsync(transaction, ct);
        await tokens.Database.UseTransactionAsync(transaction, ct);
        // NpgsqlMigrator 在基类创建历史表之前就会探测已施加的迁移。外层事务内即使捕获
        // “表不存在”也会使事务中止，因此必须先使用各自的正式仓储创建历史表。
        Console.WriteLine("Upgrade phase migration history.");
        var history = context.GetService<IHistoryRepository>();
        await history.CreateIfNotExistsAsync(ct);
        await tokens.GetService<IHistoryRepository>().CreateIfNotExistsAsync(ct);
        Console.WriteLine("Upgrade phase identity migrations.");
        await context.Database.MigrateAsync(PrecedingMigration, ct);
        Console.WriteLine("Upgrade phase application migrations.");
        await tokens.Database.MigrateAsync(ct);
        Console.WriteLine("Upgrade phase table moves.");
        foreach (var table in Tables(context))
        {
            await using var move = new NpgsqlCommand($"""ALTER TABLE public."{table.Name}" SET SCHEMA airelay""", db, transaction);
            await move.ExecuteNonQueryAsync(ct);
            await AlignColumnDefaultsAsync(db, table, ct);
        }
        var stamp = history.GetInsertScript(new HistoryRow(RelayMigration, ProductInfo.GetVersion()));
        await using var record = new NpgsqlCommand(stamp, db, transaction);
        await record.ExecuteNonQueryAsync(ct);
        await context.Database.MigrateAsync(ct);
    }

    // 旧迁移新增必填列时为已有行设置过一次性默认值，部分仍保留在数据库中。
    // 只删除正式 Relay 模型没有声明的默认值。ALTER COLUMN DROP DEFAULT 不改写已有行。
    private static async Task AlignColumnDefaultsAsync(NpgsqlConnection db, CreateTableOperation table, CancellationToken ct)
    {
        await using var query = new NpgsqlCommand("""
            SELECT ARRAY(SELECT attname::text FROM pg_attribute
                WHERE attrelid = $1::regclass AND attnum > 0 AND atthasdef AND NOT attisdropped)
            """, db);
        query.Parameters.AddWithValue($"airelay.\"{table.Name}\"");
        var defaults = (string[])(await query.ExecuteScalarAsync(ct))!;
        var drops = table.Columns
            .Where(c => c.DefaultValue == null && c.DefaultValueSql == null && c.ComputedColumnSql == null && defaults.Contains(c.Name))
            .Select(c => $"ALTER COLUMN \"{c.Name}\" DROP DEFAULT").ToArray();
        if (drops.Length == 0)
            return;
        var sql = $"ALTER TABLE airelay.\"{table.Name}\" {string.Join(", ", drops)}";
        await using var update = new NpgsqlCommand(sql, db);
        await update.ExecuteNonQueryAsync(ct);
    }
}
