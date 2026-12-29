using AiRelay.Domain.UsageRecords.DomainServices;
using AiRelay.Domain.UsageRecords.Options;
using Leistd.BackgroundJobs.Recurring;
using Microsoft.Extensions.Options;

namespace AiRelay.Application.UsageRecords.BackgroundJobs;

/// <summary>按独立截止时间清理明细与摘要。禁用或保留期错误时不删除数据。</summary>
internal sealed class UsageCleanupJob(UsageRecordDomainService usage, IOptions<UsageCleanupOptions> options) : IRecurringJob
{
    public async Task ExecuteAsync(RecurringJobContext context, CancellationToken cancellationToken)
    {
        var retention = options.Value;
        if (!retention.Enabled)
            return;

        if (retention.DetailRetentionDays <= 0 || retention.RetentionDays <= 0)
            throw new InvalidOperationException("Usage retention must be positive.");

        await usage.CleanupExpiredRecordsAsync(retention.DetailRetentionDays, retention.RetentionDays, cancellationToken);
    }
}
