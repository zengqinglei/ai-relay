namespace AiRelay.Application.Settings.Provider;

/// <summary>设置名称常量。</summary>
/// <remarks>
/// 设置名是跨前后端的字符串契约，集中在此避免两侧各写一份字面量后漂移。
/// </remarks>
public static class SettingConstant
{
    /// <summary>设置分组标识。</summary>
    /// <remarks>
    /// <para>分组决定设置页左侧的分类，词条键按 <c>SettingGroup:{标识}</c> 推导。
    /// 与设置名一样是跨前后端的字符串契约：界面按标识选中分类，因此它不能随文案改动。</para>
    /// <para>按管理员要完成的事归组，不按组件归组：新设置先归入已有分组。系统设置的每个分组对应一条管理子权限，
    /// 见 <see cref="SettingGroupPermissions"/>。</para>
    /// </remarks>
    public static class Groups
    {
        /// <summary>界面显示：语言、时区这类"怎么呈现"的偏好。</summary>
        public const string Display = "Display";

        /// <summary>运维：进程怎么跑的开关（日志级别等），多为进程级。</summary>
        public const string Operations = "Operations";

        /// <summary>数据保留：过期数据（操作记录、通知）保留多久、是否清理，进程级。</summary>
        public const string Retention = "Retention";

        /// <summary>注册与验证：租户各自的注册策略。</summary>
        public const string Registration = "Registration";

        /// <summary>登录与会话：租户各自的登录失败锁定、两步验证、会话与敏感操作二次验证策略。</summary>
        public const string Security = "Security";

        /// <summary>邮件发送：进程级的 SMTP 参数。</summary>
        public const string Email = "Email";

        /// <summary>外部登录：进程级的第三方登录开关与客户端凭据。</summary>
        public const string ExternalLogin = "ExternalLogin";

        /// <summary>没写分组的设置的归处，避免它落在界面之外。</summary>
        public const string Other = "Other";
    }

    /// <summary>界面显示：组织给默认，个人可覆盖。</summary>
    public static class Display
    {
        /// <summary>界面语言（culture 名，如 <c>zh-CN</c>）。</summary>
        public const string Language = "Display.Language";

        /// <summary>支持的界面语言，即 <see cref="Language"/> 的候选值。</summary>
        /// <remarks>后端唯一的一份（Program 的 <c>AddJsonLocalization</c> 与设置候选值都读它），首项为默认语言；与前端 <c>LANG_OPTIONS</c> 须同集同序，由 <c>scripts/check-i18n.py</c> 核对。</remarks>
        public static readonly IReadOnlyList<string> SupportedLanguages = ["en", "zh-CN"];

        /// <summary>展示时区（IANA 名，如 <c>Asia/Shanghai</c>）。时间一律以 UTC 存储，仅展示时换算。</summary>
        public const string TimeZone = "Display.TimeZone";

        /// <summary>外观（亮、暗、跟随系统）。只有个人层；未设置沿用设备当前值，显式跟随系统随设备亮暗变化。</summary>
        public const string Theme = "Display.Theme";

        /// <summary><see cref="Theme"/> 的候选值，与前端 <c>THEME_MODES</c> 一致。</summary>
        public static readonly IReadOnlyList<string> ThemeModes = ["system", "light", "dark"];
    }

    /// <summary>日志开关。</summary>
    /// <remarks>
    /// 都是<b>进程级</b>（<c>SettingScopes.Host</c>）：一个进程只有一套日志管道，
    /// 按租户各存一份根本无从生效。改完立即对本进程生效，其它实例在下一次刷新周期跟上
    /// （设置组件的宿主级设置刷新，见 <c>Leistd:Settings:Hosting:RefreshInterval</c>）。
    /// </remarks>
    public static class Logging
    {
        /// <summary>全局最小日志级别（<c>Logging:LogLevel:Default</c>）；按类别配置的覆盖不受它影响。</summary>
        public const string MinimumLevel = "Logging.MinimumLevel";

        /// <summary>是否记录正常完成的请求；关闭后 5xx 仍记录。</summary>
        public const string RequestLogging = "Logging.RequestLogging";

        /// <summary>合法的日志级别取值，与 <c>Microsoft.Extensions.Logging.LogLevel</c> 的名称一致（不含 <c>None</c>）。</summary>
        /// <remarks>
        /// 写入校验与界面候选项都读这一份：分开写几份时，
        /// 加一档只改了一处，就会变成"选得出却写不进"或者反过来。
        /// </remarks>
        public static readonly IReadOnlyList<string> Levels =
            ["Trace", "Debug", "Information", "Warning", "Error", "Critical"];
    }

