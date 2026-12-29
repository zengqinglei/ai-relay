using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.ApiKeys.Dtos;

/// <summary>
/// 更新 API Key 输入 DTO
/// </summary>
public record UpdateApiKeyInputDto
{
    /// <summary>
    /// API Key 名称
    /// </summary>
    [Display(Name = "API key name")]
    [MaxLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Name { get; init; }

    /// <summary>
    /// 描述
    /// </summary>
    [Display(Name = "API key description")]
    [MaxLength(1024, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Description { get; init; }

    /// <summary>
    /// 过期时间（null 表示永不过期）
    /// </summary>
    public DateTime? ExpiresAt { get; init; }

    /// <summary>
    /// 绑定分组列表（全量更新）
    /// </summary>
    [Display(Name = "Bound groups")]
    public List<ApiKeyBindGroupInputDto> Bindings { get; init; } = new();
}
