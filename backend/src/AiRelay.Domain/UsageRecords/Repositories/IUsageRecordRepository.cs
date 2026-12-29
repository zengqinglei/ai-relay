using AiRelay.Domain.UsageRecords.Entities;
using Leistd.Ddd.Domain.Repositories;

namespace AiRelay.Domain.UsageRecords.Repositories;

public interface IUsageRecordRepository : IRepository<UsageRecord, Guid>
{
    Task<IQueryable<UsageRecord>> GetWithDetailAsync(CancellationToken cancellationToken);
    Task<IQueryable<UsageRecord>> GetWithAttemptsAsync(CancellationToken cancellationToken);
}

public interface IUsageAttemptRepository : IRepository<UsageRecordAttempt, Guid>
{
    Task<IQueryable<UsageRecordAttempt>> GetWithDetailAsync(CancellationToken cancellationToken);
}
