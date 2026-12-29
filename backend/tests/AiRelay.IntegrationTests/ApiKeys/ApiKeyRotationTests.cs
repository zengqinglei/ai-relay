using System.Security.Cryptography;
using AiRelay.Domain.ApiKeys.DomainServices;
using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.ApiKeys.Repositories;
using AiRelay.Domain.Shared.Security.Aes;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Infrastructure.Persistence;
using AiRelay.Infrastructure.Shared.Security.Aes;
using Leistd.Ddd.Infrastructure.Persistence.Repositories;
using Leistd.UnitOfWork;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace AiRelay.IntegrationTests.ApiKeys;

public class ApiKeyRotationTests : IAsyncLifetime
{
    // 轮换扫描整表，每个测试使用独立的临时数据库。
    private readonly string _database = $"airelay_rotation_{Guid.NewGuid():N}";
    private readonly string _key = RandomValue();
    private readonly string _previous = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    private ServiceProvider _provider = null!;
    private AsyncServiceScope _scope;
    private AiRelayDbContext Db => _scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();

    public async Task InitializeAsync()
    {
        _provider = ApiKeyPostgres.CreateProvider(_database, _key, _previous);
        _scope = _provider.CreateAsyncScope();
        await Db.Database.EnsureCreatedAsync();
    }

    public async Task DisposeAsync()
    {
        await Db.Database.EnsureDeletedAsync();
        await _scope.DisposeAsync();
        await _provider.DisposeAsync();
    }

    [PostgresFact]
    public async Task CheckAsync_ClassifiesAllSourcesAndLimitsIdsWithoutWriting()
    {
        await InsertAsync(_key);
        await InsertAsync(_previous);
        await InsertAsync(null);
        var (deletedId, _) = await InsertAsync(_previous);
        Db.Remove(await Db.ApiKeys.SingleAsync(k => k.Id == deletedId));
        await Db.SaveChangesAsync();
        for (var i = 0; i < 21; i++)
            await InsertAsync(RandomValue());

        var before = await SnapshotAsync();
        var result = await _scope.ServiceProvider.GetRequiredService<ApiKeyEncryptionCheck>().CheckAsync();
        Assert.False(result.Ready);
        Assert.Equal(1, result.Active.Current);
        Assert.Equal(1, result.Active.Previous);
        Assert.Equal(1, result.Active.Fallback);
        Assert.Equal(21, result.Active.Unavailable);
        Assert.Equal(1, result.Deleted.Previous);
        Assert.Equal(20, result.UnavailableIds.Distinct().Count());
        Assert.True(before.SequenceEqual(await SnapshotAsync()));

        await using var provider = ApiKeyPostgres.CreateProvider(_database, _key);
        await using var scope = provider.CreateAsyncScope();
        var check = scope.ServiceProvider.GetRequiredService<ApiKeyEncryptionCheck>();
        Assert.Equal(23, await check.CountIncompatibleAsync());
    }

    [PostgresFact]
    public async Task CheckAsync_AllRowsCoveredByCurrentAndPrevious_Ready()
    {
        await InsertAsync(_key);
        await InsertAsync(_previous);
        var check = _scope.ServiceProvider.GetRequiredService<ApiKeyEncryptionCheck>();
        Assert.True((await check.CheckAsync()).Ready);
        Assert.Equal(0, await check.CountIncompatibleAsync());
    }

