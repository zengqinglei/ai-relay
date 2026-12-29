using AiRelay.Application.UsageRecords.AppServices;
using AiRelay.Application.UsageRecords.Dtos.Lifecycle;
using AiRelay.Application.UsageRecords.Queue;
using AiRelay.Application.UsageRecords.Workers;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;

namespace AiRelay.UnitTests.Application.UsageRecords;

public sealed class UsageQueueTests
{
    [Fact]
    public async Task Shutdown_closes_the_writer_and_drains_pending_attempts_in_order()
    {
        var recorder = new Recorder();
        await using var services = new ServiceCollection()
            .AddSingleton<IUsageLifecycleAppService>(recorder).BuildServiceProvider();
        using var worker = new AccountUsageRecordWorker(services, NullLogger<AccountUsageRecordWorker>.Instance);
        await worker.StartAsync(CancellationToken.None);
        var attempt = new UsageRecordAttemptEndItem(Guid.NewGuid(), 1, 200, 1, UsageStatus.Success, null, null);
        Assert.True(worker.TryEnqueue(attempt));
        await recorder.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.True(worker.TryEnqueue(attempt with { AttemptNumber = 2 }));

        var shutdown = worker.StopAsync(new CancellationToken(canceled: true));
        Assert.False(worker.TryEnqueue(attempt));
        Assert.False(shutdown.IsCompleted);
        recorder.Release.SetResult();
        await shutdown.WaitAsync(TimeSpan.FromSeconds(10));

        Assert.Equal([1, 2], recorder.Attempts);
    }

    private sealed class Recorder : IUsageLifecycleAppService
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public List<int> Attempts { get; } = [];

        public async Task CompleteAttemptAsync(CompleteAttemptInputDto input, CancellationToken cancellationToken = default)
        {
            Started.TrySetResult();
            await Release.Task.WaitAsync(cancellationToken);
            Attempts.Add(input.AttemptNumber);
        }

        public Task<StartUsageOutputDto> StartUsageAsync(StartUsageInputDto input, CancellationToken cancellationToken = default)
            => throw new NotSupportedException();

        public Task StartAttemptAsync(StartAttemptInputDto input, CancellationToken cancellationToken = default)
            => throw new NotSupportedException();

        public Task FinishUsageAsync(FinishUsageInputDto input, CancellationToken cancellationToken = default)
            => throw new NotSupportedException();
    }
}
