extern alias Migrator;
using System.Security.Cryptography;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Infrastructure.Shared.Security.Aes;
using Leistd.Authorization.Definitions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using DatabaseMigrationRunner = Migrator::AiRelay.DbMigrator.Runners.DatabaseMigrationRunner;
using LegacyIdentity = Migrator::AiRelay.DbMigrator.Runners.LegacyIdentity;
using Npgsql;
using LegacyDatabaseLayout = Migrator::AiRelay.DbMigrator.Runners.LegacyDatabaseLayout;
using LegacyUpgradeRunner = Migrator::AiRelay.DbMigrator.Runners.LegacyUpgradeRunner;

namespace AiRelay.IntegrationTests;

/// <summary>直接调用迁移执行器。两个历史终点共用 PostgreSQL 测试库，不需要构建或拉取应用镜像。</summary>
public sealed class LegacyUpgradeTests(ProjectWebApplicationFactory factory) : IClassFixture<ProjectWebApplicationFactory>
{
    [Fact]
    public async Task Ordinary_migrations_refuse_the_legacy_database_without_changing_it()
    {
        await WithSourceAsync(false, async (db, runner, config) =>
        {
            var ordinary = new DatabaseMigrationRunner(config, NullLogger<DatabaseMigrationRunner>.Instance);
            var before = await SourceStateAsync(db);
            foreach (var apply in new[] { false, true })
            {
                var failure = await Assert.ThrowsAsync<InvalidOperationException>(() => ordinary.RunAsync(apply));
                Assert.Contains("--upgrade-v1", failure.Message);
                Assert.Equal(before, await SourceStateAsync(db));
            }
            Assert.Equal(0, await runner.RunAsync(true, CancellationToken.None));
        });
    }

    [Fact]
    public async Task In_flight_writes_block_the_upgrade_before_the_snapshot()
    {
        await WithSourceAsync(true, async (db, runner, _) =>
        {
            var before = await SourceStateAsync(db);
            await using var writer = await db.BeginTransactionAsync();
            await ExecuteAsync(db, """UPDATE public."ApiKeys" SET "Name" = 'pending'""");
            Assert.Equal(1, await runner.RunAsync(true, CancellationToken.None));
            await writer.RollbackAsync();
            Assert.Equal(before, await SourceStateAsync(db));
            Assert.Equal(0, await runner.RunAsync(false, CancellationToken.None));
        });
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Duplicate_emails_are_reported_by_user_state_and_leave_the_source_unchanged(bool deleted)
    {
        await WithSourceAsync(true, async (db, runner, _) =>
        {
            await using var insert = new NpgsqlCommand("""
                INSERT INTO public."Users" ("Id", "Username", "Email", "IsDeleted")
                VALUES (gen_random_uuid(), 'other', '  LEGACY@EXAMPLE.TEST ', $1)
                """, db);
            insert.Parameters.AddWithValue(deleted);
            await insert.ExecuteNonQueryAsync();
            var before = await SourceStateAsync(db);
            using var diagnostics = new StringWriter();
            Assert.False(await LegacyIdentity.CheckAsync(db, CancellationToken.None, diagnostics));
            Assert.Contains(deleted ? "Duplicate email held by deleted user" : "Duplicate email among active users", diagnostics.ToString());
            Assert.DoesNotContain("@", diagnostics.ToString());
            Assert.Equal(1, await runner.RunAsync(false, CancellationToken.None));
            Assert.Equal(1, await runner.RunAsync(true, CancellationToken.None));
            Assert.Equal(before, await SourceStateAsync(db));
        });
    }

    private static Task<object?> SourceStateAsync(NpgsqlConnection db) => ScalarAsync(db, """
        SELECT jsonb_build_array(to_regnamespace('airelay'), 'public."UsageRecords"'::regclass::oid,
            (SELECT array_agg(xmin::text ORDER BY "Id") FROM public."Users"),
            (SELECT array_agg(xmin::text ORDER BY "Id") FROM public."ApiKeys"),
            (SELECT array_agg("MigrationId" ORDER BY "MigrationId") FROM public."__EFMigrationsHistory"))::text
        """);

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Upgrade_preserves_source_identity_moves_business_tables_and_rolls_back_a_late_failure(bool early)
    {
        await WithSourceAsync(early, (db, runner, _) => VerifyUpgradeAsync(db, runner, early));
    }

    private async Task WithSourceAsync(bool early, Func<NpgsqlConnection, LegacyUpgradeRunner, IConfiguration, Task> verify)
    {
        var source = PostgreSqlTestDatabase.CreateDatabase();
        try
        {
            await using var db = new NpgsqlConnection(source);
            await db.OpenAsync();
            var previous = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
            var settings = new EncryptionOptions
            {
                Key = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)),
                PreviousKey = previous
            };
            var config = new ConfigurationManager
            {
                ["ConnectionStrings:Default"] = source,
                ["Upgrade:ApplicationRole"] = new NpgsqlConnectionStringBuilder(source).Username,
                ["DefaultAdmin:Username"] = "legacy-admin",
                ["OAuth:Issuer"] = "https://relay.example.test/",
                ["OAuth:UseDevelopmentCertificates"] = "true",
                ["DataProtection:KeysPath"] = Path.GetTempPath(),
                ["Leistd:Email:Smtp:Host"] = "localhost",
                ["Leistd:Email:Smtp:Port"] = "2525",
                ["Leistd:Email:Smtp:DefaultFromAddress"] = "admin@example.test",
                ["Leistd:Security:VerificationCodes:Key"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
            };
            await using var scope = factory.Services.CreateAsyncScope();
            var runner = new LegacyUpgradeRunner(config,
                scope.ServiceProvider.GetRequiredService<IPermissionDefinitionManager>(), Options.Create(settings));
            await PrepareSourceAsync(db, early, previous);
            await verify(db, runner, config);
        }
        finally
        {
            PostgreSqlTestDatabase.DropDatabase(source);
        }
    }

