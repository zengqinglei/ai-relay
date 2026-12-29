namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>服务 API：一个 scope 与它对应的受众。</summary>
public record ServiceApiOutputDto
{
    /// <summary>scope 名，创建后不可修改。</summary>
    public required string Name { get; init; }

    /// <summary>受众（API 资源标识），创建后不可修改。</summary>
    public required string Audience { get; init; }

    /// <summary>显示名称。</summary>
    public string? DisplayName { get; init; }

    /// <summary>所属客户端：只有它能交换以本 API 为受众的用户令牌。</summary>
    public required string OwnerClientId { get; init; }

    /// <summary>可作令牌交换的目标。</summary>
    public bool ExchangeTarget { get; init; }

    /// <summary>对外开放：外部合作方只能被授予这类 API。</summary>
    public bool External { get; init; }

    /// <summary>已停用：不再签发以它为受众的新令牌。</summary>
    public bool Disabled { get; init; }

    /// <summary>本服务自己的 API，只读。</summary>
    public bool BuiltIn { get; init; }
}
