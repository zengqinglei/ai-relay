namespace AiRelay.Application.Shared;

/// <summary>Identity 签进本人访问令牌、供资源服务本地判定二次验证的声明名。</summary>
/// <remarks>
/// 描述签发此刻的状态（与描述认证事件的 <c>acr</c>、<c>auth_time</c> 不同），每次签发重算，变更在下一枚令牌生效。
/// 令牌没有这些声明时资源服务取严：视为有第二因子、开启、默认有效期。
/// </remarks>
public static class StepUpStateClaimTypes
{
    /// <summary>本人此刻有没有第二因子（布尔）；工作区令牌指宿主账号。</summary>
    public const string HasSecondFactor = "has_second_factor";

    /// <summary>令牌所属租户的「敏感操作二次验证」开关（布尔）。</summary>
    public const string Enabled = "step_up_enabled";

    /// <summary>令牌所属租户的二次验证有效期（整数秒）。</summary>
    public const string MaxAge = "step_up_max_age";
}
