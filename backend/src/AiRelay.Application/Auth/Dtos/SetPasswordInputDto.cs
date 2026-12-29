using System.ComponentModel.DataAnnotations;
using AiRelay.Domain.Users.Policies;

namespace AiRelay.Application.Auth.Dtos;

/// <summary>给没有本地口令的账号（只经外部登录建立）设置第一个口令。</summary>
/// <remarks>账号本来没有口令，近期验证靠会话本身（二次验证或刚登录过），见 <c>IReauthenticationGuard</c>。</remarks>
public record SetPasswordInputDto
{
    [Display(Name = "New password")]
    [Required(ErrorMessage = "{0} is required.")]
    // 仅快速反馈；权威在服务端 PasswordPolicy
    [StringLength(PasswordPolicy.MaximumLength, MinimumLength = PasswordPolicy.MinimumLength,
        ErrorMessage = "{0} must be between {2} and {1} characters.")]
    public string NewPassword { get; init; } = null!;

    [Display(Name = "Confirm password")]
    [Required(ErrorMessage = "{0} is required.")]
    public string ConfirmPassword { get; init; } = null!;
}
