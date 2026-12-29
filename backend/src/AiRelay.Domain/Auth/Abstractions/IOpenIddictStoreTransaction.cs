namespace AiRelay.Domain.Auth.Abstractions;

/// <summary>在 OpenIddict 存储的数据库事务里执行一组写入：回调正常返回才提交，抛出则整体回滚。</summary>
/// <remarks>
/// OpenIddict 的 EF 存储直接使用自己的上下文，不在 Leistd 工作单元里；同一作用域里的 scope 与 application 管理器共用这个事务。
/// 实现在 Infrastructure（开在 <c>OpenIddictDbContext</c> 上）。
/// </remarks>
public interface IOpenIddictStoreTransaction
{
    Task ExecuteAsync(Func<CancellationToken, Task> action, CancellationToken cancellationToken = default);
}
