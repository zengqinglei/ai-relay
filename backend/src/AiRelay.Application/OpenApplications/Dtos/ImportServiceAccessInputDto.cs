namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>应用服务访问清单。</summary>
public record ImportServiceAccessInputDto
{
    /// <summary>要应用的清单。</summary>
    public ServiceAccessManifestDto Manifest { get; init; } = new();
}
