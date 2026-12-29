using AiRelay.Infrastructure;
using Leistd.Lock.Redis.Options;
using Microsoft.Extensions.Caching.StackExchangeRedis;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace AiRelay.UnitTests.Registration;

/// <summary>
/// 一个应用前缀派生缓存与锁的键前缀；值原样使用，业务直连键经选项取同一个值。
/// </summary>
/// <remarks>只读解析出的选项，不解析 Redis 连接（它一构造就去连 Redis）。</remarks>
public sealed class RedisKeyspaceTests
{
    [Fact]
    public void Cache_and_lock_keys_live_under_the_app_name_by_default()
    {
        using var provider = Compose([]);

        Assert.Equal("airelay:", provider.GetRequiredService<IOptions<RedisCacheOptions>>().Value.InstanceName);
        Assert.Equal("airelay:lock:", provider.GetRequiredService<IOptions<RedisLockOptions>>().Value.KeyPrefix);
        Assert.Equal("airelay:", provider.GetRequiredService<IOptions<RedisKeyspaceOptions>>().Value.KeyPrefix);
    }

    // 前缀由业务项目决定风格：不补分隔符、不校验格式，空串也照用
    [Theory]
    [InlineData("shop.backoffice/", "shop.backoffice/lock:")]
    [InlineData("", "lock:")]
    public void A_configured_prefix_is_used_as_is(string prefix, string lockPrefix)
    {
        using var provider = Compose(new() { ["Redis:KeyPrefix"] = prefix });

        Assert.Equal(prefix, provider.GetRequiredService<IOptions<RedisCacheOptions>>().Value.InstanceName);
        Assert.Equal(lockPrefix, provider.GetRequiredService<IOptions<RedisLockOptions>>().Value.KeyPrefix);
        Assert.Equal(prefix, provider.GetRequiredService<IOptions<RedisKeyspaceOptions>>().Value.KeyPrefix);
    }

    private static ServiceProvider Compose(Dictionary<string, string?> settings)
    {
        settings["ConnectionStrings:Redis"] = "localhost:6379,abortConnect=false";
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddAiRelayCacheAndLock(configuration);
        return services.BuildServiceProvider();
    }
}
