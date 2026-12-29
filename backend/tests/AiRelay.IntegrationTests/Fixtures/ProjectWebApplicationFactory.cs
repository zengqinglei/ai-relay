using System.Net;
using System.Net.Http.Json;
using Leistd.MultiTenancy.Context;
using Leistd.Settings.Definitions;
using Leistd.Settings.Management;
using Leistd.UnitOfWork;
using AiRelay.Api.Options;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace AiRelay.IntegrationTests.Fixtures;

/// <summary>集成测试宿主：每个实例一份从已迁移模板库克隆出的 PostgreSQL 库（见 <see cref="PostgreSqlTestDatabase"/>）。</summary>
/// <remarks>
/// <para>走生产的 Npgsql 注册路径：唯一约束、查询翻译、事务与独立事务都与生产一致。
/// <see cref="WebApplicationFactory{TEntryPoint}.WithWebHostBuilder"/> 派生的宿主共用父实例的库。</para>
/// <para>本夹具一个服务一个库。控制库与业务库拆到不同实例、DbMigrator 命令行、跨进程共用的密钥环
/// 属于部署形态，在部署环境验收。</para>
/// </remarks>
public sealed class ProjectWebApplicationFactory : WebApplicationFactory<Program>
{
    /// <summary>测试宿主的超级管理员密码。唯一定义处。</summary>
    /// <remarks>
    /// 以字面量散在各调用点时，改动测试凭据要逐处追平；集中之后是改一行。
    /// 取值要满足密码策略（见 <c>PasswordPolicy</c>），否则测试宿主自己就起不来。
    /// </remarks>
    public const string TestAdminPassword = "IntegrationTests!Adm1n";

    /// <summary>
    /// 测试宿主（非 Development 环境）的会话 Cookie 名。写明期望值而不是读取实现的配置，
    /// 前缀一旦被改掉，所有取会话 Cookie 的用例都会失败。
    /// </summary>
    public const string SessionCookieName = "__Host-Http-AiRelay.Auth";

    /// <summary>
    /// 校验签发会话 Cookie 的 Set-Cookie 满足 <c>__Host-Http-</c> 前缀的全部条件：
    /// 浏览器对不满足的同名 Cookie 直接丢弃，只看名字测不出来。
    /// </summary>
    public static string AssertSessionCookieContract(HttpResponseMessage response)
    {
        var header = response.Headers.GetValues("Set-Cookie")
            .Single(value => value.StartsWith(SessionCookieName + "=", StringComparison.Ordinal));
        var attributes = header.Split(';').Skip(1).Select(part => part.Trim().ToLowerInvariant()).ToArray();
        Assert.Contains("secure", attributes);
        Assert.Contains("httponly", attributes);
        Assert.Contains("path=/", attributes);
        Assert.DoesNotContain(attributes, attribute => attribute.StartsWith("domain=", StringComparison.Ordinal));
        return header.Split(';', 2)[0];
    }


    // 派生宿主共用同一测试库，部署密钥和数据库保持相同生命周期。
    private readonly string encryptionKey = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
    private string? connectionString;

    // 每个宿主一份密钥目录：开发环境以外 Data Protection 要求显式的持久位置，测试给临时目录
    private readonly string dataProtectionKeysPath = Path.Combine(Path.GetTempPath(), $"ProjectTests-keys-{Guid.NewGuid():N}");


    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        // 专用环境而不是 Development：开发环境会自动加载开发者本机的 user-secrets 与 appsettings.Development.json，
        // 测试结果就随机器变化。测试需要的配置全部在下面显式给出
        builder.UseEnvironment("Testing");

        // 注册阶段就被读取的键（选锁与缓存实现、密钥位置）必须经 UseSetting 注入：
        // 下面 ConfigureAppConfiguration 加的配置在 Program 注册服务时还不可见，
        // 放在那里会被静默忽略——测试宿主会按开发机的环境变量去连 Redis。
        // 派生宿主会再次进入本方法，复用同一个库
        connectionString ??= PostgreSqlTestDatabase.CreateDatabase();
        builder.UseSetting("ConnectionStrings:Default", connectionString);
        builder.UseSetting("ConnectionStrings:Redis", "");
        builder.UseSetting("DataProtection:KeysPath", dataProtectionKeysPath);
        // OpenTelemetry 官方开关：测试宿主默认不注册采集与导出管道（每个宿主各带后台线程与缓冲，宿主一多就放大内存与耗时）。
        // 只在 Provider 构建前读取，所以也经 UseSetting；遥测自己的用例在派生宿主上设回 false
        builder.UseSetting(TelemetryExportOptions.SdkDisabledKey, "true");
        builder.UseSetting("OAuth:UseDevelopmentCertificates", "true");
        builder.UseSetting("Encryption:Key", encryptionKey);

