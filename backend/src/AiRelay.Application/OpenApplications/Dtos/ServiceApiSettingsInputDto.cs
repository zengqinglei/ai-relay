using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>服务 API 新建与更新共有的字段。</summary>
public abstract record ServiceApiSettingsInputDto
{
    /// <summary>显示名称。</summary>
    [Display(Name = "Display name")]
    [MaxLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? DisplayName { get; init; }

    /// <summary>所属客户端，必须是内部服务客户端。</summary>
    [Display(Name = "Owner client")]
    [Required(ErrorMessage = "{0} is required.")]
    [MaxLength(100, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string OwnerClientId { get; init; } = null!;

    /// <summary>可作令牌交换的目标。</summary>
    public bool ExchangeTarget { get; init; }

    /// <summary>对外开放。</summary>
    public bool External { get; init; }
}
