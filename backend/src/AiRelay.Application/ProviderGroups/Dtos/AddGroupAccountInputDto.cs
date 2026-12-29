using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.ProviderGroups.Dtos;

/// <summary>
/// 添加账户到分组输入 DTO
/// </summary>
public class AddGroupAccountInputDto
{
    /// <summary>
    /// 账户TokenID
    /// </summary>
    [Required(ErrorMessage = "{0} is required.")]
    [Display(Name = "Account ID")]
    public Guid AccountTokenId { get; set; }

    /// <summary>
    /// 优先级（用于 Priority 策略，值越小优先级越高）
    /// </summary>
    [Range(0, int.MaxValue, ErrorMessage = "{0} must be 0 or greater.")]
    [Display(Name = "Priority")]
    public int Priority { get; set; } = 0;

    /// <summary>
    /// 权重（用于 WeightedRandom 策略）
    /// </summary>
    [Range(1, 1000, ErrorMessage = "{0} must be between {1} and {2}.")]
    [Display(Name = "Weight")]
    public int Weight { get; set; } = 1;
}
