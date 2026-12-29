namespace AiRelay.Application.Auth.Dtos;

/// <summary>签发访问令牌时写入的二次验证状态（口径见 <c>ISecondFactorStatusAppService</c>）。</summary>
public sealed record StepUpStateOutputDto
{
    /// <summary>为 false 时可豁免二次验证：没有可用方式、也没有拒绝原因。</summary>
    public required bool HasSecondFactor { get; init; }

    /// <summary>「敏感操作二次验证」开关。</summary>
    public required bool Enabled { get; init; }

    /// <summary>二次验证的有效期。</summary>
    public required TimeSpan MaxAge { get; init; }
}
