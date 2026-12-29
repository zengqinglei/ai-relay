using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>整体更新机器客户端。</summary>
public record UpdateServiceClientInputDto
{
    /// <summary>显示名称。</summary>
    [Display(Name = "Display name")]
    [MaxLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? DisplayName { get; init; }

    /// <summary>可调用的服务 API 名。</summary>
    public List<string> Scopes { get; init; } = [];

    /// <summary>允许直接调用（client_credentials）。</summary>
    public bool ClientCredentials { get; init; }

    /// <summary>允许令牌交换；关闭时交换目标一并清空。</summary>
    public bool TokenExchange { get; init; }

    /// <summary>交换目标的服务 API 名，必须也在 <see cref="Scopes"/> 里。</summary>
    public List<string> ExchangeTargets { get; init; } = [];

    /// <summary>合作方名称；只对外部合作方保存。</summary>
    [Display(Name = "Partner name")]
    [MaxLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? PartnerName { get; init; }

    /// <summary>合作方联系方式；只对外部合作方保存。</summary>
    [Display(Name = "Partner contact")]
    [MaxLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? PartnerContact { get; init; }

    /// <summary>合作方备注；只对外部合作方保存。</summary>
    [Display(Name = "Partner note")]
    [MaxLength(1000, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? PartnerNote { get; init; }
}