    [PostgresFact]
    public async Task Account_credentials_survive_refresh_and_rotate_in_the_api_key_transaction()
    {
        var access = Convert.ToHexString(RandomNumberGenerator.GetBytes(2048));
        var refresh = Convert.ToHexString(RandomNumberGenerator.GetBytes(1024));
        await using (var old = ApiKeyPostgres.CreateProvider(_database, _previous))
        {
            await using var scope = old.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
            var account = new AccountToken(Provider.OpenAI, AuthMethod.OAuth, "limits", 1);
            db.AccountTokens.Add(account);
            await db.SaveChangesAsync();
            account.UpdateTokens(access, refresh, 3600);
            await db.SaveChangesAsync();
        }

        await InsertAsync(_previous);
        Assert.Equal(1, await RotateAsync());
        var saved = await Db.AccountTokens.AsNoTracking().SingleAsync();
        Assert.True(saved.AccessToken == access && saved.RefreshToken == refresh);
        var stored = await Db.Database.SqlQueryRaw<bool>("""
            SELECT "AccessToken" LIKE 'v1.%' AND length("AccessToken") > 4096
               AND "RefreshToken" LIKE 'v1.%' AND length("RefreshToken") > 2048 AS "Value"
            FROM airelay."AccountTokens"
            """).SingleAsync();
        Assert.True(stored);
    }

    [PostgresFact]
    public async Task Invalid_account_credential_rolls_back_api_key_rotation()
    {
        await InsertAsync(_previous);
        Db.AccountTokens.Add(new AccountToken(Provider.Claude, AuthMethod.ApiKey, "broken", 1, accessToken: RandomValue()));
        await Db.SaveChangesAsync();
        await Db.Database.ExecuteSqlRawAsync("""UPDATE airelay."AccountTokens" SET "AccessToken" = 'v0.invalid'""");
        var before = await SnapshotAsync();
        await Assert.ThrowsAsync<ApiKeyRotationException>(() => RotateAsync());
        Assert.True(before.SequenceEqual(await SnapshotAsync()));
    }

    [PostgresFact]
    public async Task RotateAsync_FallbackOnly_RequiresExplicitOptInAndPreservesSecret()
    {
        var (id, secret) = await InsertAsync(null);
        var before = await SnapshotAsync();
        await using var off = ApiKeyPostgres.CreateProvider(_database, _key);
        var blocked = await CheckAsync(off);
        Assert.Equal(1, blocked.Active.Fallback);
        Assert.True(blocked.NeedsFallbackKey);
        Assert.False(blocked.Ready);
        Assert.Equal(0, await RotateAsync(off));
        Assert.True(before.SequenceEqual(await SnapshotAsync()));

        await using var on = ApiKeyPostgres.CreateProvider(_database, _key, includeFallbackKey: true);
        var ready = await CheckAsync(on);
        Assert.Equal(1, ready.Active.Fallback);
        Assert.True(ready.Ready);
        Assert.False(ready.NeedsFallbackKey);
        Assert.True(before.SequenceEqual(await SnapshotAsync()));
        Assert.Equal(1, await RotateAsync(on));
        AssertVerified(await ReadAsync(id), secret);
        Assert.Equal(1, (await CheckAsync(off)).Active.Current);
    }

    [PostgresFact]
    public async Task RotateAsync_PreviousAndFallback_HandlesMixedRowsIncludingSoftDeleted()
    {
        var (currentId, currentSecret) = await InsertAsync(_key);
        var (previousId, previousSecret) = await InsertAsync(_previous);
        var (fallbackId, fallbackSecret) = await InsertAsync(null);
        Db.Remove(await Db.ApiKeys.SingleAsync(k => k.Id == fallbackId));
        await Db.SaveChangesAsync();

        var before = await SnapshotAsync();
        var blocked = await CheckAsync(_provider);
        Assert.False(blocked.Ready);
        Assert.True(blocked.NeedsFallbackKey);
        await Assert.ThrowsAsync<ApiKeyRotationException>(() => RotateAsync());
        Assert.True(before.SequenceEqual(await SnapshotAsync()));

        await using var provider = ApiKeyPostgres.CreateProvider(_database, _key, _previous, includeFallbackKey: true);
        var check = await CheckAsync(provider);
        Assert.True(check.Ready);
        Assert.Equal(1, check.Active.Current);
        Assert.Equal(1, check.Active.Previous);
        Assert.Equal(1, check.Deleted.Fallback);
        var otherColumns = await OtherColumnsAsync();
        Assert.Equal(2, await RotateAsync(provider));
        AssertVerified(await ReadAsync(currentId), currentSecret);
        AssertVerified(await ReadAsync(previousId), previousSecret);
        AssertVerified(await ReadAsync(fallbackId), fallbackSecret);
        Assert.True(otherColumns.SequenceEqual(await OtherColumnsAsync()));
        var after = await SnapshotAsync();
        Assert.Equal(0, await RotateAsync(provider));
        Assert.True(after.SequenceEqual(await SnapshotAsync()));
    }

