using AiRelay.Domain.UsageRecords;
using Microsoft.Extensions.Configuration;
using Npgsql;
using NpgsqlTypes;

namespace AiRelay.DbMigrator.Runners;

/// <summary>升级后可在线重跑的维护命令。按主键向前扫描，仅重写有变更的字段，每批独立提交。</summary>
internal static class UsageHeaderCleanup
{
    public static async Task RunAsync(IConfiguration configuration, bool apply, CancellationToken ct)
    {
        await using var db = new NpgsqlConnection(configuration.GetConnectionString("Default"));
        await db.OpenAsync(ct);
        await CleanAsync(db, "UsageRecordDetails", "DownRequestHeaders", apply, ct);
        await CleanAsync(db, "UsageRecordAttemptDetails", "UpRequestHeaders", apply, ct);
    }

    private static async Task CleanAsync(NpgsqlConnection db, string table, string column, bool apply, CancellationToken ct)
    {
        Guid? cursor = null;
        long changed = 0;
        while (true)
        {
            await using var tx = await db.BeginTransactionAsync(ct);
            if (!apply)
            {
                await using var readOnly = new NpgsqlCommand("SET TRANSACTION READ ONLY", db, tx);
                await readOnly.ExecuteNonQueryAsync(ct);
            }

            await using var read = new NpgsqlCommand($"""
                SELECT "Id", "{column}" FROM airelay."{table}"
                 WHERE "{column}" IS NOT NULL AND ($1::uuid IS NULL OR "Id" > $1)
                 ORDER BY "Id" LIMIT 500
                """, db, tx);
            read.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Uuid, Value = (object?)cursor ?? DBNull.Value });
            var seen = 0;
            await using var batch = new NpgsqlBatch(db, tx);
            await using (var reader = await read.ExecuteReaderAsync(ct))
            {
                while (await reader.ReadAsync(ct))
                {
                    seen++;
                    cursor = reader.GetGuid(0);
                    var original = reader.GetString(1);
                    var safe = UsageRedaction.Headers(original);
                    if (original == safe)
                        continue;
                    changed++;
                    if (!apply)
                        continue;
                    var update = new NpgsqlBatchCommand($"""
                        UPDATE airelay."{table}" SET "{column}" = $1 WHERE "Id" = $2 AND "{column}" = $3
                        """);
                    update.Parameters.AddWithValue(safe!);
                    update.Parameters.AddWithValue(cursor.Value);
                    update.Parameters.AddWithValue(original);
                    batch.BatchCommands.Add(update);
                }
            }
            if (batch.BatchCommands.Count > 0)
                await batch.ExecuteNonQueryAsync(ct);
            await tx.CommitAsync(ct);
            if (seen < 500)
                break;
        }
        Console.WriteLine($"{table} headers {(apply ? "cleaned" : "to clean")}: {changed}.");
    }
}
