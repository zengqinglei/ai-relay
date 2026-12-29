namespace AiRelay.Api.Hosting;

/// <summary>服务端占用的路径前缀：这些前缀下的请求属于本服务，不属于前端路由。</summary>
/// <remarks>前端回退、状态码页、受限会话拦截等按前缀判断的地方都引用这里，不各写一份。</remarks>
public static class ServerPaths
{
    /// <summary>对外业务接口。</summary>
    public const string Api = "/api";

    /// <summary>服务间机器接口，只在集群内可达（入口不转发）。</summary>
    public const string Internal = "/internal";

    /// <summary>健康检查探针。</summary>
    public const string Health = "/healthz";

    /// <summary>实时 Hub。</summary>
    public const string Hubs = "/hubs";

    /// <summary>认证协议端点。</summary>
    public const string Connect = "/connect";

    /// <summary>众所周知的发现文档。</summary>
    public const string WellKnown = "/.well-known";

    /// <summary>全部服务端前缀。</summary>
    public static readonly IReadOnlyList<string> All = [Api, Internal, Health, Hubs, Connect, WellKnown];
}
