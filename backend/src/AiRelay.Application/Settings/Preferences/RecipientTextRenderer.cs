using System.Globalization;
using AiRelay.Application.Settings.Provider;
using Leistd.Security.Users;
using AiRelay.Application.Settings.Timing;

namespace AiRelay.Application.Settings.Preferences;

/// <summary>按收件人的生效语言和时区生成待投递或保存的文本。</summary>
/// <remarks>调用方先建立收件人的租户上下文。区域性只在同步渲染期间有效。</remarks>
/// <param name="currentUser">仅在生效语言缺失且收件人就是当前用户时沿用请求语言。</param>
/// <param name="preferenceStore">按收件人读取生效账户偏好。</param>
public sealed class RecipientTextRenderer(
    ICurrentUser currentUser,
    IAccountPreferenceStore preferenceStore)
{
    /// <summary>读取一次所需偏好，在收件人区域性下渲染，随后恢复调用方的区域性。</summary>
    /// <param name="userId">收件人的用户 Id。</param>
    /// <param name="render">同步渲染。需要显示时刻时，按传入的时区换算后格式化。</param>
    /// <param name="useTimeZone">正文需要显示收件人当地的时刻。否则给委托传 UTC，单语言形态无需读取偏好。</param>
    /// <param name="cancellationToken">偏好读取的取消令牌。</param>
    public async Task<TResult> RenderAsync<TResult>(
        Guid userId,
        Func<TimeZoneInfo, TResult> render,
        bool useTimeZone = false,
        CancellationToken cancellationToken = default)
    {
        var preferences = (await preferenceStore.GetForUserAsync(userId, cancellationToken))?.Preferences;
        var supported = SettingConstant.Display.SupportedLanguages;
        var culture = preferences?.Language switch
        {
            null or "" when currentUser.Id == userId => CultureInfo.CurrentUICulture,
            string language when supported.Contains(language, StringComparer.Ordinal) => CultureInfo.GetCultureInfo(language),
            _ => CultureInfo.GetCultureInfo(supported[0])
        };
        var timeZone = useTimeZone && UserTimeZoneProvider.TryResolveId(preferences?.TimeZone, out var resolved)
            ? resolved
            : TimeZoneInfo.Utc;
        var previousCulture = CultureInfo.CurrentCulture;
        var previousUiCulture = CultureInfo.CurrentUICulture;
        try
        {
            CultureInfo.CurrentCulture = culture;
            CultureInfo.CurrentUICulture = culture;
            return render(timeZone);
        }
        finally
        {
            CultureInfo.CurrentCulture = previousCulture;
            CultureInfo.CurrentUICulture = previousUiCulture;
        }
    }
}
