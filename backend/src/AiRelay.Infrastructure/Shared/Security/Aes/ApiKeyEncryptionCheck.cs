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
    public async Task<EncryptionCheckResult> CheckAsync(CancellationToken cancellationToken = default)
    {
        var (current, previous) = ApiKeyRotationService.CreateProviders(options);
        var fallback = new AesEncryptionProvider(Options.Create(new EncryptionOptions()));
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
            if (ApiKeyRotationService.TryVerify(current, row.EncryptedSecret, row.SecretHash, out _))
                counts.Current++;
            else if (ApiKeyRotationService.TryVerify(previous, row.EncryptedSecret, row.SecretHash, out _))
                counts.Previous++;
            else if (ApiKeyRotationService.TryVerify(fallback, row.EncryptedSecret, row.SecretHash, out _))
                counts.Fallback++;
            else
            {
                counts.Unavailable++;
                if (unavailable.Count < 20)
                    unavailable.Add(row.Id);
            }
        }
        await transaction.CommitAsync(cancellationToken);
        return result;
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