    private static async Task VerifyUpgradeAsync(NpgsqlConnection db, LegacyUpgradeRunner runner, bool early)
    {
        var original = await ScalarAsync(db, """SELECT 'public."UsageRecords"'::regclass::oid""");
        Assert.Equal(0, await runner.RunAsync(false, CancellationToken.None));
        Assert.Equal(early, await LegacyDatabaseLayout.NeedsAdminColumnAsync(db, CancellationToken.None));

        await ExecuteAsync(db, """
            CREATE FUNCTION public.reject_account() RETURNS trigger LANGUAGE plpgsql AS
            $$ BEGIN RAISE EXCEPTION 'intentional rollback'; END $$;
            CREATE TRIGGER reject_account BEFORE UPDATE ON public."AccountTokens"
            FOR EACH ROW EXECUTE FUNCTION public.reject_account();
            """);
        var failure = await Assert.ThrowsAsync<PostgresException>(() => runner.RunAsync(true, CancellationToken.None));
        Assert.Equal("P0001", failure.SqlState);
        Assert.Equal(early, await LegacyDatabaseLayout.NeedsAdminColumnAsync(db, CancellationToken.None));
        Assert.Equal(original, await ScalarAsync(db, """SELECT 'public."UsageRecords"'::regclass::oid"""));
        await ExecuteAsync(db, """DROP TRIGGER reject_account ON public."AccountTokens";""");

        Assert.Equal(0, await runner.RunAsync(true, CancellationToken.None));
        Assert.Equal(original, await ScalarAsync(db, """SELECT 'airelay."UsageRecords"'::regclass::oid"""));
        Assert.True(await ScalarAsync(db, """
            SELECT EXISTS (SELECT FROM public."Users" u JOIN airelay."Users" t USING ("Id")
                WHERE t."IsSuperAdmin" AND u."Username" = t."Username")
            AND EXISTS (SELECT FROM airelay."UserRoles")
            AND EXISTS (SELECT FROM airelay."PermissionGrantRecords")
            AND EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'airelay'
                AND table_name = 'AccountTokens' AND column_name = 'MaxConcurrency' AND column_default IS NULL)
            AND EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'airelay'
                AND table_name = 'AccountTokens' AND column_name = 'Priority' AND column_default IS NOT NULL)
            AND EXISTS (SELECT FROM airelay."AccountTokens" WHERE length("AccessToken") > 4096
                AND length("RefreshToken") > 2048)
            AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = 'ApiKeys')
            """) is true);
    }

