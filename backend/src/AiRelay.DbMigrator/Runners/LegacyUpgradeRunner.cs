using System.Data;
using AiRelay.Application.Users.Options;
using System.Security.Cryptography;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Infrastructure.Persistence;
using AiRelay.Infrastructure.Shared.Security.Aes;
using Leistd.Authorization.Definitions;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
using Npgsql;
using NpgsqlTypes;

namespace AiRelay.DbMigrator.Runners;

/// <summary>停机升级。所有数据库命令共用一条连接，DDL、授权与凭据写入由同一事务提交。</summary>
internal sealed class LegacyUpgradeRunner(
    IConfiguration configuration,
    IPermissionDefinitionManager permissions,
    IOptions<EncryptionOptions> encryption,
    IDataProtectionProvider keyRing)
{
    internal async Task<int> RunAsync(bool upgrade, bool apply, CancellationToken ct)
    {
        var connection = configuration.GetConnectionString("Default");
        if (string.IsNullOrWhiteSpace(connection) || configuration.GetControlPlaneConnectionString() != connection ||
            !string.IsNullOrWhiteSpace(configuration.GetConnectionString("MigrationTarget")))
            return Reject("Use a single Default connection for identity and business data.");

        await using var db = new NpgsqlConnection(connection);
        await db.OpenAsync(ct);
        await using var transaction = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        if (!apply)
            await ExecuteAsync(db, "SET TRANSACTION READ ONLY", ct);
        if (upgrade)
        {
            var early = await LegacyDatabaseLayout.NeedsAdminColumnAsync(db, ct);
            if (early == null)
                return Reject("Expected the complete 1.x history ending in AddOpenIddictOAuthServer or AddUserIsSuperAdmin and an empty target schema.");
            Console.WriteLine(early.Value ? "Source: AddOpenIddictOAuthServer." : "Source: AddUserIsSuperAdmin.");

            await using var context = DatabaseMigrationRunner.CreateBusinessContext(connection);
            var tables = LegacyDatabaseLayout.Tables(context);
            foreach (var table in tables)
                if (!await LegacyDatabaseLayout.MatchesAsync(db, table, ct))
                    return Reject($"Unexpected 1.x table layout: {table.Name}.");

            var names = LegacyIdentity.Tables.Concat(tables.Select(table => table.Name)).ToArray();
            if (apply)
            {
                var targets = string.Join(", ", names.Append("__EFMigrationsHistory").Select(name => $"public.\"{name}\""));
                await ExecuteAsync(db, $"LOCK TABLE {targets} IN ACCESS EXCLUSIVE MODE NOWAIT", ct);
            }
            else
            {
                foreach (var name in names)
                {
                    await using var count = new NpgsqlCommand($"SELECT count(*) FROM public.\"{name}\"", db);
                    Console.WriteLine($"{name}: {await count.ExecuteScalarAsync(ct)}");
                }
            }

            var username = configuration["DefaultAdmin:Username"] ?? new DefaultAdminOptions().Username;
            var administrator = await LegacyIdentity.FindAdministratorAsync(db, username, early.Value, ct);
            if (!administrator.HasValue)
                return Reject("No existing administrator matches DefaultAdmin:Username. Configure the original administrator username.");
            var valid = await LegacyIdentity.CheckAsync(db, ct);
            valid &= await CheckApiKeysAsync(db, ct);
            valid &= await ProcessAccountsAsync(db, upgrade: true, apply: false, ct);
            if (!valid)
                return Reject("Resolve the reported rows before applying the upgrade.");

            if (apply)
            {
                if (early.Value)
                    await LegacyDatabaseLayout.CompleteAdminMigrationAsync(db, ct);
                await LegacyDatabaseLayout.MoveAsync(db, context, connection, ct);
                await LegacyIdentity.CopyAsync(db, administrator.Value, permissions, ct);
                var rotated = await ApiKeyRotationService.RotateDuringUpgradeAsync(transaction, encryption, ct);
                Console.WriteLine($"Rotated API keys: {rotated}.");
                if (!await ProcessAccountsAsync(db, upgrade: true, apply: true, ct))
                    return Reject("Could not protect all accounts.");
            }
        }
        else
        {
            if (apply)
                await ExecuteAsync(db, """LOCK TABLE airelay."AccountTokens" IN ACCESS EXCLUSIVE MODE NOWAIT""", ct);
            if (!await ProcessAccountsAsync(db, upgrade: false, apply, ct))
                return Reject("Could not access all protected account credentials.");
        }
        await transaction.CommitAsync(ct);
        Console.WriteLine(apply ? "Committed." : "Read-only preview completed.");
        return 0;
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

    private async Task<bool> ProcessAccountsAsync(NpgsqlConnection db, bool upgrade, bool apply, CancellationToken ct)
    {
        var schema = upgrade && !apply ? "public" : "airelay";
        var protector = new AccountTokenProtection(keyRing);
        var valid = true;
        var count = 0;
        Guid? cursor = null;
        do
        {
            await using var read = new NpgsqlCommand($"""
                SELECT "Id", "AccessToken", "RefreshToken" FROM {schema}."AccountTokens"
                 WHERE $1::uuid IS NULL OR "Id" > $1 ORDER BY "Id" LIMIT 256
                """, db);
            read.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Uuid, Value = (object?)cursor ?? DBNull.Value });
            var previous = count;
            var batch = new List<(Guid Id, string? Access, string? Refresh)>();
            await using (var reader = await read.ExecuteReaderAsync(ct))
            {
                while (await reader.ReadAsync(ct))
                {
                    cursor = reader.GetGuid(0);
                    count++;
                    try
                    {
                        var access = ConvertField(reader, 1);
                        var refresh = ConvertField(reader, 2);
                        if (access?.Length > 4096 || refresh?.Length > 2048)
                        {
                            valid = false;
                            Console.Error.WriteLine($"Protected credential exceeds the column limit for account {cursor}.");
                        }
                        else if (apply && (access != null || refresh != null))
                            batch.Add((cursor.Value, access, refresh));
                    }
                    catch (CryptographicException)
                    {
                        valid = false;
                        Console.Error.WriteLine($"Cannot protect account {cursor} with this key ring.");
                    }
                }
            }
            foreach (var row in batch)
            {
                await using var write = new NpgsqlCommand("""
                    UPDATE airelay."AccountTokens" SET "AccessToken" = $1, "RefreshToken" = $2 WHERE "Id" = $3
                    """, db);
                write.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)row.Access ?? DBNull.Value);
                write.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)row.Refresh ?? DBNull.Value);
                write.Parameters.AddWithValue(row.Id);
                if (await write.ExecuteNonQueryAsync(ct) != 1)
                    return false;
            }
            if (count - previous < 256)
                break;
        } while (cursor.HasValue);
        Console.WriteLine($"Checked accounts: {count}.");
        return valid;

        string? ConvertField(NpgsqlDataReader reader, int index)
        {
            if (reader.IsDBNull(index))
                return null;
            var value = reader.GetString(index);
            return upgrade ? protector.Protect(value) : protector.Protect(protector.Unprotect(value));
        }
    }

    private static async Task ExecuteAsync(NpgsqlConnection db, string sql, CancellationToken ct)
    {
        await using var command = new NpgsqlCommand(sql, db);
        await command.ExecuteNonQueryAsync(ct);
    }
}
