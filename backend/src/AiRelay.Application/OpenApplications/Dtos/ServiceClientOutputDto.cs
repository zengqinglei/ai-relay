namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>机器客户端（<c>applicationType=service</c>）。</summary>
public record ServiceClientOutputDto
{
    /// <summary>OpenIddict 记录 ID。</summary>
    public required string Id { get; init; }

    /// <summary>Client ID。</summary>
    public required string ClientId { get; init; }

    /// <summary>显示名称。</summary>
    public string? DisplayName { get; init; }

    /// <summary>类别：<c>internal</c> 内部服务或 <c>partner</c> 外部合作方。</summary>
    public required string Kind { get; init; }

    /// <summary>可调用的服务 API 名。</summary>
    public List<string> Scopes { get; init; } = [];

    /// <summary>允许直接调用（client_credentials）。</summary>
    public bool ClientCredentials { get; init; }

    /// <summary>允许令牌交换。</summary>
    public bool TokenExchange { get; init; }

    /// <summary>交换目标的服务 API 名，是 <see cref="Scopes"/> 的子集。</summary>
    public List<string> ExchangeTargets { get; init; } = [];

    /// <summary>合作方名称。</summary>
    public string? PartnerName { get; init; }

    /// <summary>合作方联系方式。</summary>
    public string? PartnerContact { get; init; }

    /// <summary>合作方备注。</summary>
    public string? PartnerNote { get; init; }

    /// <summary>以它为所属客户端的服务 API 名。</summary>
    public List<string> OwnedApis { get; init; } = [];

    /// <summary>创建时间；登记早于该属性的为空。</summary>
    public DateTimeOffset? CreationTime { get; init; }

    /// <summary>Client Secret，仅新建时返回一次。</summary>
    public string? ClientSecret { get; init; }
}
