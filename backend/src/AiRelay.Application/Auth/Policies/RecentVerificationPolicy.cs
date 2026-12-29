using AiRelay.Application.Settings.Provider;
using Leistd.Settings.Resolution;

namespace AiRelay.Application.Auth.Policies;

/// <summary>当前租户生效的敏感操作二次验证策略。</summary>
/// <param name="Enabled">管理他人的敏感操作是否要求近期验证；本人账户安全与这组设置本身不受它影响。</param>
/// <param name="Window">认证时刻在此时长内算作近期验证过。</param>
public sealed record RecentVerificationPolicy(bool Enabled, TimeSpan Window);

/// <summary>解析当前租户生效的敏感操作二次验证策略。</summary>
/// <remarks>与 <see cref="ILoginSecurityPolicyProvider"/> 同型：租户级策略从设置读，改了下一次判定即生效。</remarks>
public interface IRecentVerificationPolicyProvider
{
    /// <summary>读取当前上下文（租户）生效的策略。</summary>
    /// <param name="cancellationToken">取消令牌。</param>
    Task<RecentVerificationPolicy> GetAsync(CancellationToken cancellationToken = default);
}

/// <inheritdoc cref="IRecentVerificationPolicyProvider" />
/// <param name="settingProvider">按当前上下文解析设置值。</param>
public sealed class RecentVerificationPolicyProvider(ISettingProvider settingProvider) : IRecentVerificationPolicyProvider
{
    /// <inheritdoc />
    public async Task<RecentVerificationPolicy> GetAsync(CancellationToken cancellationToken = default)
    {
        // 写入端按值域校验；库里被直接改成越界值时回到默认值，不把 0 分钟当作"永远过期"、也不放宽到上限之外
        var minutes = await settingProvider.GetAsync<int>(SettingConstant.Security.RecentVerificationWindowMinutes, cancellationToken);
        if (minutes is < SettingConstant.Security.MinRecentVerificationWindowMinutes
            or > SettingConstant.Security.MaxRecentVerificationWindowMinutes)
        {
            minutes = SettingConstant.Security.DefaultRecentVerificationWindowMinutes;
        }

        return new RecentVerificationPolicy(
            await settingProvider.GetAsync<bool>(SettingConstant.Security.RecentVerificationEnabled, cancellationToken),
            TimeSpan.FromMinutes(minutes));
    }
}
