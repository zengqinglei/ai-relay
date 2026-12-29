using System.ComponentModel.DataAnnotations;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using Leistd.Data.Paging;

namespace AiRelay.Application.ProviderGroups.Dtos;

/// <summary>
/// 获取提供商分组分页列表输入 DTO
/// </summary>
public record GetProviderGroupPagedInputDto : PageRequest
{
    /// <summary>
    /// 分组名称（模糊搜索）
    /// </summary>
    [Display(Name = "Group name")]
    [MaxLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Keyword { get; init; }
    
    public Provider? Provider { get; init; }

    [Display(Name = "Assigned users")]
    public Guid? AssignedUserId { get; init; }

    [Display(Name = "Public visibility")]
    public bool? IsPublic { get; init; }

    [Display(Name = "My records")]
    public bool? OnlyCurrentUserVisible { get; init; }
}