    private static async Task PrepareSourceAsync(NpgsqlConnection db, bool early, string previous)
    {
        // 仅在本用例独占的空模板副本中还原旧列名、旧长度和 public 布局。
        await using var context = PostgreSqlTestDatabase.CreateBusinessContext(db.ConnectionString);
        foreach (var table in LegacyDatabaseLayout.Tables(context))
            await ExecuteAsync(db, $"""ALTER TABLE airelay."{table.Name}" SET SCHEMA public""");
        await ExecuteAsync(db, """
            ALTER TABLE public."AccountTokens" ALTER COLUMN "AccessToken" TYPE varchar(4096),
                ALTER COLUMN "RefreshToken" TYPE varchar(2048),
                ALTER COLUMN "MaxConcurrency" SET DEFAULT 0;
            CREATE TABLE public."Users" AS SELECT "Id", "Username", "Email", "EmailConfirmed", "PasswordHash",
                "PhoneNumber", "Avatar", "DisplayName" AS "Nickname", "IsActive", "LastLogin_Ip" AS "LastLoginIp",
                "LastLogin_Time" AS "LastLoginTime", "Lockout_AccessFailedCount" AS "AccessFailedCount",
                "Lockout_End" AS "LockoutEnd", "Lockout_IsLocked" AS "IsLocked", "CreatorId", "CreationTime",
                "LastModifierId", "LastModificationTime", "IsDeleted", "DeleterId", "DeletionTime" FROM airelay."Users";
            CREATE TABLE public."Roles" AS TABLE airelay."Roles";
            CREATE TABLE public."UserRoles" AS TABLE airelay."UserRoles";
            CREATE TABLE public."PermissionGrants" AS TABLE airelay."PermissionGrantRecords";
            CREATE TABLE public."ExternalLoginConnections" AS SELECT "Id", "UserId", "Provider", "ProviderUserId",
                "Profile_AccountLabel" AS "ProviderUsername", "Profile_AvatarUrl" AS "ProviderAvatarUrl",
                "Profile_Email" AS "ProviderEmail", "Profile_SyncedAt" AS "LastSyncTime", "CreatorId", "CreationTime",
                "LastModifierId", "LastModificationTime", "IsDeleted", "DeleterId", "DeletionTime"
                FROM airelay."ExternalLoginConnections";
            CREATE TABLE public."OpenIddictApplications" AS TABLE airelay."OpenIddictApplications";
            CREATE TABLE public."OpenIddictScopes" AS TABLE airelay."OpenIddictScopes";
            CREATE TABLE public."__EFMigrationsHistory" ("MigrationId" varchar(150) PRIMARY KEY, "ProductVersion" varchar(32));
            DROP SCHEMA airelay CASCADE;
            INSERT INTO public."Users" ("Id", "Username", "Email", "EmailConfirmed", "IsActive", "AccessFailedCount",
                "IsLocked", "CreationTime", "IsDeleted")
            VALUES (gen_random_uuid(), 'legacy-admin', 'legacy@example.test', true, true, 0, false, now(), false);
            INSERT INTO public."Roles" ("Id", "Name", "DisplayName", "IsStatic", "IsDefault", "Sort", "CreationTime", "IsDeleted")
            VALUES (gen_random_uuid(), 'Admin', 'Admin', true, false, 1, now(), false);
            INSERT INTO public."AccountTokens" ("Id", "Provider", "AuthMethod", "Name", "IsActive", "Status",
                "MaxConcurrency", "ExtraProperties", "RateLimitScope", "AllowOfficialClientMimic", "IsCheckStreamHealth",
                "UsageToday", "UsageTotal", "CostToday", "CostTotal", "TokensToday", "TokensTotal", "SuccessToday",
                "SuccessTotal", "CreationTime", "IsDeleted", "AccessToken", "RefreshToken")
            VALUES (gen_random_uuid(), 'OpenAICompatible', 'ApiKey', 'upstream', true, 'Normal', 1, '{}', 'Account',
                false, false, 0, 0, 0, 0, 0, 0, 0, 0, now(), false, repeat('a', 4096), repeat('r', 2048));
            """);
        if (!early)
            await ExecuteAsync(db, """ALTER TABLE public."Users" ADD COLUMN "IsSuperAdmin" boolean NOT NULL DEFAULT true""");
        await using var history = new NpgsqlCommand("""
            INSERT INTO public."__EFMigrationsHistory" SELECT unnest($1::text[]), '10.0.7'
            """, db);
        var ids = LegacyDatabaseLayout.SupportedHistory.ToArray();
        history.Parameters.AddWithValue(early ? ids[..^1] : ids);
        await history.ExecuteNonQueryAsync();

        var provider = new AesEncryptionProvider(Options.Create(new EncryptionOptions { Key = previous }));
        var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        await using var key = new NpgsqlCommand("""
            INSERT INTO public."ApiKeys" ("Id", "UserId", "Name", "EncryptedSecret", "SecretHash", "IsActive",
                "UsageToday", "UsageTotal", "CostToday", "CostTotal", "TokensToday", "TokensTotal", "SuccessToday",
                "SuccessTotal", "CreationTime", "IsDeleted")
            SELECT gen_random_uuid(), "Id", 'subscription', $1, $2, true, 0, 0, 0, 0, 0, 0, 0, 0, now(), false FROM public."Users"
            """, db);
        key.Parameters.AddWithValue(provider.Encrypt(secret));
        key.Parameters.AddWithValue(provider.ComputeHash(secret));
        await key.ExecuteNonQueryAsync();
    }

    private static async Task ExecuteAsync(NpgsqlConnection db, string sql)
    {
        await using var command = new NpgsqlCommand(sql, db);
        await command.ExecuteNonQueryAsync();
    }

    private static async Task<object?> ScalarAsync(NpgsqlConnection db, string sql)
    {
        await using var command = new NpgsqlCommand(sql, db);
        return await command.ExecuteScalarAsync();
    }
}
