using AiRelay.Domain.UsageRecords.Entities;
using AiRelay.Domain.UsageRecords.Repositories;
using Leistd.Ddd.Infrastructure.Persistence.Repositories;
using Leistd.UnitOfWork;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.EntityFrameworkCore;

namespace AiRelay.Infrastructure.Persistence.Repositories;

public class EfCoreUsageRecordRepository(
    IDbContextProvider<AiRelayDbContext> contexts,
    IUnitOfWorkManager uow)
    : EfCoreRepository<AiRelayDbContext, UsageRecord, Guid>(contexts, uow), IUsageRecordRepository
{
    public async Task<IQueryable<UsageRecord>> GetWithDetailAsync(CancellationToken cancellationToken) =>
        (await GetQueryableAsync(cancellationToken)).Include(record => record.Detail);

    public async Task<IQueryable<UsageRecord>> GetWithAttemptsAsync(CancellationToken cancellationToken) =>
        (await GetQueryableAsync(cancellationToken)).Include(record => record.Attempts);
}

public class EfCoreUsageAttemptRepository(
    IDbContextProvider<AiRelayDbContext> contexts,
    IUnitOfWorkManager uow)
    : EfCoreRepository<AiRelayDbContext, UsageRecordAttempt, Guid>(contexts, uow), IUsageAttemptRepository
{
    public async Task<IQueryable<UsageRecordAttempt>> GetWithDetailAsync(CancellationToken cancellationToken) =>
        (await GetQueryableAsync(cancellationToken)).Include(attempt => attempt.Detail);
}
