using AiRelay.Infrastructure;
using Castle.DynamicProxy;
using Leistd.Lock.Abstractions;
using Leistd.Lock.Memory;
using Leistd.Lock.Redis;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using StackExchange.Redis;
using Xunit;

namespace AiRelay.UnitTests.Registration;

public class LockRegistrationTests
{
    [Fact]
    public async Task WithoutRedis_DistributedLock_ExcludesSameKeyAcrossScopes()
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<IConfiguration>(new ConfigurationManager());
        services.AddAiRelayCacheAndLock(new ConfigurationManager());
        await using var provider = services.BuildServiceProvider();
        using var first = provider.CreateScope();
        using var second = provider.CreateScope();
        var owner = first.ServiceProvider.GetRequiredService<IDistributedLock>();
        var contender = second.ServiceProvider.GetRequiredService<IDistributedLock>();

        Assert.Same(provider.GetRequiredService<MemoryLocalLock>(), owner);
        Assert.Same(provider.GetRequiredService<ILocalLock>(), owner);
        Assert.IsAssignableFrom<ILock>(owner);
        await using (await owner.LockAsync("same"))
        {
            Assert.Null(await contender.TryLockAsync("same", TimeSpan.Zero));
            await using var other = await contender.TryLockAsync("other", TimeSpan.Zero);
            Assert.NotNull(other);
        }

        await using var reacquired = await contender.TryLockAsync("same", TimeSpan.Zero);
        Assert.NotNull(reacquired);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void WithRedis_DistributedLock_ResolvesRedisImplementation(bool addMemoryLock)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<IConfiguration>(new ConfigurationManager());
        // 仅验证服务解析，禁止连接实际 Redis。
        services.AddSingleton(new ProxyGenerator().CreateInterfaceProxyWithoutTarget<IConnectionMultiplexer>());
        services.AddAiRelayCacheAndLock(new ConfigurationManager { ["ConnectionStrings:Redis"] = "localhost" });
        if (addMemoryLock)
            services.AddMemoryLocalLock();

        using var provider = services.BuildServiceProvider();
        Assert.IsType<RedisDistributedLock>(Assert.Single(provider.GetServices<IDistributedLock>()));
        Assert.IsType<RedisDistributedLock>(provider.GetRequiredService<IDistributedLock>());
    }
}
