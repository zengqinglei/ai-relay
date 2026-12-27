using System.Linq.Expressions;
using System.Security.Claims;
using AiRelay.Domain.ApiKeys.DomainServices;
using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ApiKeys.Repositories;
using AiRelay.Domain.Shared.Security.Aes;
using AiRelay.Domain.Shared.Utilities;
using AiRelay.Infrastructure;
using AiRelay.Infrastructure.Persistence;
using AiRelay.Infrastructure.Persistence.Repositories;
using Leistd.Ddd.Infrastructure.Persistence.Repositories;
using Leistd.Security.Claims;
using Leistd.Security.Users;
using Leistd.UnitOfWork.Core.Uow;
using Leistd.UnitOfWork.EfCore.Database;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace AiRelay.Tests.ApiKeys;

public class ApiKeyValidationTests
{
    private const string PortVariable = "AIRELAY_TEST_POSTGRES_PORT";

    [PostgresFact]
    public async Task ValidateKeyAsync_PreservesConcurrentUsageAndCost()
    {
        var today = LocalDayAnchor.GetTodayUtcAnchor();
        var saved = await ValidateWithConcurrentChangeAsync(
            key => key.AccumulateStats(123, 1.25m, true, today));

        Assert.NotNull(saved.LastUsedAt);
        Assert.Equal(1, saved.UsageTotal);
        Assert.Equal(1, saved.SuccessTotal);
        Assert.Equal(123, saved.TokensTotal);
        Assert.Equal(1.25m, saved.CostTotal);
        Assert.Equal(today, saved.StatsDate);
    }

    [PostgresFact]
    public async Task ValidateKeyAsync_DoesNotReenableConcurrentlyDisabledKey()
    {
        var saved = await ValidateWithConcurrentChangeAsync(key => key.Disable());

        Assert.NotNull(saved.LastUsedAt);
        Assert.False(saved.IsActive);
    }

    [PostgresFact]
    public async Task ValidateKeyAsync_UntrackedKey_PreservesConcurrentRename()
    {
        var saved = await ValidateWithConcurrentChangeAsync(
            key => key.Update("renamed", null), QueryTrackingBehavior.NoTracking);

        Assert.NotNull(saved.LastUsedAt);
        Assert.Equal("renamed", saved.Name);
    }

    private static async Task<ApiKey> ValidateWithConcurrentChangeAsync(
        Action<ApiKey> change, QueryTrackingBehavior tracking = QueryTrackingBehavior.TrackAll)
    {
        var database = new NpgsqlConnectionStringBuilder
        {
            Host = "127.0.0.1",
            Port = int.Parse(Environment.GetEnvironmentVariable(PortVariable)!),
            Database = "airelay_tests",
            Username = "postgres"
        };
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<ICurrentUser>(new CurrentUser(new AnonymousPrincipalAccessor()));
        services.AddInfrastructureServices(new ConfigurationManager { ["ConnectionStrings:Default"] = database.ConnectionString });
        await using var provider = services.BuildServiceProvider();
        await using var validationScope = provider.CreateAsyncScope();
        await using var writerScope = provider.CreateAsyncScope();

        var writer = writerScope.ServiceProvider.GetRequiredService<IApiKeyRepository>();
        var db = writerScope.ServiceProvider.GetRequiredService<AiRelayDbContext>();
        await db.Database.EnsureCreatedAsync();
        var lookup = Guid.NewGuid().ToString("N");
        var key = new ApiKey(Guid.NewGuid(), "test-key", null, "unused", lookup);
        await writer.InsertAsync(key);
        db.ChangeTracker.Clear();

        var contexts = validationScope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>();
        var validationDb = await contexts.GetDbContextAsync();
        validationDb.ChangeTracker.QueryTrackingBehavior = tracking;
        var uow = validationScope.ServiceProvider.GetRequiredService<IUnitOfWorkManager>();
        var repository = new InterleavedRepository(contexts, uow, async () =>
        {
            // A 已读取快照，先让独立上下文 B 提交，再让 A 完成验证。
            var current = await writer.GetByIdAsync(key.Id);
            Assert.NotNull(current);
            change(current);
            await writer.UpdateAsync(current);
        });
        var service = new ApiKeyDomainService(repository,
            new EfCoreRepository<AiRelayDbContext, ApiKeyProviderGroupBinding, Guid>(contexts, uow),
            new TestLookupProvider(), NullLogger<ApiKeyDomainService>.Instance);

        Assert.NotNull(await service.ValidateKeyAsync(lookup));
        return await db.ApiKeys.AsNoTracking().SingleAsync(k => k.Id == key.Id);
    }

    private sealed class InterleavedRepository(
        IDbContextProvider<AiRelayDbContext> contexts, IUnitOfWorkManager uow, Func<Task> afterRead)
        : ApiKeyRepository(contexts, uow)
    {
        public override async Task<ApiKey?> GetFirstAsync(Expression<Func<ApiKey, bool>> predicate,
            Func<IQueryable<ApiKey>, IOrderedQueryable<ApiKey>>? orderBy = null,
            CancellationToken cancellationToken = default)
        {
            var key = await base.GetFirstAsync(predicate, orderBy, cancellationToken);
            await afterRead();
            return key;
        }
    }

    private sealed class TestLookupProvider : IAesEncryptionProvider
    {
        public string ComputeHash(string plainText) => plainText;
        public string Encrypt(string plainText) => throw new NotSupportedException();
        public string Decrypt(string cipherText) => throw new NotSupportedException();
    }

    private sealed class AnonymousPrincipalAccessor : CurrentPrincipalAccessor
    {
        protected override ClaimsPrincipal? GetClaimsPrincipal() => null;
    }

    private sealed class PostgresFactAttribute : FactAttribute
    {
        public PostgresFactAttribute()
        {
            if (Environment.GetEnvironmentVariable(PortVariable) == null &&
                Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true")
                Skip = $"Set {PortVariable} to run against a local PostgreSQL test database.";
        }
    }
}