    [PostgresFact]
    public async Task RotateAsync_FallbackWithInvalidHash_IsRejected()
    {
        await InsertAsync(null);
        await Db.Database.ExecuteSqlRawAsync("""UPDATE airelay."ApiKeys" SET "SecretHash" = reverse("SecretHash")""");
        var before = await SnapshotAsync();
        await using var provider = ApiKeyPostgres.CreateProvider(_database, _key, includeFallbackKey: true);
        var result = await CheckAsync(provider);
        Assert.False(result.Ready);
        Assert.Equal(1, result.Active.Unavailable);
        await Assert.ThrowsAsync<ApiKeyRotationException>(() => RotateAsync(provider));
        Assert.True(before.SequenceEqual(await SnapshotAsync()));
    }

    [PostgresFact]
    public async Task RotateAsync_FallbackAsTarget_RejectsPreflightAndRotation()
    {
        await InsertAsync(_previous);
        var before = await SnapshotAsync();
        await using var provider = ApiKeyPostgres.CreateProvider(_database, previousKey: _previous);
        await Assert.ThrowsAsync<ApiKeyRotationException>(() => CheckAsync(provider));
        await Assert.ThrowsAsync<ApiKeyRotationException>(() => RotateAsync(provider));
        await using var enabled = ApiKeyPostgres.CreateProvider(_database, includeFallbackKey: true);
        await Assert.ThrowsAsync<ApiKeyRotationException>(() => RotateAsync(enabled));
        Assert.True(before.SequenceEqual(await SnapshotAsync()));
    }

    [PostgresFact]
    public async Task RotateAsync_OriginalSecretValidatesAndDecrypts_OnlyTwoColumnsChange()
    {
        var (id, secret) = await InsertAsync(_previous);
        var before = await OtherColumnsAsync();

        Assert.Equal(1, await RotateAsync());
        Assert.True(before.SequenceEqual(await OtherColumnsAsync()));

        // 移除 PreviousKey 后走正常验证链路。
        await using var provider = ApiKeyPostgres.CreateProvider(_database, _key);
        await using var scope = provider.CreateAsyncScope();
        var services = scope.ServiceProvider;
        var encryption = services.GetRequiredService<IAesEncryptionProvider>();
        var service = new ApiKeyDomainService(
            services.GetRequiredService<IApiKeyRepository>(),
            new EfCoreRepository<AiRelayDbContext, ApiKeyProviderGroupBinding, Guid>(
                services.GetRequiredService<IDbContextProvider<AiRelayDbContext>>(),
                services.GetRequiredService<IUnitOfWorkManager>()),
            encryption, NullLogger<ApiKeyDomainService>.Instance);
        var validated = await service.ValidateKeyAsync(secret);
        Assert.NotNull(validated);
        Assert.Equal(id, validated.Id);
        Assert.True(encryption.Decrypt(validated.EncryptedSecret) == secret);
    }

    [PostgresFact]
    public async Task RotateAsync_IncludesSoftDeletedRows()
    {
        var (id, secret) = await InsertAsync(_previous);
        var key = await Db.ApiKeys.SingleAsync();
        Db.Remove(key);
        await Db.SaveChangesAsync();
        Assert.False(await Db.ApiKeys.AnyAsync());

        Assert.Equal(1, await RotateAsync());
        var saved = await ReadAsync(id);
        Assert.True(saved.IsDeleted);
        AssertVerified(saved, secret);
    }

