using Leistd.Lock.Core;
using Leistd.Lock.Memory.HostedServices;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;

namespace Leistd.Lock.Memory;

public static class DependencyInjection
{
    /// <summary>
    /// 注册内存本地锁（Singleton + IHostedService）
    /// 适用于单机部署、集成测试场景
    /// </summary>
    public static IServiceCollection AddMemoryLocalLock(this IServiceCollection services)
    {
        // 所有内存锁入口和清理服务必须共享同一份信号量。
        services.TryAddSingleton<MemoryLocalLock>();
        services.TryAddSingleton<ILocalLock>(sp => sp.GetRequiredService<MemoryLocalLock>());
        services.TryAddSingleton<ILock>(sp => sp.GetRequiredService<MemoryLocalLock>());
        services.TryAddSingleton<IDistributedLock>(sp =>
        {
            sp.GetRequiredService<ILogger<MemoryLocalLock>>().LogWarning(
                "Using an in-memory lock for IDistributedLock. Mutual exclusion is limited to a single process.");
            return sp.GetRequiredService<MemoryLocalLock>();
        });
        services.AddHostedService<MemoryLockCleanupHostedService>();
        return services;
    }
}
