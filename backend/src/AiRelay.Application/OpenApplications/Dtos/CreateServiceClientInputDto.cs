using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>新建机器客户端。</summary>
public record CreateServiceClientInputDto : UpdateServiceClientInputDto
{
    /// <summary>Client ID；格式与保留后缀由应用服务判定。</summary>
    [Display(Name = "Client ID")]
    [Required(ErrorMessage = "{0} is required.")]
    [MaxLength(100, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string ClientId { get; init; } = null!;

    /// <summary>类别：<c>internal</c> 内部服务或 <c>partner</c> 外部合作方，创建后不可修改。</summary>
    [Display(Name = "Client kind")]
    [Required(ErrorMessage = "{0} is required.")]
    [RegularExpression("^(internal|partner)$", ErrorMessage = "{0} is not an allowed value.")]
    public string Kind { get; init; } = null!;
}