    [PostgresFact]
    public async Task RotateAsync_InvalidHashOnSecondRow_RollsBackAllChanges()
    {
        await InsertAsync(_previous);
        await InsertAsync(_previous);
        var last = await Db.ApiKeys.OrderByDescending(k => k.Id).Select(k => k.Id).FirstAsync();
        await Db.Database.ExecuteSqlInterpolatedAsync(
            $"""UPDATE airelay."ApiKeys" SET "SecretHash" = reverse("SecretHash") WHERE "Id" = {last}""");
        var before = await SnapshotAsync();

        var error = await Assert.ThrowsAsync<ApiKeyRotationException>(() => RotateAsync());
        Assert.True(error.Message == $"Invalid row Id {last}. Total rows 2.");
        Assert.True(before.SequenceEqual(await SnapshotAsync()));
    }

    [PostgresFact]
    public async Task RotateAsync_HashChangedDuringWrite_RechecksBeforeCommit()
    {
        var (id, _) = await InsertAsync(_previous);
        var before = await SnapshotAsync();
        await Db.Database.ExecuteSqlRawAsync("""
            CREATE FUNCTION keep_original_hash() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                NEW."SecretHash" := OLD."SecretHash";
                RETURN NEW;
            END; $$;
            CREATE TRIGGER change_hash BEFORE UPDATE ON airelay."ApiKeys"
            FOR EACH ROW EXECUTE FUNCTION keep_original_hash();
            """);

        var error = await Assert.ThrowsAsync<ApiKeyRotationException>(() => RotateAsync());
        Assert.True(error.Message == $"Invalid row Id {id}. Total rows 1.");
        Assert.True(before.SequenceEqual(await SnapshotAsync()));
    }

    [PostgresFact]
    public async Task RotateAsync_RowCountChangedDuringWrite_RollsBack()
    {
        await InsertAsync(_previous);
        var before = await SnapshotAsync();
        await Db.Database.ExecuteSqlRawAsync("""
            CREATE FUNCTION remove_updated_row() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                DELETE FROM airelay."ApiKeys" WHERE "Id" = NEW."Id";
                RETURN NEW;
            END; $$;
            CREATE TRIGGER remove_row AFTER UPDATE ON airelay."ApiKeys"
            FOR EACH ROW EXECUTE FUNCTION remove_updated_row();
            """);

        var error = await Assert.ThrowsAsync<ApiKeyRotationException>(() => RotateAsync());
        Assert.True(error.Message == "Row count changed from 1 to 0.");
        Assert.True(before.SequenceEqual(await SnapshotAsync()));
    }

    [PostgresFact]
    public async Task RotateAsync_MixedRows_OnlyRotatesRemainingRowsOnce()
    {
        var (id, secret) = await InsertAsync(_previous);
        var (currentId, currentSecret) = await InsertAsync(_key);
        var original = await ReadAsync(currentId);

        Assert.Equal(1, await RotateAsync());
        AssertVerified(await ReadAsync(id), secret);
        var current = await ReadAsync(currentId);
        AssertVerified(current, currentSecret);
        Assert.True(original.EncryptedSecret == current.EncryptedSecret);
        var before = await SnapshotAsync();
        Assert.Equal(0, await RotateAsync());
        Assert.True(before.SequenceEqual(await SnapshotAsync()));
    }

