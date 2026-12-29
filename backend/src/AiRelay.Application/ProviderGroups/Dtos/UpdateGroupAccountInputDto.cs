using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.ProviderGroups.Dtos;

/// <summary>
/// 更新分组账户配置输入 DTO
/// </summary>
public class UpdateGroupAccountInputDto
{
    /// <summary>
    /// 优先级
    /// </summary>
    [Range(0, int.MaxValue, ErrorMessage = "{0} must be 0 or greater.")]
    [Display(Name = "Priority")]
    public int Priority { get; set; }

    /// <summary>
    /// 权重
    /// </summary>
    [Range(1, 1000, ErrorMessage = "{0} must be between {1} and {2}.")]
    [Display(Name = "Weight")]
    public int Weight { get; set; }
}
