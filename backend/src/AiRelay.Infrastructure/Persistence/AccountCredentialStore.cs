using System.Security.Cryptography;
using AiRelay.Domain.Shared.Security.Aes.Options;
using Npgsql;
using NpgsqlTypes;

namespace AiRelay.Infrastructure.Persistence;

/// <summary>与 API Key 轮换共用外部事务。逐批读取，软删除账号也要验证与轮换。</summary>
public static class AccountCredentialStore
{
    public static async Task<int> ProcessAsync(NpgsqlConnection db, EncryptionOptions settings,
        bool fromLegacy, bool apply, CancellationToken ct)
    {
        var schema = fromLegacy && !apply ? "public" : "airelay";
        var current = new AccountTokenProtection(settings);
        var previous = !fromLegacy && !string.IsNullOrWhiteSpace(settings.PreviousKey)
            ? new AccountTokenProtection(new EncryptionOptions { Key = settings.PreviousKey }) : null;
        Guid? cursor = null;
        var invalid = 0;
        while (true)
        {
            await using var read = new NpgsqlCommand($"""
                SELECT "Id", "AccessToken", "RefreshToken" FROM {schema}."AccountTokens"
                 WHERE $1::uuid IS NULL OR "Id" > $1 ORDER BY "Id" LIMIT 256
                """, db);
            read.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Uuid, Value = (object?)cursor ?? DBNull.Value });
            var seen = 0;
            await using var batch = new NpgsqlBatch(db);
            await using (var reader = await read.ExecuteReaderAsync(ct))
            {
                while (await reader.ReadAsync(ct))
                {
                    cursor = reader.GetGuid(0);
                    seen++;
                    try
                    {
                        var access = ConvertField(reader, 1);
                        var refresh = ConvertField(reader, 2);
                        if (!apply || (access == null && refresh == null))
                            continue;
                        var write = new NpgsqlBatchCommand("""
                            UPDATE airelay."AccountTokens" SET "AccessToken" = $1, "RefreshToken" = $2 WHERE "Id" = $3
                            """);
                        write.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)access ?? DBNull.Value);
                        write.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)refresh ?? DBNull.Value);
                        write.Parameters.AddWithValue(cursor.Value);
                        batch.BatchCommands.Add(write);
                    }
                    catch (Exception error) when (error is CryptographicException or FormatException)
                    {
                        invalid++;
                        Console.Error.WriteLine($"Cannot verify account {cursor}. Check Encryption:Key.");
                    }
                }
            }
            if (batch.BatchCommands.Count > 0 && await batch.ExecuteNonQueryAsync(ct) != batch.BatchCommands.Count)
                throw new InvalidOperationException("Could not update all accounts.");
            if (seen < 256)
                return invalid;
        }

        string? ConvertField(NpgsqlDataReader reader, int index)
        {
            if (reader.IsDBNull(index))
                return null;
            var value = reader.GetString(index);
            var field = reader.GetName(index);
            if (!fromLegacy)
            {
                try
                {
                    value = current.Unprotect(value, field);
                }
                catch (CryptographicException) when (previous != null)
                {
                    value = previous.Unprotect(value, field);
                }
            }
            return apply ? current.Protect(value, field) : value;
        }
    }
}
