namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>更新服务 API；名称与受众不可修改。</summary>
public record UpdateServiceApiInputDto : ServiceApiSettingsInputDto
{
    /// <summary>停用：不再签发以它为受众的新令牌，已有授权保留。</summary>
    public bool Disabled { get; init; }
}
