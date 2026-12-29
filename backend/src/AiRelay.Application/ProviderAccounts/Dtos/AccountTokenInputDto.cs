using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.ProviderAccounts.Dtos;

[Serializable]
public record AccountTokenInputDto
{
    [Display(Name = "Account name")]
    [Required(ErrorMessage = "{0} is required.")]
    [StringLength(256, MinimumLength = 1, ErrorMessage = "{0} must be between {2} and {1} characters.")]
    public required string Name { get; init; }

    [Display(Name = "Additional properties")]
    public Dictionary<string, string>? ExtraProperties { get; set; }

    public string? AuthCode { get; init; }

    public string? CodeVerifier { get; init; }

    public string? AccessToken { get; set; }

    [Display(Name = "Base URL")]
    [MaxLength(512, ErrorMessage = "{0} cannot exceed {1} characters.")]
    [Url(ErrorMessage = "{0} has an invalid format.")]
    public string? BaseUrl { get; init; }
}
