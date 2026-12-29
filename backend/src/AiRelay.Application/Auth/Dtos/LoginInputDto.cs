using System.ComponentModel.DataAnnotations;
using AiRelay.Domain.Users.Policies;

namespace AiRelay.Application.Auth.Dtos;

/// <summary>登录请求 DTO。</summary>
public record LoginInputDto
{
    /// <summary>用户名或邮箱。</summary>
    [Display(Name = "Username or email")]
    [Required(ErrorMessage = "{0} is required.")]
    [StringLength(256, MinimumLength = 3, ErrorMessage = "{0} must be between {2} and {1} characters.")]
    public string UsernameOrEmail { get; init; } = null!;

    /// <summary>密码。</summary>
    [Display(Name = "Password")]
    [Required(ErrorMessage = "{0} is required.")]
    // 只设与新建口令相同的上限，不校验口令策略：策略生效前设置的较短旧口令也必须能登录。
    [StringLength(PasswordPolicy.MaximumLength, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string Password { get; init; } = null!;

    /// <summary>请求使用可随活动续期的较长会话。</summary>
    public bool KeepSignedIn { get; init; }
}
