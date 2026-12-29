using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Infrastructure.Persistence;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;
using Npgsql;
using OpenIddict.Abstractions;

namespace AiRelay.IntegrationTests;

/// <summary>服务访问清单的界面入口：预演、幂等与对齐、多出项保留、导出往返、整份拒绝、近期验证与操作记录、事务回滚。</summary>
/// <remarks>整个类共用一个库，服务 API 与客户端名都带随机后缀；导出往返与回滚各用独立的库。</remarks>
public sealed class ServiceAccessManifestTests(ProjectWebApplicationFactory factory)
    : AuthorizationTestBase(factory), IClassFixture<ProjectWebApplicationFactory>
{
    private const string BasePath = "/api/v1/open-applications/service-access";

    [Fact]
    public async Task A_manifest_is_previewed_then_applied_once_and_reapplying_it_changes_nothing()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var manifest = TwoServices(n);

        var preview = await PreviewAsync(admin.Client, manifest);
        Assert.Equal(
            [$"serviceApi:billing-{n}.read", $"serviceApi:orders-{n}.read", $"serviceClient:billing-{n}-service", $"serviceClient:orders-{n}-service"],
            preview.Created.Select(Key));
        Assert.Empty(preview.Aligned);
        Assert.False(await ClientExistsAsync(Factory, $"orders-{n}-service"));

        var secrets = await ImportServiceAccessAsync(admin.Client, manifest);
        Assert.Equal([$"billing-{n}-service", $"orders-{n}-service"], secrets.Keys.Order(StringComparer.Ordinal));
        var (status, body) = await TokenAsync($"orders-{n}-service", secrets[$"orders-{n}-service"], $"billing-{n}.read");
        Assert.True(status == HttpStatusCode.OK, body);

        var again = await PreviewAsync(admin.Client, manifest);
        Assert.Empty(again.Created);
        Assert.Empty(again.Aligned);
        Assert.Empty(await ImportServiceAccessAsync(admin.Client, manifest));
        // 密钥不变：第一次的密钥照样能用
        Assert.Equal(HttpStatusCode.OK, (await TokenAsync($"orders-{n}-service", secrets[$"orders-{n}-service"], $"billing-{n}.read")).Status);
    }

    /// <summary>改了某客户端的授权与某 API 的所属客户端，只对齐这两项；清单外的客户端列为多出项，应用后仍在。</summary>
    [Fact]
    public async Task Only_changed_items_are_aligned_and_extra_items_are_kept()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var manifest = TwoServices(n);
        await ImportServiceAccessAsync(admin.Client, manifest);
        var extra = await CreateServiceClientAsync(admin.Client, $"extra-{n}", []);

        var changed = manifest with
        {
            ServiceApis = [.. manifest.ServiceApis.Select(api => api.Name == $"orders-{n}.read" ? api with { OwnerClientId = $"billing-{n}-service" } : api)],
            ServiceClients = [.. manifest.ServiceClients.Select(client => client.ClientId == $"orders-{n}-service"
                ? client with { Scopes = [$"billing-{n}.read", $"orders-{n}.read"] } : client)]
        };
        var preview = await PreviewAsync(admin.Client, changed);
        Assert.Empty(preview.Created);
        var api = Assert.Single(preview.Aligned, item => item.Kind == "serviceApi");
        Assert.Equal(($"orders-{n}.read", "ownerClientId", $"orders-{n}-service", $"billing-{n}-service"),
            (api.Name, Assert.Single(api.Changes).Field, api.Changes[0].Current, api.Changes[0].Desired));
        var client = Assert.Single(preview.Aligned, item => item.Kind == "serviceClient");
        Assert.Equal(($"orders-{n}-service", "scopes"), (client.Name, Assert.Single(client.Changes).Field));
        Assert.Contains(preview.Extra, item => item is { Kind: "serviceClient" } && item.Name == extra.ClientId);

        await ImportServiceAccessAsync(admin.Client, changed);
        var apis = await admin.Client.GetFromJsonAsync<ServiceApiOutputDto[]>("/api/v1/open-applications/service-apis");
        Assert.Equal($"billing-{n}-service", Assert.Single(apis!, candidate => candidate.Name == $"orders-{n}.read").OwnerClientId);
        Assert.True(await ClientExistsAsync(Factory, extra.ClientId));
    }

    /// <summary>
    /// 环境 A 导出、导入空环境 B：预览列出差异，应用后两边一致（密钥除外）。清单是声明的目标状态，
    /// 已停用、不可作交换目标的 API 也能如实授予与重建。
    /// </summary>
    [Fact]
    public async Task An_export_imported_into_another_environment_reproduces_it()
    {
        using var source = new ProjectWebApplicationFactory();
        using var target = new ProjectWebApplicationFactory();
        using var sourceAdmin = await ProjectWebApplicationFactory.LoginAsync(source, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        using var targetAdmin = await ProjectWebApplicationFactory.LoginAsync(target, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var manifest = TwoServices("rt");
        manifest = manifest with
        {
            ServiceApis =
            [
                .. manifest.ServiceApis,
                new ServiceAccessManifestApiDto
                {
                    Name = "retired-rt.read", Audience = "retired-rt-api", OwnerClientId = "orders-rt-service", Disabled = true, External = true
                }
            ],
            ServiceClients = [.. manifest.ServiceClients.Select(client => client.ClientId == "billing-rt-service"
                ? client with { Scopes = ["retired-rt.read"], TokenExchange = true, ExchangeTargets = ["retired-rt.read"] } : client)]
        };
        await ImportServiceAccessAsync(sourceAdmin.Client, manifest);
        var exported = await sourceAdmin.Client.GetFromJsonAsync<ServiceAccessManifestDto>($"{BasePath}/export");
        Assert.DoesNotContain("secret", JsonSerializer.Serialize(exported), StringComparison.OrdinalIgnoreCase);

        var preview = await PreviewAsync(targetAdmin.Client, exported!);
        Assert.Equal(5, preview.Created.Count);
        await ImportServiceAccessAsync(targetAdmin.Client, exported!);

        var reexported = await targetAdmin.Client.GetFromJsonAsync<ServiceAccessManifestDto>($"{BasePath}/export");
        Assert.Equal(JsonSerializer.Serialize(exported), JsonSerializer.Serialize(reexported));
    }

    [Theory]
    [InlineData("unknown-scope", HttpStatusCode.BadRequest, "ServiceClient:ScopeUnsupported")]
    [InlineData("secret-outside-development", HttpStatusCode.BadRequest, "ServiceAccess:SecretNotAllowed")]
    [InlineData("audience-changed", HttpStatusCode.Conflict, "ServiceAccess:AudienceImmutable")]
    [InlineData("partner-client-id", HttpStatusCode.Conflict, "ServiceClient:ClientIdTaken")]
    public async Task An_invalid_manifest_is_rejected_whole(string violation, HttpStatusCode status, string code)
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var existing = await CreateServiceClientAsync(admin.Client, $"owner-{n}", []);
        await CreateServiceApiAsync(admin.Client, $"held-{n}.read", $"held-{n}-api", existing.ClientId);
        var partner = await CreateServiceClientAsync(admin.Client, $"partner-{n}", [], kind: "partner");
        var valid = TwoServices(n);
        var manifest = violation switch
        {
            "unknown-scope" => valid with { ServiceClients = [.. valid.ServiceClients, Client($"late-{n}-service", [$"missing-{n}.read"])] },
            "secret-outside-development" => valid with { ServiceClients = [.. valid.ServiceClients, Client($"late-{n}-service", []) with { Secret = "dev-secret" }] },
            "audience-changed" => valid with
            {
                ServiceApis = [.. valid.ServiceApis, Api($"held-{n}.read", $"moved-{n}-api", existing.ClientId)]
            },
            "partner-client-id" => valid with { ServiceClients = [.. valid.ServiceClients, Client(partner.ClientId, [])] },
            _ => throw new ArgumentOutOfRangeException(nameof(violation))
        };

        foreach (var path in new[] { "preview", "import" })
        {
            using var rejected = await admin.Client.PostAsJsonAsync($"{BasePath}/{path}",
                path == "preview" ? (object)manifest : new ImportServiceAccessInputDto { Manifest = manifest });
            Assert.Equal(status, rejected.StatusCode);
            Assert.Equal(code, await CodeAsync(rejected));
        }

        // 不做部分应用：同一份清单里合规的项也没有写入
        Assert.False(await ClientExistsAsync(Factory, $"orders-{n}-service"));
        Assert.DoesNotContain(await admin.Client.GetFromJsonAsync<ServiceApiOutputDto[]>("/api/v1/open-applications/service-apis") ?? [],
            api => api.Name == $"orders-{n}.read");
    }

    /// <summary>导入是写操作：会话开久了要求确认身份，用口令重新验证后重发即可；成功留一条不含密钥的操作记录。</summary>
    [Fact]
    public async Task Importing_from_an_older_session_requires_recent_verification_and_is_recorded_without_secrets()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        using var host = Factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(clock);
        }));
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        clock.Advance(TimeSpan.FromMinutes(16));
        var manifest = TwoServices(Unique());

        using (var bare = await admin.Client.PostAsJsonAsync($"{BasePath}/import", new ImportServiceAccessInputDto { Manifest = manifest }))
            Assert.Equal("Auth:ReauthenticationRequired", await CodeAsync(bare));
        using (var verified = await admin.Client.PostAsJsonAsync(
                   "/api/v1/auth/me/reauthentication/password", new { password = ProjectWebApplicationFactory.TestAdminPassword }))
            Assert.True(verified.IsSuccessStatusCode);
        using var confirmed = await admin.Client.PostAsJsonAsync($"{BasePath}/import", new ImportServiceAccessInputDto { Manifest = manifest });
        Assert.Equal(HttpStatusCode.OK, confirmed.StatusCode);
        var secrets = (await confirmed.Content.ReadFromJsonAsync<ImportServiceAccessOutputDto>())!.Secrets;
        Assert.Equal(2, secrets.Count);

        var records = await admin.Client.GetStringAsync(
            $"/api/v1/operation-records?offset=0&limit=50&actions={OperationRecordActions.ServiceAccessImported}&outcome=succeeded");
        Assert.Contains(OperationRecordActions.ServiceAccessImported, records);
        Assert.All(secrets, secret => Assert.DoesNotContain(secret.ClientSecret, records));
    }

    /// <summary>真实 PostgreSQL：写 API 时失败，同一事务里先建的客户端记录也没有留下，响应里没有密钥。</summary>
    [Fact]
    public async Task A_failing_write_rolls_back_the_whole_manifest()
    {
        using var isolated = new ProjectWebApplicationFactory();
        using var admin = await ProjectWebApplicationFactory.LoginAsync(isolated, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        await using (var scope = isolated.Services.CreateAsyncScope())
        {
            var connection = scope.ServiceProvider.GetRequiredService<OpenIddictDbContext>().Database.GetConnectionString();
            await using var npgsql = new NpgsqlConnection(connection);
            await npgsql.OpenAsync();
            await using var command = npgsql.CreateCommand();
            // 只拦这一个名字：校验通过、客户端记录已写入之后，写 API 时数据库报错
            command.CommandText = $"""
                CREATE FUNCTION "{DatabaseSchema.Name}".reject_scope() RETURNS trigger LANGUAGE plpgsql AS
                $$ BEGIN RAISE EXCEPTION 'rejected by test'; END $$;
                CREATE TRIGGER reject_scope BEFORE INSERT ON "{DatabaseSchema.Name}"."OpenIddictScopes"
                FOR EACH ROW WHEN (NEW."Name" = 'rollback.read') EXECUTE FUNCTION "{DatabaseSchema.Name}".reject_scope();
                """;
            await command.ExecuteNonQueryAsync();
        }

        var manifest = new ServiceAccessManifestDto
        {
            ServiceApis = [Api("rollback.read", "rollback-api", "rollback-service")],
            ServiceClients = [Client("rollback-service", ["rollback.read"])]
        };
        using var failed = await admin.Client.PostAsJsonAsync($"{BasePath}/import", new ImportServiceAccessInputDto { Manifest = manifest });

        Assert.Equal(HttpStatusCode.InternalServerError, failed.StatusCode);
        Assert.False(await ClientExistsAsync(isolated, "rollback-service"));
    }

    private static ServiceAccessManifestDto TwoServices(string n) => new()
    {
        ServiceApis =
        [
            Api($"orders-{n}.read", $"https://orders-{n}.internal", $"orders-{n}-service"),
            Api($"billing-{n}.read", $"billing-{n}-api", $"billing-{n}-service")
        ],
        ServiceClients =
        [
            Client($"orders-{n}-service", [$"billing-{n}.read"], exchangeTargets: [$"billing-{n}.read"]),
            Client($"billing-{n}-service", [$"orders-{n}.read"])
        ]
    };

    private static ServiceAccessManifestApiDto Api(string name, string audience, string owner) =>
        new() { Name = name, Audience = audience, DisplayName = name, OwnerClientId = owner, ExchangeTarget = true };

    private static ServiceAccessManifestClientDto Client(string clientId, List<string> scopes, List<string>? exchangeTargets = null) =>
        new()
        {
            ClientId = clientId, DisplayName = clientId, Scopes = scopes, ClientCredentials = true,
            TokenExchange = exchangeTargets is { Count: > 0 }, ExchangeTargets = exchangeTargets ?? []
        };

    private static async Task<ServiceAccessPreviewOutputDto> PreviewAsync(HttpClient admin, ServiceAccessManifestDto manifest)
    {
        using var response = await admin.PostAsJsonAsync($"{BasePath}/preview", manifest);
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<ServiceAccessPreviewOutputDto>())!;
    }

    private async Task<(HttpStatusCode Status, string Body)> TokenAsync(string clientId, string secret, string scope)
    {
        using var client = CreateHttpsClient(Factory);
        using var response = await client.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "client_credentials", ["client_id"] = clientId, ["client_secret"] = secret, ["scope"] = scope
        }));
        return (response.StatusCode, await response.Content.ReadAsStringAsync());
    }

    private static async Task<bool> ClientExistsAsync(WebApplicationFactory<Program> host, string clientId)
    {
        await using var scope = host.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<IOpenIddictApplicationManager>().FindByClientIdAsync(clientId) is not null;
    }

    private static string Key(ServiceAccessChangeOutputDto item) => $"{item.Kind}:{item.Name}";

    private static string Unique() => Guid.NewGuid().ToString("N")[..8];

    private static async Task<string?> CodeAsync(HttpResponseMessage response)
    {
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
    }
}
