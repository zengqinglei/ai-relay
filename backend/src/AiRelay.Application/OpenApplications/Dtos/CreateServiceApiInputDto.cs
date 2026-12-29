using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>新建服务 API。</summary>
public record CreateServiceApiInputDto : ServiceApiSettingsInputDto
{
    /// <summary>scope 名；格式由应用服务判定。</summary>
    [Display(Name = "Name")]
    [Required(ErrorMessage = "{0} is required.")]
    [MaxLength(200, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string Name { get; init; } = null!;

    /// <summary>受众（API 资源标识）；下游服务把自己的 <c>Authentication:Audience</c> 设为同一个值。</summary>
    [Display(Name = "Audience")]
    [Required(ErrorMessage = "{0} is required.")]
    [MaxLength(200, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string Audience { get; init; } = null!;
}
