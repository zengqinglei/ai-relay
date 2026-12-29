namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>清单与当前环境的差异：新建、对齐（字段级差异）与当前环境多出来的项（只列出，不删除）。不含密钥。</summary>
public record ServiceAccessPreviewOutputDto
{
    public List<ServiceAccessChangeOutputDto> Created { get; init; } = [];

    public List<ServiceAccessChangeOutputDto> Aligned { get; init; } = [];

    public List<ServiceAccessChangeOutputDto> Extra { get; init; } = [];
}

/// <summary>一项差异。</summary>
public record ServiceAccessChangeOutputDto
{
    public const string ServiceApiKind = "serviceApi";
    public const string ServiceClientKind = "serviceClient";

    /// <summary><see cref="ServiceApiKind"/> 或 <see cref="ServiceClientKind"/>。</summary>
    public string Kind { get; init; } = string.Empty;

    /// <summary>服务 API 名或 Client ID。</summary>
    public string Name { get; init; } = string.Empty;

    /// <summary>对齐项的字段差异；其余为空。</summary>
    public List<ServiceAccessFieldChangeOutputDto> Changes { get; init; } = [];
}

/// <summary>一个字段的当前值与清单值，按清单字段名标识；布尔值写作 <c>true</c>/<c>false</c>，列表按名称排序后以逗号连接。</summary>
public record ServiceAccessFieldChangeOutputDto
{
    public string Field { get; init; } = string.Empty;

    public string? Current { get; init; }

    public string? Desired { get; init; }
}
