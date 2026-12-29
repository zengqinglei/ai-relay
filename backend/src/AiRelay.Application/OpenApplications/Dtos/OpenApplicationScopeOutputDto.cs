namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>可授予开放应用的一个 scope。</summary>
public sealed record OpenApplicationScopeOutputDto
{
    /// <summary>scope 名；授予时的权限值为 <c>scp:</c> 加上它。</summary>
    public required string Name { get; init; }

    /// <summary>展示名。</summary>
    public required string DisplayName { get; init; }

    /// <summary>服务 API 的受众；标准 scope 为 null。</summary>
    public string? Audience { get; init; }
}
