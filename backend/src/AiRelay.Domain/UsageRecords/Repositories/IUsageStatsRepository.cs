namespace AiRelay.Domain.UsageRecords.Repositories;

public interface IUsageStatsRepository
{
    Task AccumulateApiKeyAsync(Guid id, long tokens, decimal cost, bool isSuccess, DateTime anchor, CancellationToken cancellationToken = default);
    Task AccumulateAccountCallAsync(Guid id, bool isSuccess, DateTime anchor, CancellationToken cancellationToken = default);
    Task AccumulateAccountCostAsync(Guid id, long tokens, decimal cost, DateTime anchor, CancellationToken cancellationToken = default);
}