    /// <summary>遥测导出（OTLP）：开关、基地址与认证头。</summary>
    /// <remarks>
    /// <b>进程级</b>，归入运维分组。三项都即时生效：导出器常驻，发送层每次按当前值决定发不发、发到哪、带什么头。
    /// 地址与认证头的部署兜底是 <c>OTEL_EXPORTER_OTLP_ENDPOINT</c>、<c>OTEL_EXPORTER_OTLP_HEADERS</c>；
    /// 开关的部署兜底是部署地址是否配置。
    /// </remarks>
    public static class Telemetry
    {
        /// <summary>是否导出日志、指标与追踪。</summary>
        public const string ExportEnabled = "Telemetry.Export.Enabled";

        /// <summary>OTLP/HTTP 基地址（绝对 http/https 地址），各信号追加 <c>/v1/{signal}</c>。</summary>
        public const string ExportEndpoint = "Telemetry.Export.Endpoint";

        /// <summary>导出认证头，格式同 <c>OTEL_EXPORTER_OTLP_HEADERS</c>（<c>key1=value1,key2=value2</c>）。机密设置：加密落库、只写不读。</summary>
        public const string ExportHeaders = "Telemetry.Export.Headers";
    }

    /// <summary>操作记录保留期。</summary>
    /// <remarks>
    /// <b>进程级</b>：归档由一个后台任务跨租户统一执行，按租户各存一份无从生效。
    /// 设置值经宿主级设置配置源覆盖 <c>appsettings</c> 的 <c>Leistd:OperationRecords:Retention</c> 节，代码默认值就是该节的部署基线；
    /// 归档任务每轮取 Options 的当前值，下一轮即生效。执行时刻与批大小是部署调优参数，仍只在配置里。
    /// </remarks>
    public static class Audit
    {
        /// <summary>是否把超出保留期的操作记录搬入归档表。</summary>
        public const string RetentionEnabled = "Audit.RetentionEnabled";

        /// <summary>保留天数：早于"当前时刻减去该天数"的记录会被搬入归档表。</summary>
        public const string RetentionDays = "Audit.RetentionDays";

    }

    /// <summary>注册与验证策略。</summary>
    /// <remarks>
    /// 租户级：每个租户可以有自己的注册策略。默认值取绑定后的 <c>UserRegistrationOptions</c>；
    /// 部署配置覆盖属性初值，设置只做租户级覆盖。
    /// </remarks>
    public static class Registration
    {
        /// <summary>是否开放自助注册；不影响外部登录建号。</summary>
        public const string Enabled = "Registration.Enabled";

        /// <summary>外部登录是否自动创建账号。</summary>
        /// <remarks>不以 <c>Registration.</c> 开头：同前缀的设置在界面上归 <see cref="Enabled"/> 管，关闭自助注册会把它一起藏起来。</remarks>
        public const string ExternalEnabled = "ExternalRegistration.Enabled";

        /// <summary>是否要求邮箱验证。</summary>
        public const string EnableEmailVerification = "Registration.EnableEmailVerification";

        /// <summary>图形验证码有效期（分钟）。</summary>
        public const string CaptchaExpiryMinutes = "Registration.CaptchaExpiryMinutes";

        /// <summary>邮箱验证码有效期（分钟）。</summary>
        public const string EmailCodeExpiryMinutes = "Registration.EmailCodeExpiryMinutes";

        /// <summary>发送邮箱验证码的最小间隔（秒）。</summary>
        public const string EmailCodeSendIntervalSeconds = "Registration.EmailCodeSendIntervalSeconds";

        /// <summary>单个验证挑战允许的最大错误次数。</summary>
        public const string EmailCodeMaxAttempts = "Registration.EmailCodeMaxAttempts";

    }

    /// <summary>登录安全策略（租户级）。</summary>
    /// <remarks>
    /// 代码默认值即推荐值，不另设配置节：它们不是部署环境相关的参数。
    /// 敏感操作二次验证两项在签发本人访问令牌时写进声明，资源服务据此判定（见 <c>StepUpStateClaimTypes</c>）。
    /// </remarks>
    public static class Security
    {
        /// <summary>敏感操作二次验证：管理他人的敏感操作是否要求近期验证（本人账户安全与这组设置本身始终要求）。</summary>
        public const string RecentVerificationEnabled = "Security.RecentVerification.Enabled";

        /// <summary>敏感操作二次验证的有效期（分钟）：认证时刻在此时长内算作近期验证过。</summary>
        public const string RecentVerificationWindowMinutes = "Security.RecentVerification.WindowMinutes";

        /// <summary>有效期的默认值（分钟）。</summary>
        public const int DefaultRecentVerificationWindowMinutes = 5;

        /// <summary>有效期的下限（分钟）。</summary>
        public const int MinRecentVerificationWindowMinutes = 1;