        builder.ConfigureAppConfiguration((_, configuration) =>
        {
            configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["DefaultAdmin:Username"] = "admin",
                ["DefaultAdmin:Password"] = TestAdminPassword,
                // 每个宿主都要播种管理员、每次登录都要校验口令；生产工作因子让这两步占去集成测试的大半 CPU。
                // 哈希格式与默认值的契约由 PasswordHashingTests 按生产默认值验证
                ["PasswordHash:IterationCount"] = "1000",
                // 通行密钥的依赖方：软件认证器按它造响应（SoftwareAuthenticator.Origin）
                ["Passkeys:RelyingPartyId"] = "localhost",
                ["Passkeys:Origins:0"] = "https://localhost",
                // 测试客户端默认经 http://localhost 访问；可用性按当前请求来源判断，它也要在允许来源里
                ["Passkeys:Origins:1"] = "http://localhost",
                // 固定值即可：测试要的是确定性，不是保密性
                ["Leistd:Security:VerificationCodes:Key"] = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
                ["UserRegistration:EnableEmailVerification"] = "false",
            });
        });

        // 测试宿主关闭确定化：强制托管服务顺序启停（关闭并发路径），避免 WebApplicationFactory 释放时
        // Host.ForeachService 与已释放的 CancellationTokenSource 竞争，导致类清理期偶发 ObjectDisposedException。
        // 作用于工厂 → 覆盖所有测试类（Health / Localization / Notifications 等），而非逐类修补。
        builder.ConfigureServices(services =>
        {
            // 宿主日志管道上加一个收集提供程序：级别与类别过滤仍取宿主的 Logging 配置，
            // 断言看到的就是生产配置下会输出的记录（GetFakeLogCollector() 读取）
            services.AddLogging(logging => logging.AddFakeLogging());
            services.Configure<HostOptions>(options =>
            {
                options.ServicesStartConcurrently = false;
                options.ServicesStopConcurrently = false;
            });
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (!disposing)
        {
            return;
        }

        if (connectionString is not null)
        {
            PostgreSqlTestDatabase.DropDatabase(connectionString);
        }

        if (Directory.Exists(dataProtectionKeysPath))
        {
            Directory.Delete(dataProtectionKeysPath, recursive: true);
        }
    }

    public HttpClient CreateProjectClient() => CreateProjectClient(this);

    /// <summary>
    /// 供 <see cref="WebApplicationFactory{T}.WithWebHostBuilder"/> 派生出的宿主复用。
    /// 那个方法返回的是基类类型，拿不到本类的实例成员。
    /// </summary>
    public static HttpClient CreateProjectClient(WebApplicationFactory<Program> host)
    {
        return host.CreateClient(new WebApplicationFactoryClientOptions
        {
            AllowAutoRedirect = false,
            HandleCookies = false
        });
    }

    public Task<AuthenticatedSession> LoginAsync(
        string username,
        string password,
        CancellationToken cancellationToken = default,
        bool keepSignedIn = false)
        => LoginAsync(this, username, password, cancellationToken, keepSignedIn);

    public static async Task<AuthenticatedSession> LoginAsync(
        WebApplicationFactory<Program> host,
        string username,
        string password,
        CancellationToken cancellationToken = default,
        bool keepSignedIn = false)
    {
        var client = CreateProjectClient(host);
        var response = await client.PostAsJsonAsync(
            "/api/v1/auth/session-login",
            new { UsernameOrEmail = username, Password = password, KeepSignedIn = keepSignedIn },
            cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var cookie = string.Join("; ", response.Headers.GetValues("Set-Cookie")
            .Select(value => value.Split(';', 2)[0]));
        Assert.False(string.IsNullOrWhiteSpace(cookie));
        client.DefaultRequestHeaders.Add("Cookie", cookie);
        return new AuthenticatedSession(client, cookie);
    }

    /// <summary>经设置写入端直接写宿主（<paramref name="tenantId"/> 为 <see langword="null"/>）或某个租户的租户级设置。</summary>
    /// <remarks>
    /// 不经设置接口：有的设置一写就限制写入者自己的会话（例如"要求两步验证"对没启用的管理员即时生效），
    /// 用管理员会话写入之后连撤回的请求都发不出去。走的仍是写入端（定义校验、作用域缓存作废），下一个请求可见。
    /// </remarks>
    public static async Task SetTenantSettingAsync(
        WebApplicationFactory<Program> host,
        string name,
        string? value,
        Guid? tenantId = null)
    {
        await using var scope = host.Services.CreateAsyncScope();
        var services = scope.ServiceProvider;
        using var tenant = services.GetRequiredService<ICurrentTenant>().Change(tenantId);
        using var unitOfWork = services.GetRequiredService<IUnitOfWorkManager>().Begin(requiresNew: true);
        await services.GetRequiredService<ISettingManager>().SetAsync(name, value, SettingScopes.Tenant);
        await unitOfWork.CompleteAsync();
    }


    /// <summary>任一已登录主体的会话：本地身份登录默认管理员，资源服务注入测试主体。</summary>
    public static Task<AuthenticatedSession> SignInAsync(WebApplicationFactory<Program> host) =>
        LoginAsync(host, "admin", TestAdminPassword);
}

public sealed class AuthenticatedSession(
    HttpClient client,
    string cookie,
    IReadOnlyDictionary<string, string>? authenticationHeaders = null) : IDisposable
{
    public HttpClient Client { get; } = client;
    public string Cookie { get; } = cookie;
    public IReadOnlyDictionary<string, string> AuthenticationHeaders { get; } =
        authenticationHeaders ?? new Dictionary<string, string>();

    public void Dispose() => Client.Dispose();
}

