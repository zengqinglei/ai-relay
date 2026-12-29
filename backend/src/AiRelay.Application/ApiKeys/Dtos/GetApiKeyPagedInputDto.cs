using System.ComponentModel.DataAnnotations;
using Leistd.Data.Paging;

namespace AiRelay.Application.ApiKeys.Dtos;

/// <summary>
/// 获取 API Key 分页列表输入 DTO
/// </summary>
public record GetApiKeyPagedInputDto : PageRequest
{
    /// <summary>
    /// 搜索关键字（API Key 名称）
    /// </summary>
    [Display(Name = "Search")]
    [MaxLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Keyword { get; init; }

    /// <summary>
    /// 是否启用
    /// </summary>
    [Display(Name = "Active status")]
    public bool? IsActive { get; init; }

    /// <summary>
    /// 是否仅显示当前用户数据
    /// </summary>
    [Display(Name = "My records")]
    public bool? OnlyCurrentUser { get; init; }
}
