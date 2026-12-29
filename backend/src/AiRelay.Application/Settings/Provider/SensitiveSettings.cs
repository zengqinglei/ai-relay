using Leistd.Settings.Definitions;

namespace AiRelay.Application.Settings.Provider;

/// <summary>写入或清除要求近期验证的系统设置：安全策略，以及决定凭据与数据发往何处的外部连接。</summary>
/// <remarks>
/// <para>敏感度是项目的安全策略，在这里一处声明，不标在设置定义上。机密设置（<see cref="ISettingDefinition.IsEncrypted"/>）一律算；
/// 其余按分组或设置名列出。显示、运维开关、数据保留这类日常设置不要求，管理员连着改多项时不反复验证。</para>
/// <para>判定入口是 Api 设置写入端点的过滤器 <c>SensitiveSettingVerification</c>，写入与清除一样：本地身份形态走近期验证守卫，
/// 资源服务形态走二次验证，回应与 <c>[RequireStepUp]</c> 一致。</para>
/// </remarks>
public static class SensitiveSettings
{
    // 分组内的设置都算：登录与会话安全策略（含敏感操作二次验证本身）、发信与第三方登录、调用 Identity 的服务连接
    private static readonly HashSet<string> Groups = new(StringComparer.Ordinal)
    {
        SettingConstant.Groups.Security,
        SettingConstant.Groups.Email,
        SettingConstant.Groups.ExternalLogin,
    };

    // 分组之外单列的设置：遥测导出地址决定日志与追踪发往哪里（凭据头是机密设置，已经算在内）
    private static readonly HashSet<string> Names = new(StringComparer.Ordinal)
    {
        SettingConstant.Telemetry.ExportEndpoint,
    };

    /// <summary>该设置的写入与清除是否要求近期验证。</summary>
    /// <param name="definition">设置定义。</param>
    public static bool Contains(ISettingDefinition definition) =>
        definition.IsEncrypted
        || Names.Contains(definition.Name)
        || (definition.Group is { } group && Groups.Contains(group));
}
