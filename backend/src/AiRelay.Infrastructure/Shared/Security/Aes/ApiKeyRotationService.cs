using Leistd.UnitOfWork.EntityFrameworkCore.Database;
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

public sealed class ApiKeyRotationService(IDbContextProvider<AiRelayDbContext> contexts, IOptions<EncryptionOptions> options)
{
    private const int BatchSize = 500;

    public async Task<int> RotateAsync(CancellationToken cancellationToken = default)
    {
        if (!options.Value.RotationRequested)
            return 0;

        var (current, previous) = CreateProviders(options);
        var fallback = options.Value.IncludeFallbackKey
            ? new AesEncryptionProvider(Options.Create(EncryptionOptions.LegacyFallback()))
            : null;

        var db = await contexts.GetDbContextAsync(cancellationToken);
        if (!db.Database.IsNpgsql())
            throw new ApiKeyRotationException("API key rotation requires PostgreSQL.");

        try
        {
            return await RotateInTransactionAsync(db, current, previous, fallback, cancellationToken);
        }
        catch (Exception ex) when (ex is not ApiKeyRotationException and not OperationCanceledException)
        {
            // 数据库异常可能包含出错行的值，启动日志只记录固定消息。
            throw new ApiKeyRotationException("Could not complete the database transaction.");
        }
    }

    // 预演和写入共用同一套目标校验，按解码后的字节比较不同格式的密钥。
    internal static (AesEncryptionProvider Current, AesEncryptionProvider? Previous) CreateProviders(
        IOptions<EncryptionOptions> options)
    {
        try
        {
            var settings = options.Value;
            var target = settings.GetKeyBytes();
            var fallback = EncryptionOptions.LegacyFallback().GetKeyBytes();
            if (CryptographicOperations.FixedTimeEquals(target, fallback))
                throw new ApiKeyRotationException("Encryption:Key must differ from the built-in fallback key for rotation.");

            var current = new AesEncryptionProvider(options);
            if (string.IsNullOrEmpty(settings.PreviousKey))
                return (current, null);

            var previous = new EncryptionOptions { Key = settings.PreviousKey };
            var original = previous.GetKeyBytes();
            if (CryptographicOperations.FixedTimeEquals(target, original))
                throw new ApiKeyRotationException("Encryption:PreviousKey must differ from Encryption:Key.");

            // 即便手动填入回退值，也只允许通过 IncludeFallbackKey 启用。
            if (CryptographicOperations.FixedTimeEquals(original, fallback))
                return (current, null);
            return (current, new AesEncryptionProvider(Options.Create(previous)));
        }
        catch (InvalidOperationException)
        {
            throw new ApiKeyRotationException("Encryption:Key and any Encryption:PreviousKey must each encode 32 bytes.");
        }
    }

    private async Task<int> RotateInTransactionAsync(
        AiRelayDbContext db,
        AesEncryptionProvider current, AesEncryptionProvider? previous, AesEncryptionProvider? fallback,
        CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var connection = (NpgsqlConnection)db.Database.GetDbConnection();
        await using var tableLock = new NpgsqlCommand(
            """LOCK TABLE airelay."AccountTokens", airelay."ApiKeys" IN SHARE ROW EXCLUSIVE MODE""", connection);
        await tableLock.ExecuteNonQueryAsync(cancellationToken);
        var count = await RotateRowsAsync(db, current, previous, fallback, cancellationToken);
        if (await AccountCredentialStore.ProcessAsync(connection, options.Value, false, true, cancellationToken) != 0)
            throw new ApiKeyRotationException("Cannot rotate all protected accounts.");
        await transaction.CommitAsync(cancellationToken);
        return count;
    }

    // 升级借用外层 PostgreSQL 事务。表已移动至目标 schema，在这里不能单独提交。
    public static async Task<int> RotateDuringUpgradeAsync(NpgsqlTransaction transaction,
        IOptions<EncryptionOptions> options, CancellationToken cancellationToken)
    {
        var (current, previous) = CreateProviders(options);
        var fallback = options.Value.IncludeFallbackKey
            ? new AesEncryptionProvider(Options.Create(EncryptionOptions.LegacyFallback())) : null;
        var settings = new DbContextOptionsBuilder<AiRelayDbContext>().UseNpgsql(transaction.Connection!).Options;
        await using var db = new AiRelayDbContext(settings, serviceProvider: null);
        await db.Database.UseTransactionAsync(transaction, cancellationToken);
        return await RotateRowsAsync(db, current, previous, fallback, cancellationToken);
    }

    private static async Task<int> RotateRowsAsync(
        AiRelayDbContext db, AesEncryptionProvider current, AesEncryptionProvider? previous,
        AesEncryptionProvider? fallback, CancellationToken cancellationToken)
    {
        var connection = (NpgsqlConnection)db.Database.GetDbConnection();
        var tx = (NpgsqlTransaction)db.Database.CurrentTransaction!.GetDbTransaction();

        // 同一事务中的表锁排斥其他轮换和并发写入，等待前一个实例提交后再读取。
        await using var tableLock = new NpgsqlCommand(
            """LOCK TABLE airelay."ApiKeys" IN SHARE ROW EXCLUSIVE MODE""", connection, tx) { CommandTimeout = 0 };
        await tableLock.ExecuteNonQueryAsync(cancellationToken);

        var rows = db.ApiKeys.IgnoreQueryFilters().AsNoTracking().OrderBy(k => k.Id)
            .Select(k => new { k.Id, k.EncryptedSecret, k.SecretHash });
        var count = await rows.CountAsync(cancellationToken);
        var rotated = 0;

        // 参数化更新只写两列，避免触发实体修改审计或将数据拼入 SQL。
        await using var update = new NpgsqlCommand(
            """UPDATE airelay."ApiKeys" SET "EncryptedSecret" = $1, "SecretHash" = $2 WHERE "Id" = $3""", connection, tx);
        for (var offset = 0; offset < count; offset += BatchSize)
        {
            var batch = await rows.Skip(offset).Take(BatchSize).ToListAsync(cancellationToken);
            foreach (var row in batch)
            {
                if (TryVerify(current, row.EncryptedSecret, row.SecretHash, out _))
                    continue;
                if (!TryVerify(previous, row.EncryptedSecret, row.SecretHash, out var plainText) &&
                    !TryVerify(fallback, row.EncryptedSecret, row.SecretHash, out plainText))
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

        return rotated;
    }

    internal static bool TryVerify(AesEncryptionProvider? provider, string encrypted, string hash, out string plainText)
    {
        plainText = string.Empty;
        if (provider == null)
            return false;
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
