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
    public bool Ready => Fallback == 0 && Unavailable == 0;

    public override string ToString() =>
        $"current={Current} previous={Previous} fallback={Fallback} unavailable={Unavailable}";
}

public sealed record EncryptionCheckResult(EncryptionCounts Active, EncryptionCounts Deleted, IReadOnlyList<Guid> UnavailableIds)
{
    public bool Ready => Active.Ready && Deleted.Ready;
}

public sealed class ApiKeyEncryptionCheck(AiRelayDbContext db, IOptions<EncryptionOptions> options)
{
    public async Task<EncryptionCheckResult> CheckAsync(CancellationToken cancellationToken = default)
    {
        var current = new AesEncryptionProvider(options);
        var previous = string.IsNullOrEmpty(options.Value.PreviousKey) ? null :
            new AesEncryptionProvider(Options.Create(new EncryptionOptions { Key = options.Value.PreviousKey }));
        var fallback = new AesEncryptionProvider(Options.Create(new EncryptionOptions()));
        var unavailable = new List<Guid>();
        var result = new EncryptionCheckResult(new(), new(), unavailable);

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await db.Database.ExecuteSqlRawAsync("SET TRANSACTION READ ONLY", cancellationToken);
        var rows = db.ApiKeys.IgnoreQueryFilters().AsNoTracking().OrderBy(k => k.Id)
            .Select(k => new { k.Id, k.IsDeleted, k.EncryptedSecret, k.SecretHash });
        await foreach (var row in rows.AsAsyncEnumerable().WithCancellation(cancellationToken))
        {
            var counts = row.IsDeleted ? result.Deleted : result.Active;
            if (ApiKeyRotationService.TryVerify(current, row.EncryptedSecret, row.SecretHash, out _))
                counts.Current++;
            else if (previous != null && ApiKeyRotationService.TryVerify(previous, row.EncryptedSecret, row.SecretHash, out _))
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
        if (!string.IsNullOrEmpty(options.Value.PreviousKey))
            return 0;

        var invalid = 0;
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
