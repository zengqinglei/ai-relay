using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.AspNetCore.DataProtection.Repositories;
using Microsoft.AspNetCore.Hosting;
using AiRelay.Application.Shared;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
// 证书目录夹具的属性名就是 Directory，类内引用该类型用别名
using FileSystemDirectory = System.IO.Directory;

namespace AiRelay.IntegrationTests;

/// <summary>部署安全：开发环境以外，只在单机上成立的回落必须缺配即失败，而不是带着隐患照常启动。</summary>
/// <remarks>
/// 测试宿主跑在 Testing 环境（非开发环境），与预发、生产走同一条校验路径。
/// 每条用例只撤掉一项配置，断言启动失败且错误指明缺的是哪个键。
/// </remarks>
public sealed class DeploymentSafeguardsTests
{
    // 新版本必须能在旧配置上启动：Production 环境只给 .env.example 的必填键，宿主设置一律不填，全部启动校验仍须通过
    [Fact]
    public void Production_host_starts_with_only_the_required_deployment_keys()
    {
        using var certificates = new CertificateFiles();
        using var factory = new ProjectWebApplicationFactory();
        using var host = factory.WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Production");
            builder.UseSetting("OAuth:UseDevelopmentCertificates", "false");
            builder.UseSetting("OAuth:SigningCertificates:0:Path", Path.Combine(certificates.Directory, "signing-0.pfx"));
            builder.UseSetting("OAuth:SigningCertificates:0:Password", "test-password");
            builder.UseSetting("OAuth:EncryptionCertificates:0:Path", Path.Combine(certificates.Directory, "encryption-0.pfx"));
            builder.UseSetting("OAuth:EncryptionCertificates:0:Password", "test-password");
            // 测试夹具为方便测试预置的非必填项，在这里还原成部署未提供的样子；
            // 数据库、Redis、Data Protection 目录、RabbitMQ 与远端身份的必填键沿用夹具里的占位值
            builder.ConfigureAppConfiguration((_, configuration) => configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                // 生产默认的哈希强度（夹具为提速压低了它）
                ["PasswordHash:IterationCount"] = "220000",
                // 首次部署必填：库里还没有超级管理员时用来创建
                ["DefaultAdmin:Password"] = ProjectWebApplicationFactory.TestAdminPassword,
                ["Passkeys:RelyingPartyId"] = "",
                ["Passkeys:Origins:0"] = "",
                ["Passkeys:Origins:1"] = "",
                ["Leistd:Email:Smtp:Host"] = "smtp.example.test",
                ["Leistd:Email:Smtp:Port"] = "587",
                ["Leistd:Email:Smtp:DefaultFromAddress"] = "noreply@example.test",
                ["Leistd:Security:VerificationCodes:Key"] = "",
                ["UserRegistration:EnableEmailVerification"] = null,
            }));
        });

        host.Services.GetRequiredService<IStartupValidator>().Validate();
    }

    // 所有形态都有机密设置（如 OTLP 认证头）：本地密钥目录随容器重建而消失、多副本之间不共享，密文随之无法解密
    [Fact]
    public void Data_protection_keys_must_be_persisted_outside_development()
    {
        using var factory = new ProjectWebApplicationFactory();

        var exception = StartupFailure(factory, builder => builder.UseSetting("DataProtection:KeysPath", ""));

        Assert.Contains("DataProtection:KeysPath", exception.ToString(), StringComparison.Ordinal);
    }

    // 配置的目录就是宿主实际使用的密钥环：机密设置写入后，密钥落在该目录
    [Fact]
    public void Data_protection_keys_are_persisted_to_the_configured_directory()
    {
        var keysPath = Path.Combine(Path.GetTempPath(), $"ProjectTests-keys-probe-{Guid.NewGuid():N}");
        try
        {
            using var factory = new ProjectWebApplicationFactory();
            using var host = factory.WithWebHostBuilder(builder => builder.UseSetting("DataProtection:KeysPath", keysPath));

            var repository = host.Services.GetRequiredService<IOptions<KeyManagementOptions>>().Value.XmlRepository;
            var protector = host.Services.GetRequiredService<IDataProtectionProvider>().CreateProtector("ProjectTests.KeyRingProbe");
            Assert.Equal("probe", protector.Unprotect(protector.Protect("probe")));

            Assert.Equal(
                Path.GetFullPath(keysPath),
                Path.GetFullPath(Assert.IsType<FileSystemXmlRepository>(repository).Directory.FullName));
            Assert.NotEmpty(new DirectoryInfo(keysPath).GetFiles("key-*.xml"));
        }
        finally
        {
            var keys = new DirectoryInfo(keysPath);
            if (keys.Exists)
                keys.Delete(recursive: true);
        }
    }

    [Fact]
    public void Invalid_session_lifetime_fails_at_startup()
    {
        using var factory = new ProjectWebApplicationFactory();

        var exception = StartupFailure(factory, builder => builder.UseSetting("SessionCookie:SessionHours", "0"));
        Assert.Contains("SessionCookie lifetimes", exception.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void The_application_cookie_does_not_use_sliding_expiration()
    {
        using var factory = new ProjectWebApplicationFactory();

        var cookie = factory.Services.GetRequiredService<IOptionsMonitor<CookieAuthenticationOptions>>()
            .Get(AuthenticationSchemeNames.SessionCookie);
        Assert.False(cookie.SlidingExpiration);
    }

    // 开发证书默认关闭：每台机器各一份，多副本互不认、重建容器后令牌全部失效。未打开时必须给证书文件
    [Fact]
    public void Token_certificates_are_required_unless_development_certificates_are_enabled()
    {
        using var factory = new ProjectWebApplicationFactory();

        var exception = StartupFailure(factory, builder => builder.UseSetting("OAuth:UseDevelopmentCertificates", "false"));

        Assert.Contains("OAuth:SigningCertificates", exception.ToString(), StringComparison.Ordinal);
    }

    // 重叠轮换时集合里每一项都要可用：坏掉的一项若被跳过，JWKS 少一个 kid 或旧令牌解不开，要等请求失败才暴露
    [Theory]
    [InlineData("OAuth:EncryptionCertificates:1:Path", "missing.pfx", "OAuth:EncryptionCertificates:1:Path could not be loaded")]
    public void Every_token_certificate_entry_must_load(string key, string path, string expected)
    {
        using var certificates = new CertificateFiles();
        using var factory = new ProjectWebApplicationFactory();

        var exception = StartupFailure(factory, builder =>
        {
            certificates.Configure(builder);
            builder.UseSetting(key, path.Length == 0 ? "" : Path.Combine(certificates.Directory, path));
        });

        Assert.Contains(expected, exception.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Overlapping_signing_certificates_are_all_published()
    {
        using var certificates = new CertificateFiles();
        using var factory = new ProjectWebApplicationFactory();
        using var host = factory.WithWebHostBuilder(certificates.Configure);
        using var client = ProjectWebApplicationFactory.CreateProjectClient(host);
        client.BaseAddress = new Uri("https://localhost");

        using var keys = JsonDocument.Parse(await client.GetStringAsync("/.well-known/jwks"));

        var published = keys.RootElement.GetProperty("keys").EnumerateArray()
            .Where(key => key.GetProperty("use").GetString() == "sig").Select(key => key.GetProperty("kid").GetString()).ToHashSet();
        Assert.Equal(2, published.Count);
    }

    // 两张签名证书（当前一张、下一张）与两张加密证书，写成临时 PKCS#12 文件
    private sealed class CertificateFiles : IDisposable
    {
        public string Directory { get; } = FileSystemDirectory.CreateTempSubdirectory("token-certificates-").FullName;

        public CertificateFiles()
        {
            foreach (var name in new[] { "signing-0", "signing-1", "encryption-0", "encryption-1" })
            {
                using var rsa = RSA.Create(2048);
                var request = new CertificateRequest($"CN={name}", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
                using var certificate = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(30));
                File.WriteAllBytes(Path.Combine(Directory, name + ".pfx"), certificate.Export(X509ContentType.Pkcs12, "test-password"));
            }
        }

        public void Configure(IWebHostBuilder builder)
        {
            builder.UseSetting("OAuth:UseDevelopmentCertificates", "false");
            foreach (var (section, prefix) in new[] { ("SigningCertificates", "signing"), ("EncryptionCertificates", "encryption") })
                for (var index = 0; index < 2; index++)
                {
                    builder.UseSetting($"OAuth:{section}:{index}:Path", Path.Combine(Directory, $"{prefix}-{index}.pfx"));
                    builder.UseSetting($"OAuth:{section}:{index}:Password", "test-password");
                }
        }

        public void Dispose() => FileSystemDirectory.Delete(Directory, recursive: true);
    }

    // 缺 Redis 不阻止启动（单实例合法），但非开发环境必须在启动日志里留下降级说明
    [Theory]
    [InlineData("Testing", true)]
    [InlineData("Development", false)]
    public void A_missing_redis_connection_is_reported_at_startup_outside_development(string environment, bool expected)
    {
        using var factory = new ProjectWebApplicationFactory();
        using var host = factory.WithWebHostBuilder(builder => builder
            .UseEnvironment(environment)
            .UseSetting("ConnectionStrings:Redis", ""));

        using var client = host.CreateClient();

        Assert.Equal(expected, host.Services.GetFakeLogCollector().GetSnapshot()
            .Any(record => record.Message.Contains("ConnectionStrings:Redis is not configured", StringComparison.Ordinal)));
    }

    private static Exception StartupFailure(ProjectWebApplicationFactory factory, Action<IWebHostBuilder> configure)
    {
        using var host = factory.WithWebHostBuilder(configure);
        return Assert.ThrowsAny<Exception>(() => host.CreateClient());
    }
}
