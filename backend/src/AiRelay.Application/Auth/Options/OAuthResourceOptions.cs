namespace AiRelay.Application.Auth.Options;

/// <summary>本应用的 API 资源，配置节 OAuth。</summary>
/// <remarks>下游服务 API、机器客户端与授权登记在库里，由开放应用页或服务访问清单（DbMigrator <c>--service-access</c>）维护。</remarks>
public sealed class OAuthResourceOptions
{
    public const string SectionName = "OAuth";

    /// <summary>签发方的公开首页地址，与授权服务器共用 OAuth:Issuer。</summary>
    public string? Issuer { get; set; }
    /// <summary>本服务 API 的资源标识（访问令牌的受众）。同名登记为 scope：客户端申请它，签发的令牌才能调用本服务的 API。</summary>
    public string Resource { get; set; } = "airelay-api";
}

