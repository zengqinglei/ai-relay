using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace AiRelay.Infrastructure.Shared.Security.Aes;

public sealed class EncryptionCounts
{
    public int Current { get; internal set; }
    public int Previous { get; internal set; }
    public int Fallback { get; internal set; }
    public int Unavailable { get; internal set; }

    public override string ToString() =>
        $"current={Current} previous={Previous} fallback={Fallback} unavailable={Unavailable}";
}

public sealed record EncryptionCheckResult(
    EncryptionCounts Active, EncryptionCounts Deleted, IReadOnlyList<Guid> UnavailableIds, bool IncludeFallbackKey)
{
    public bool NeedsFallbackKey => !IncludeFallbackKey && (Active.Fallback > 0 || Deleted.Fallback > 0);
    public bool Ready => !NeedsFallbackKey && Active.Unavailable == 0 && Deleted.Unavailable == 0;
}

public sealed class ApiKeyEncryptionCheck(IDbContextProvider<AiRelayDbContext> contexts, IOptions<EncryptionOptions> options)
{
    public static async Task<EncryptionCheckResult> CheckLegacyAsync(Npgsql.NpgsqlConnection db,
        IOptions<EncryptionOptions> settings, CancellationToken ct)
    {
        var (current, previous) = ApiKeyRotationService.CreateProviders(settings);
        var fallback = new AesEncryptionProvider(Options.Create(EncryptionOptions.LegacyFallback()));
        var unavailable = new List<Guid>();
        var result = new EncryptionCheckResult(new(), new(), unavailable, settings.Value.IncludeFallbackKey);
        await using var command = new Npgsql.NpgsqlCommand("""
            SELECT "Id", "IsDeleted", "EncryptedSecret", "SecretHash" FROM public."ApiKeys" ORDER BY "Id"
            """, db);
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            var counts = reader.GetBoolean(1) ? result.Deleted : result.Active;
            Classify(reader.GetGuid(0), reader.GetString(2), reader.GetString(3),
                current, previous, fallback, counts, unavailable);
        }
        return result;
    }

    private static void Classify(Guid id, string encrypted, string hash, AesEncryptionProvider current,
        AesEncryptionProvider? previous, AesEncryptionProvider fallback, EncryptionCounts counts, List<Guid> unavailable, int limit = int.MaxValue)
    {
        if (ApiKeyRotationService.TryVerify(current, encrypted, hash, out _))
            counts.Current++;
        else if (ApiKeyRotationService.TryVerify(previous, encrypted, hash, out _))
            counts.Previous++;
        else if (ApiKeyRotationService.TryVerify(fallback, encrypted, hash, out _))
            counts.Fallback++;
        else
        {
            counts.Unavailable++;
            if (unavailable.Count < limit)
                unavailable.Add(id);
        }
    }

    public async Task<EncryptionCheckResult> CheckAsync(CancellationToken cancellationToken = default)
    {
        var (current, previous) = ApiKeyRotationService.CreateProviders(options);
        var fallback = new AesEncryptionProvider(Options.Create(EncryptionOptions.LegacyFallback()));
        var unavailable = new List<Guid>();
        var result = new EncryptionCheckResult(new(), new(), unavailable, options.Value.IncludeFallbackKey);

        var db = await contexts.GetDbContextAsync(cancellationToken);
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await db.Database.ExecuteSqlRawAsync("SET TRANSACTION READ ONLY", cancellationToken);
        var rows = db.ApiKeys.IgnoreQueryFilters().AsNoTracking().OrderBy(k => k.Id)
            .Select(k => new { k.Id, k.IsDeleted, k.EncryptedSecret, k.SecretHash });
        await foreach (var row in rows.AsAsyncEnumerable().WithCancellation(cancellationToken))
        {
            var counts = row.IsDeleted ? result.Deleted : result.Active;
            Classify(row.Id, row.EncryptedSecret, row.SecretHash, current, previous, fallback, counts, unavailable, limit: 20);
        }
        var invalid = await AccountCredentialStore.ProcessAsync(
            (Npgsql.NpgsqlConnection)db.Database.GetDbConnection(), options.Value, false, false, cancellationToken);
        if (invalid != 0)
            throw new ApiKeyRotationException("Cannot verify account credentials. Check the original key.");
        await transaction.CommitAsync(cancellationToken);
        return result;
    }

    public async Task CheckStartupAsync(CancellationToken cancellationToken)
    {
        if (options.Value.RotationRequested)
            throw new InvalidOperationException("Run --rotate-api-keys separately and remove migration options before startup.");
        var db = await contexts.GetDbContextAsync(cancellationToken);
        var invalid = await CountIncompatibleAsync(cancellationToken);
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        invalid += await AccountCredentialStore.ProcessAsync(
            (Npgsql.NpgsqlConnection)db.Database.GetDbConnection(), options.Value, false, false, cancellationToken);
        if (invalid != 0)
            throw new InvalidOperationException("Stored API keys or accounts cannot be opened. Check Encryption:Key or complete key rotation.");
    }

    public async Task<int> CountIncompatibleAsync(CancellationToken cancellationToken = default)
    {
        if (options.Value.RotationRequested)
            return 0;

        var invalid = 0;
        var db = await contexts.GetDbContextAsync(cancellationToken);
        var rows = db.ApiKeys.AsNoTracking().Where(k => !k.IsDeleted).Select(k => new { k.EncryptedSecret, k.SecretHash });
        AesEncryptionProvider? current;
        try
        {
            current = new AesEncryptionProvider(options);
        }
        catch (InvalidOperationException)
        {
            // 配置格式错误时，所有未删除行均无法校验。
            return await rows.CountAsync(cancellationToken);
        }

        await foreach (var row in rows.AsAsyncEnumerable().WithCancellation(cancellationToken))
            if (!ApiKeyRotationService.TryVerify(current, row.EncryptedSecret, row.SecretHash, out _))
                invalid++;
        return invalid;
    }
}
