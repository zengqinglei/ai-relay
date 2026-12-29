namespace AiRelay.Application.ApiKeys.Dtos;

/// <summary>
/// API Key 输出 DTO
/// </summary>
public record ApiKeyOutputDto
{
    /// <summary>
    /// ID
    /// </summary>
    public required Guid Id { get; init; }

    /// <summary>
    /// 所属用户 ID
    /// </summary>
    public Guid UserId { get; init; }

    /// <summary>
    /// 所属用户名
    /// </summary>
    public string? Username { get; set; }

    /// <summary>
    /// 所属用户邮箱
    /// </summary>
    public string? Email { get; set; }

    /// <summary>
    /// 名称
    /// </summary>
    public required string Name { get; init; }

    /// <summary>
    /// 描述
    /// </summary>
    public string? Description { get; init; }

    /// <summary>
    /// 密钥（⚠️ 创建时返回明文，查询时显式解密返回）
    /// </summary>
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? Secret { get; set; }

    /// <summary>
    /// 是否启用
    /// </summary>
    public required bool IsActive { get; init; }

    /// <summary>
    /// 过期时间
    /// </summary>
    public DateTime? ExpiresAt { get; init; }

    /// <summary>
    /// 创建时间
    /// </summary>
    public required DateTime CreationTime { get; init; }

    /// <summary>
    /// 最后使用时间
    /// </summary>
    public DateTime? LastUsedAt { get; init; }

    /// <summary>
    /// 今日调用次数
    /// </summary>
    public long UsageToday { get; set; }

    /// <summary>
    /// 累计调用次数
    /// </summary>
    public long UsageTotal { get; set; }

    /// <summary>
    /// 今日消耗额度（USD）
    /// </summary>
    public decimal CostToday { get; set; }

    /// <summary>
    /// 累计消耗额度（USD）
    /// </summary>
    public decimal CostTotal { get; set; }

    /// <summary>
    /// 今日消耗 Token 数
    /// </summary>
    public long TokensToday { get; set; }

    /// <summary>
    /// 累计消耗 Token 数
    /// </summary>
    public long TokensTotal { get; set; }

    /// <summary>
    /// 绑定分组列表
    /// </summary>
    public List<ApiKeyBindingOutputDto> Bindings { get; set; } = new();
}
