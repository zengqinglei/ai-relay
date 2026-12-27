using System.Security.Cryptography;
using System.Text;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Options;
using Npgsql;

namespace AiRelay.Infrastructure.Shared.Security.Aes;

public sealed class ApiKeyRotationException(string message) : Exception(message);

public sealed class ApiKeyRotationService(AiRelayDbContext db, IOptions<EncryptionOptions> options)
{
    private const int BatchSize = 500;

    public async Task<int> RotateAsync(CancellationToken cancellationToken = default)
    {
        var settings = options.Value;
        if (string.IsNullOrEmpty(settings.PreviousKey))
            return 0;

        var previous = new EncryptionOptions { Key = settings.PreviousKey };
        try
        {
            if (CryptographicOperations.FixedTimeEquals(settings.GetKeyBytes(), previous.GetKeyBytes()))
                throw new ApiKeyRotationException("Encryption:PreviousKey must differ from Encryption:Key.");
        }
        catch (InvalidOperationException)
        {
            throw new ApiKeyRotationException("Encryption:Key and Encryption:PreviousKey must each encode 32 bytes.");
        }

        if (!db.Database.IsNpgsql())
            throw new ApiKeyRotationException("API key rotation requires PostgreSQL.");

        try
        {
            return await RotateInTransactionAsync(
                new AesEncryptionProvider(options),
                new AesEncryptionProvider(Options.Create(previous)),
                cancellationToken);
        }
        catch (Exception ex) when (ex is not ApiKeyRotationException and not OperationCanceledException)
        {
            // 数据库异常可能包含出错行的值，启动日志只记录固定消息。
            throw new ApiKeyRotationException("Could not complete the database transaction.");
        }
    }

    private async Task<int> RotateInTransactionAsync(
        AesEncryptionProvider current, AesEncryptionProvider previous, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var connection = (NpgsqlConnection)db.Database.GetDbConnection();
        var tx = (NpgsqlTransaction)transaction.GetDbTransaction();

        // 同一事务中的表锁排斥其他轮换和并发写入，等待前一个实例提交后再读取。
        await using var tableLock = new NpgsqlCommand(
            """LOCK TABLE "ApiKeys" IN SHARE ROW EXCLUSIVE MODE""", connection, tx) { CommandTimeout = 0 };
        await tableLock.ExecuteNonQueryAsync(cancellationToken);

        var rows = db.ApiKeys.IgnoreQueryFilters().AsNoTracking().OrderBy(k => k.Id)
            .Select(k => new { k.Id, k.EncryptedSecret, k.SecretHash });
        var count = await rows.CountAsync(cancellationToken);
        var rotated = 0;

        // 参数化更新只写两列，避免触发实体修改审计或将数据拼入 SQL。
        await using var update = new NpgsqlCommand(
            """UPDATE "ApiKeys" SET "EncryptedSecret" = $1, "SecretHash" = $2 WHERE "Id" = $3""", connection, tx);
        for (var offset = 0; offset < count; offset += BatchSize)
        {
            var batch = await rows.Skip(offset).Take(BatchSize).ToListAsync(cancellationToken);
            foreach (var row in batch)
            {
                if (TryVerify(current, row.EncryptedSecret, row.SecretHash, out _))
                    continue;
                if (!TryVerify(previous, row.EncryptedSecret, row.SecretHash, out var plainText))
                    throw InvalidRow(row.Id, count);

                update.Parameters.Clear();
                update.Parameters.Add(new NpgsqlParameter { Value = current.Encrypt(plainText) });
                update.Parameters.Add(new NpgsqlParameter { Value = current.ComputeHash(plainText) });
                update.Parameters.Add(new NpgsqlParameter { Value = row.Id });
                if (await update.ExecuteNonQueryAsync(cancellationToken) != 1)
                    throw InvalidRow(row.Id, count);
                rotated++;
            }
        }

        // 重新从数据库读取，包括软删除行，不依赖刚写入的内存值。
        var verified = 0;
        await foreach (var row in rows.AsAsyncEnumerable().WithCancellation(cancellationToken))
        {
            if (!TryVerify(current, row.EncryptedSecret, row.SecretHash, out _))
                throw InvalidRow(row.Id, count);
            verified++;
        }

        if (verified != count)
            throw new ApiKeyRotationException($"Row count changed from {count} to {verified}.");

        await transaction.CommitAsync(cancellationToken);
        return rotated;
    }

    internal static bool TryVerify(AesEncryptionProvider provider, string encrypted, string hash, out string plainText)
    {
        try
        {
            plainText = provider.Decrypt(encrypted);
            return CryptographicOperations.FixedTimeEquals(
                Encoding.UTF8.GetBytes(provider.ComputeHash(plainText)), Encoding.UTF8.GetBytes(hash));
        }
        catch (Exception ex) when (ex is CryptographicException or FormatException or ArgumentException)
        {
            plainText = string.Empty;
            return false;
        }
    }

    private static ApiKeyRotationException InvalidRow(Guid id, int count) =>
        new($"Invalid row Id {id}. Total rows {count}.");
}
