using System.ComponentModel.DataAnnotations;
using AiRelay.Domain.ProviderAccounts.ValueObjects;

namespace AiRelay.Application.ProviderAccounts.Dtos;

/// <summary>
/// 更新提供商账户输入 DTO
/// </summary>
public class UpdateAccountTokenInputDto
{
    /// <summary>
    /// 账户名称
    /// </summary>
    [Display(Name = "Account name")]
    [MaxLength(256, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Name { get; init; }

    /// <summary>
    /// 额外属性
    /// </summary>
    [Display(Name = "Additional properties")]
    public Dictionary<string, string>? ExtraProperties { get; init; }

    /// <summary>
    /// Base URL
    /// </summary>
    [Display(Name = "Base URL")]
    [MaxLength(512, ErrorMessage = "{0} cannot exceed {1} characters.")]
    [RegularExpression(@"^(?:https?://.+|)$", ErrorMessage = "{0} has an invalid format.")]
    public string? BaseUrl { get; init; }

    /// <summary>
    /// 描述说明
    /// </summary>
    [Display(Name = "Description")]
    [MaxLength(1000, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Description { get; init; }

    /// <summary>
    /// 凭证 (可选更新)
    /// </summary>
    [Display(Name = "Credentials")]
    [MaxLength(2048, ErrorMessage = "{0} cannot exceed {1} characters.")]
    public string? Credential { get; init; }

    /// <summary>
    /// OAuth 授权码
    /// </summary>
    public string? AuthCode { get; init; }

    /// <summary>
    /// OAuth 会话 ID
    /// </summary>
    public string? SessionId { get; init; }

    /// <summary>
    /// 最大并发数（0 表示不限制）
    /// </summary>
    [Display(Name = "Maximum concurrency")]
    [Range(0, 1000, ErrorMessage = "{0} must be between {1} and {2}.")]
    public int? MaxConcurrency { get; init; }

    /// <summary>
    /// 调度优先级（值越小优先级越高）
    /// </summary>
    [Display(Name = "Scheduling priority")]
    [Range(1, 1000, ErrorMessage = "{0} must be between {1} and {2}.")]
    public int? Priority { get; init; }

    /// <summary>
    /// 调度权重（同优先级内按权重分配）
    /// </summary>
    [Display(Name = "Scheduling weight")]
    [Range(1, 100, ErrorMessage = "{0} must be between {1} and {2}.")]
    public int? Weight { get; init; }

    /// <summary>
    /// 账户所属分组ID列表（空数组时自动回退到 default）
    /// </summary>
    [Display(Name = "Provider group")]
    public List<Guid>? ProviderGroupIds { get; init; }

    /// <summary>
    /// 模型白名单
    /// </summary>
    public List<string>? ModelWhites { get; init; }

    /// <summary>
    /// 模型映射规则
    /// </summary>
    public Dictionary<string, string>? ModelMapping { get; init; }

    /// <summary>
    /// 限流控制范围（按账户 / 按模型）
    /// </summary>
    public RateLimitScope? RateLimitScope { get; init; }

    /// <summary>
    /// 是否允许伪装为官方客户端
    /// </summary>
    public bool? AllowOfficialClientMimic { get; init; }

    /// <summary>
    /// 流健康度检查 (主动拦截没有输出或是带有错误抛出的残缺数据流)
    /// </summary>
    public bool? IsCheckStreamHealth { get; init; }
}
