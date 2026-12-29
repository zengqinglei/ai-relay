using System.ComponentModel.DataAnnotations;

namespace AiRelay.Application.Auth.Dtos;

/// <summary>没有第二因子的本人用口令重新验证。</summary>
public sealed record ReauthenticatePasswordInputDto
{
    /// <summary>本人的当前口令。</summary>
    [Display(Name = "Current password")]
    [Required(ErrorMessage = "{0} is required.")]
    [StringLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string Password { get; init; } = null!;
}
