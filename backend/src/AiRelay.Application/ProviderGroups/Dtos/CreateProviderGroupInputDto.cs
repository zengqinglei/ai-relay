using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.ProviderGroups.Dtos;

/// <summary>
/// 创建提供商分组输入 DTO
/// </summary>
public record CreateProviderGroupInputDto
{
    /// <summary>
    /// 分组名称
    /// </summary>
    [Display(Name = "Group name")]
    [Required(ErrorMessage = "{0} is required.")]
    [StringLength(256, MinimumLength = 1, ErrorMessage = "{0} must be between {2} and {1} characters.")]
    public required string Name { get; init; }

    /// <summary>
    /// 分组描述
    /// </summary>
    [Display(Name = "Group description")]
    [MaxLength(1000, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Description { get; init; }

    [Display(Name = "Assigned users")]
    public List<Guid> AssignedUserIds { get; init; } = [];

    /// <summary>
    /// 是否启用粘性会话
    /// </summary>
    [Display(Name = "Sticky sessions")]
    public bool EnableStickySession { get; init; } = false;

    /// <summary>
    /// 粘性会话过期小时数
    /// </summary>
    [Range(1, 8760, ErrorMessage = "{0} must be between {1} and {2}.")]
    [Display(Name = "Sticky session lifetime in hours")]
    public int StickySessionExpirationHours { get; init; } = 1;

    /// <summary>
    /// 费率倍数
    /// </summary>
    [Range(0.01, 100, ErrorMessage = "{0} must be between {1} and {2}.")]
    [Display(Name = "Rate multiplier")]
    public decimal RateMultiplier { get; init; } = 1.0m;
}
