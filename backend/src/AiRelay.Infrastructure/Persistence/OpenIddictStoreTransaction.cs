using AiRelay.Domain.Auth.Abstractions;

namespace AiRelay.Infrastructure.Persistence;

/// <summary>在作用域内的 <see cref="OpenIddictDbContext"/> 上开数据库事务：OpenIddict 的 EF 存储在同一作用域里用的就是这个上下文。</summary>
internal sealed class OpenIddictStoreTransaction(OpenIddictDbContext dbContext) : IOpenIddictStoreTransaction
{
    public async Task ExecuteAsync(Func<CancellationToken, Task> action, CancellationToken cancellationToken = default)
    {
        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);
        await action(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }
}
