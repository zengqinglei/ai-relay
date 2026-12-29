using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.ProviderAccounts.Dtos;

/// <summary>
/// 启用提供商账户输入 DTO
/// </summary>
public class EnableAccountTokenInputDto
{
    /// <summary>
    /// 备注（可选）
    /// </summary>
    [Display(Name = "Notes")]
    [MaxLength(500, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Remark { get; init; }
}
