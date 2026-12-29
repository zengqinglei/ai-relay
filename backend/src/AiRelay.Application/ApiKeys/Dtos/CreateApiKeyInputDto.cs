using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.ApiKeys.Dtos;

/// <summary>
/// 创建 API Key 输入 DTO
/// </summary>
public record CreateApiKeyInputDto
{
    /// <summary>
    /// 名称
    /// </summary>
    [Display(Name = "API key name")]
    [Required(ErrorMessage = "{0} is required.")]
    [StringLength(256, MinimumLength = 1, ErrorMessage = "{0} must be between {2} and {1} characters.")]
    public required string Name { get; init; }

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
    /// 自定义密钥值（为空则自动生成，6-48位，必须包含数字和字母，可选 - 和 _）
    /// </summary>
    [Display(Name = "Key value")]
    [RegularExpression(@"^(?=.*[0-9])(?=.*[a-zA-Z])[a-zA-Z0-9_-]{6,48}$",
        ErrorMessage = "{0} must contain 6 to 48 characters including letters and digits. Hyphens and underscores are allowed.")]
    public string? CustomSecret { get; init; }

    /// <summary>
    /// 绑定分组列表
    /// </summary>
    [Display(Name = "Bound groups")]
    public List<ApiKeyBindGroupInputDto> Bindings { get; init; } = new();
}
