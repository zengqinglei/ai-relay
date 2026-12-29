using System.ComponentModel.DataAnnotations;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using Leistd.Data.Paging;

namespace AiRelay.Application.ProviderAccounts.Dtos;

/// <summary>
/// 获取提供商账户分页列表输入 DTO
/// </summary>
public record GetAccountTokenPagedInputDto : PageRequest
{
    /// <summary>
    /// 搜索关键词（账户名称）
    /// </summary>
    [Display(Name = "Search")]
    [MaxLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Keyword { get; init; }

    /// <summary>
    /// 提供商筛选
    /// </summary>
    [Display(Name = "Provider")]
    public Provider? Provider { get; init; }

    /// <summary>
    /// 认证方式筛选
    /// </summary>
    [Display(Name = "Authentication method")]
    public AuthMethod? AuthMethod { get; init; }

    /// <summary>
    /// 启用状态筛选 (null=全部, true=已启用, false=已禁用)
    /// </summary>
    [Display(Name = "Active status")]
    public bool? IsActive { get; init; }

    /// <summary>
    /// 所属分组过滤（逗号分隔的 Guid 列表）
    /// </summary>
    [Display(Name = "Provider group")]
    public string[] ProviderGroupIds { get; init; } = [];
}