    [PostgresFact]
    public async Task RotateAsync_ConcurrentInstances_OnlyOneWrites()
    {
        var (first, firstSecret) = await InsertAsync(_previous);
        var (second, secondSecret) = await InsertAsync(_previous);
        await using var other = ApiKeyPostgres.CreateProvider(_database, _key, _previous);

        // 暂时挡住两个实例，确认两者都在等待同一张表再放行。
        await using var gate = await Db.Database.BeginTransactionAsync();
        await Db.Database.ExecuteSqlRawAsync("""LOCK TABLE airelay."ApiKeys" IN SHARE ROW EXCLUSIVE MODE""");
        var rotations = Task.WhenAll(RotateAsync(), RotateAsync(other));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        try
        {
            while (await Db.Database.SqlQueryRaw<int>("""
                SELECT count(*)::int AS "Value" FROM pg_locks
                WHERE relation = 'airelay."ApiKeys"'::regclass AND NOT granted
                """).SingleAsync(timeout.Token) < 2)
            {
                await Task.Delay(50, timeout.Token);
            }
        }
        finally
        {
            await gate.RollbackAsync();
        }

        var counts = await rotations;

        Assert.Equal(new[] { 0, 2 }, counts.Order());
        AssertVerified(await ReadAsync(first), firstSecret);
        AssertVerified(await ReadAsync(second), secondSecret);
    }

    [PostgresFact]
    public async Task RotateAsync_WithoutPreviousKey_LeavesAllRowsUntouched()
    {
        await InsertAsync(_previous);
        var before = await SnapshotAsync();
        await using var provider = ApiKeyPostgres.CreateProvider(_database, _key);
        Assert.Equal(0, await RotateAsync(provider));
        Assert.True(before.SequenceEqual(await SnapshotAsync()));
    }

    [PostgresFact]
    public async Task RotateAsync_SameKeyInDifferentEncodings_RejectsStartup()
    {
        var equivalent = Convert.ToHexString(Convert.FromBase64String(_key));
        await using var provider = ApiKeyPostgres.CreateProvider(_database, _key, equivalent);
        var error = await Assert.ThrowsAsync<ApiKeyRotationException>(() => RotateAsync(provider));
        Assert.True(error.Message.Contains("must differ", StringComparison.Ordinal));
    }

    private static async Task<EncryptionCheckResult> CheckAsync(ServiceProvider provider)
    {
        await using var scope = provider.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<ApiKeyEncryptionCheck>().CheckAsync();
    }

    private async Task<int> RotateAsync(ServiceProvider? provider = null)
    {
        await using var scope = (provider ?? _provider).CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<ApiKeyRotationService>().RotateAsync();
    }

    private async Task<(Guid Id, string Secret)> InsertAsync(string? key)
    {
        var secret = RandomValue();
        var encryption = new AesEncryptionProvider(Options.Create(key == null ? EncryptionOptions.LegacyFallback() : new EncryptionOptions { Key = key }));
        var apiKey = new ApiKey(Guid.NewGuid(), "rotation", null, encryption.Encrypt(secret), encryption.ComputeHash(secret));
        Db.ApiKeys.Add(apiKey);
        await Db.SaveChangesAsync();
        Db.ChangeTracker.Clear();
        return (apiKey.Id, secret);
    }

    private void AssertVerified(ApiKey row, string secret)
    {
        var encryption = _scope.ServiceProvider.GetRequiredService<IAesEncryptionProvider>();
        Assert.True(encryption.Decrypt(row.EncryptedSecret) == secret);
        Assert.True(encryption.ComputeHash(secret) == row.SecretHash);
    }

    private Task<ApiKey> ReadAsync(Guid id) =>
        Db.ApiKeys.IgnoreQueryFilters().AsNoTracking().SingleAsync(k => k.Id == id);

    // 比较行版本和全部列，断言仅输出布尔值。
    private Task<List<string>> SnapshotAsync() => Db.Database.SqlQueryRaw<string>(
        """SELECT k.xmin::text || to_jsonb(k)::text AS "Value" FROM airelay."ApiKeys" k ORDER BY k."Id" """).ToListAsync();

    private Task<List<string>> OtherColumnsAsync() => Db.Database.SqlQueryRaw<string>(
        """SELECT (to_jsonb(k) - 'EncryptedSecret' - 'SecretHash')::text AS "Value" FROM airelay."ApiKeys" k ORDER BY k."Id" """).ToListAsync();

    private static string RandomValue() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
}