        /// <summary>有效期的上限（分钟）。</summary>
        public const int MaxRecentVerificationWindowMinutes = 60;

        /// <summary>连续登录失败多少次后锁定账号；0 表示不锁定。</summary>
        public const string LockoutMaxFailedAttempts = "Security.LockoutMaxFailedAttempts";

        /// <summary>登录失败锁定的时长（分钟）。</summary>
        public const string LockoutDurationMinutes = "Security.LockoutDurationMinutes";

        /// <summary>是否要求所有人启用两步验证。</summary>
        public const string RequireTwoFactor = "Security.RequireTwoFactor";

        /// <summary>是否允许本人把邮箱验证码作为登录第二步。</summary>
        public const string AllowEmailTwoFactor = "Security.AllowEmailTwoFactor";

        /// <summary>会话空闲多少天后失效。</summary>
        public const string SessionIdleTimeoutDays = "Security.SessionIdleTimeoutDays";
        public const string AllowKeepSignedIn = "Security.AllowKeepSignedIn";
        public const string RememberDeviceDays = "Security.RememberDeviceDays";

        /// <summary>连续失败次数的默认阈值。</summary>
        public const int DefaultLockoutMaxFailedAttempts = 5;

        /// <summary>锁定时长的默认值（分钟）。</summary>
        public const int DefaultLockoutDurationMinutes = 15;

    }

    /// <summary>发信参数（SMTP）。</summary>
    /// <remarks>
    /// <para><b>进程级</b>（<c>SettingScopes.Host</c>）：发信通道是整个部署共用的，不按租户各配一套。</para>
    /// <para>设置值经宿主级设置配置源覆盖配置文件的 <c>Leistd:Email:Smtp</c> 节，发信端照常读 <c>IOptionsMonitor&lt;SmtpOptions&gt;</c>；
    /// 代码默认值是该节的部署基线：配置给基线，设置表给运行期覆盖，清除覆盖值即回到基线。
    /// 口令例外——它是机密设置，没有默认值，未设置时就是配置里的口令。</para>
    /// </remarks>
    public static class Email
    {
        /// <summary>SMTP 主机。</summary>
        public const string SmtpHost = "Email.SmtpHost";

        /// <summary>SMTP 端口。</summary>
        public const string SmtpPort = "Email.SmtpPort";

        /// <summary>是否启用传输层加密（465 用隐式 TLS，其余端口用 STARTTLS）。</summary>
        public const string SmtpEnableSsl = "Email.SmtpEnableSsl";

        /// <summary>登录用户名；留空表示匿名投递。</summary>
        public const string SmtpUsername = "Email.SmtpUsername";

        /// <summary>登录口令。机密设置：加密落库、只写不读。</summary>
        public const string SmtpPassword = "Email.SmtpPassword";

        /// <summary>默认发件地址。</summary>
        public const string DefaultFromAddress = "Email.DefaultFromAddress";

        /// <summary>默认发件显示名。</summary>
        public const string DefaultFromName = "Email.DefaultFromName";
    }

    /// <summary>外部登录提供方（GitHub、Google）的启用开关与客户端凭据。</summary>
    /// <remarks>
    /// <para><b>进程级</b>（<c>SettingScopes.Host</c>）：认证方案与回调地址整个部署共用，不按租户各配一套。</para>
    /// <para>设置值经宿主级设置配置源覆盖配置文件的 <c>ExternalAuth</c> 节，认证注册照常读 <c>IOptionsMonitor&lt;ExternalAuthOptions&gt;</c>；
    /// 开关的代码默认值是部署基线，客户端密钥是机密设置、没有默认值，未设置时就是配置里的密钥。
    /// 开关打开且两项凭据齐全时提供方才可用；凭据不全时只是不提供该入口，不拒绝写入。</para>
    /// </remarks>
    public static class ExternalLogin
    {
        /// <summary>是否启用 GitHub 登录。</summary>
        public const string GithubEnabled = "ExternalLogin.Github.Enabled";

        /// <summary>GitHub OAuth App 的 Client ID。</summary>
        public const string GithubClientId = "ExternalLogin.Github.ClientId";

        /// <summary>GitHub OAuth App 的 Client Secret。机密设置：加密落库、只写不读。</summary>
        public const string GithubClientSecret = "ExternalLogin.Github.ClientSecret";

        /// <summary>是否启用 Google 登录。</summary>
        public const string GoogleEnabled = "ExternalLogin.Google.Enabled";

        /// <summary>Google OAuth 客户端的 Client ID。</summary>
        public const string GoogleClientId = "ExternalLogin.Google.ClientId";

        /// <summary>Google OAuth 客户端的 Client Secret。机密设置：加密落库、只写不读。</summary>
        public const string GoogleClientSecret = "ExternalLogin.Google.ClientSecret";
    }

}
