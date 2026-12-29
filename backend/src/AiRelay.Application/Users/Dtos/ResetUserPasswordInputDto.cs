using System.ComponentModel.DataAnnotations;
using AiRelay.Domain.Users.Policies;

namespace AiRelay.Application.Users.Dtos;

/// <summary>重置用户密码：<see cref="Password"/> 是给对方设的新口令。</summary>
public record ResetUserPasswordInputDto
{
    [Display(Name = "Password")]
    [Required(ErrorMessage = "{0} is required.")]
    // 仅快速反馈；权威在服务端 PasswordPolicy
    [StringLength(PasswordPolicy.MaximumLength, MinimumLength = PasswordPolicy.MinimumLength,
        ErrorMessage = "{0} must be between {2} and {1} characters.")]
    public string Password { get; init; } = null!;
}
