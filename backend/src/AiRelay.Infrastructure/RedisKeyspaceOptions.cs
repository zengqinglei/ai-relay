using Microsoft.Extensions.Configuration;

namespace AiRelay.Infrastructure;

/// <summary>本应用在 Redis 上的键前缀：缓存、认证票据、分布式锁、实时背板与 Data Protection 密钥都由它派生。</summary>
/// <remarks>
/// <para>所有服务共用一个 Redis 的默认库（集群模式不支持选库），应用之间只靠前缀隔离；环境之间靠各自独立的 Redis 实例，前缀不带环境名。</para>
/// <para>同一服务的 API、Worker 与迁移、恢复作业必须取同一个值，否则锁不互斥、背板不互通、密钥环不共享；
/// 同一份代码起成不同的宿主（各自的数据与会话）时，各宿主覆盖成不同的值。值原样使用，不补分隔符。</para>
/// <para>业务自己直连 Redis 的键注入 <c>IOptions&lt;RedisKeyspaceOptions&gt;</c>，以 <see cref="KeyPrefix"/> 开头。</para>
/// </remarks>
public sealed class RedisKeyspaceOptions
{
    /// <summary>配置节：<c>Redis</c>。</summary>
    public const string SectionName = "Redis";

    /// <summary>键前缀，默认为应用名。</summary>
    public string KeyPrefix { get; set; } = "airelay:";

    /// <summary>注册期读取前缀：未配置时取默认值。</summary>
    public static string Resolve(IConfiguration configuration)
        => (configuration.GetSection(SectionName).Get<RedisKeyspaceOptions>() ?? new()).KeyPrefix;
}
