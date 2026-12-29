extern alias Migrator;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using AiRelay.Application.Auth.Options;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Infrastructure.Persistence;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using OpenIddict.Abstractions;
using MigratorDependencyInjection = Migrator::AiRelay.DbMigrator.DependencyInjection;

namespace AiRelay.IntegrationTests;

/// <summary>DbMigrator <c>--service-access</c>：真实 PostgreSQL、真实 CLI。默认只读预演，<c>--apply</c> 先迁移、对齐内置 API，再在一个事务里应用。</summary>
public sealed class ServiceAccessManifestCommandTests(ProjectWebApplicationFactory factory)
    : AuthorizationTestBase(factory), IClassFixture<ProjectWebApplicationFactory>, IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("ProjectTests-service-access-").FullName;

    /// <summary>空库（未迁移）预演只读；应用后全部建好，新客户端的密钥各打印一次，能取到对应受众的令牌。已迁移但没有内置行的库同样只读预演。</summary>
    [Fact]
    public async Task A_cold_database_is_previewed_read_only_and_then_applied()
    {
        var cold = PostgreSqlTestDatabase.CreateEmptyDatabase();
        var migrated = PostgreSqlTestDatabase.CreateDatabase();
        try
        {
            var manifest = Write(TwoServices());

            var dry = await RunAsync(cold, [manifest]);
            Assert.True(dry.Exit == 0, dry.Output);
            Assert.Contains("OIDC tables do not exist", dry.Output);
            Assert.Contains("create serviceApi orders.read", dry.Output);
            Assert.Contains("create serviceClient orders-service", dry.Output);
            Assert.False(await TableExistsAsync(cold));

            var migratedDry = await RunAsync(migrated, [manifest]);
            Assert.True(migratedDry.Exit == 0, migratedDry.Output);
            Assert.Contains("create serviceApi billing.read", migratedDry.Output);
            Assert.Contains($"create serviceApi {new OAuthResourceOptions().Resource}", migratedDry.Output);
            Assert.Equal(0, await ScopeCountAsync(migrated));

            // 只有内置行待建时也不算「无变化」：清单里的客户端引用内置 API
            var builtInOnly = await RunAsync(migrated, [Write(new ServiceAccessManifestDto())]);
            Assert.True(builtInOnly.Exit == 0, builtInOnly.Output);
            Assert.Contains($"create serviceApi {new OAuthResourceOptions().Resource}", builtInOnly.Output);
            Assert.DoesNotContain("No change: the environment already matches", builtInOnly.Output);
            Assert.Equal(0, await ScopeCountAsync(migrated));

            var applied = await RunAsync(cold, [manifest, "--apply"]);
            Assert.True(applied.Exit == 0, applied.Output);
            var secrets = Secrets(applied.Output);
            Assert.Equal(["billing-service", "orders-service"], secrets.Keys.Order(StringComparer.Ordinal));

            var again = await RunAsync(cold, [manifest, "--apply"]);
            Assert.True(again.Exit == 0, again.Output);
            Assert.Contains("No change", again.Output);
            Assert.Empty(Secrets(again.Output));

            using var api = Factory.WithWebHostBuilder(builder => builder.UseSetting("ConnectionStrings:Default", cold));
            using var client = CreateHttpsClient(api);
            using var token = await client.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "client_credentials", ["client_id"] = "orders-service",
                ["client_secret"] = secrets["orders-service"], ["scope"] = "billing.read"
            }));
            Assert.True(token.IsSuccessStatusCode, await token.Content.ReadAsStringAsync());
        }
        finally
        {
            PostgreSqlTestDatabase.DropDatabase(cold);
            PostgreSqlTestDatabase.DropDatabase(migrated);
        }
    }

    /// <summary>
    /// 旧部署显式配置过所属客户端：新版 API 启动前用 CLI 接管旧镜像行（预演显示为对齐、应用时补齐属性并写入清单的值），
    /// 之后原客户端的交换照旧成功。
    /// </summary>
    [Fact]
    public async Task The_command_takes_over_a_legacy_row_with_an_explicit_owner_before_the_new_api_starts()
    {
        var n = Guid.NewGuid().ToString("N")[..8];
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var targetOwner = await CreateServiceClientAsync(admin.Client, $"target-owner-{n}", []);
        var target = await CreateServiceApiAsync(admin.Client, $"target-{n}.read", $"target-{n}-api", targetOwner.ClientId);
        var owner = $"legacy-owner-{n}";
        const string ownerSecret = "legacy-secret";
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var descriptor = new OpenIddictScopeDescriptor { Name = $"legacy-{n}.read", DisplayName = $"legacy-{n}.read" };
            descriptor.Resources.Add($"legacy-{n}-api");
            await scope.ServiceProvider.GetRequiredService<IOpenIddictScopeManager>().CreateAsync(descriptor);
            await scope.ServiceProvider.GetRequiredService<IOpenIddictApplicationManager>().CreateAsync(new OpenIddictApplicationDescriptor
            {
                ClientId = owner, ClientSecret = ownerSecret, ApplicationType = "service", ClientType = "confidential",
                Permissions = { "ept:token", "gt:urn:ietf:params:oauth:grant-type:token-exchange", $"scp:{target.Name}", $"aud:{target.Audience}" }
            });
        }

        var manifest = Write(new ServiceAccessManifestDto
        {
            ServiceApis =
            [
                new ServiceAccessManifestApiDto
                {
                    Name = $"legacy-{n}.read", Audience = $"legacy-{n}-api", DisplayName = $"legacy-{n}.read", OwnerClientId = owner, ExchangeTarget = true
                }
            ]
        });
        var dry = await RunAsync(Connection, [manifest]);
        Assert.True(dry.Exit == 0, dry.Output);
        Assert.Contains($"align  serviceApi legacy-{n}.read", dry.Output);
        Assert.Contains($"ownerClientId: legacy-{n}-api -> {owner}", dry.Output);
        Assert.DoesNotContain($"create serviceApi legacy-{n}.read", dry.Output);
        var applied = await RunAsync(Connection, [manifest, "--apply"]);
        Assert.True(applied.Exit == 0, applied.Output);

        using var restarted = Factory.WithWebHostBuilder(_ => { });
        using var restartedAdmin = await ProjectWebApplicationFactory.LoginAsync(restarted, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var api = Assert.Single(await restartedAdmin.Client.GetFromJsonAsync<ServiceApiOutputDto[]>("/api/v1/open-applications/service-apis") ?? [],
            candidate => candidate.Name == $"legacy-{n}.read");
        Assert.Equal(owner, api.OwnerClientId);
        var presenter = await CreateClientAsync(restartedAdmin.Client, api.Name);
        var subject = (await AuthorizeAndExchangeAsync(restarted, restartedAdmin, presenter.ClientId, presenter.ClientSecret, api.Name)).AccessToken;
        using var client = CreateHttpsClient(restarted);
        using var exchanged = await client.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "urn:ietf:params:oauth:grant-type:token-exchange",
            ["client_id"] = owner, ["client_secret"] = ownerSecret,
            ["subject_token"] = subject, ["subject_token_type"] = "urn:ietf:params:oauth:token-type:access_token",
            ["requested_token_type"] = "urn:ietf:params:oauth:token-type:access_token",
            ["audience"] = target.Audience, ["scope"] = target.Name
        }));
        Assert.True(exchanged.IsSuccessStatusCode, await exchanged.Content.ReadAsStringAsync());
    }

    /// <summary>清单被拒绝时什么都不写：清单提到的与没提到的旧镜像行都保持原样（不在事务外先补齐目录属性）。</summary>
    [Fact]
    public async Task A_rejected_manifest_leaves_legacy_rows_unchanged()
    {
        var n = Guid.NewGuid().ToString("N")[..8];
        string[] names = [$"legacy-a-{n}.read", $"legacy-b-{n}.read"];
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var manager = scope.ServiceProvider.GetRequiredService<IOpenIddictScopeManager>();
            foreach (var name in names)
            {
                var descriptor = new OpenIddictScopeDescriptor { Name = name, DisplayName = name };
                descriptor.Resources.Add(name.Replace(".read", "-api"));
                await manager.CreateAsync(descriptor);
            }
        }

        var manifest = Write(new ServiceAccessManifestDto
        {
            ServiceApis =
            [
                new ServiceAccessManifestApiDto
                {
                    Name = names[0], Audience = names[0].Replace(".read", "-api"), DisplayName = names[0], OwnerClientId = $"legacy-owner-{n}"
                }
            ],
            ServiceClients =
            [
                new ServiceAccessManifestClientDto { ClientId = $"legacy-owner-{n}", Scopes = [names[0], $"missing-{n}.read"], ClientCredentials = true }
            ]
        });
        var rejected = await RunAsync(Connection, [manifest, "--apply"]);
        Assert.Equal(1, rejected.Exit);
        Assert.Contains("ServiceClient:ScopeUnsupported", rejected.Output);

        await using var check = Factory.Services.CreateAsyncScope();
        var scopes = check.ServiceProvider.GetRequiredService<IOpenIddictScopeManager>();
        foreach (var name in names)
        {
            var descriptor = new OpenIddictScopeDescriptor();
            await scopes.PopulateAsync(descriptor, (await scopes.FindByNameAsync(name))!);
            Assert.Empty(descriptor.Properties);
        }

        Assert.Null(await check.ServiceProvider.GetRequiredService<IOpenIddictApplicationManager>().FindByClientIdAsync($"legacy-owner-{n}"));
    }

    /// <summary>开发环境的 Migrator 接受新客户端的 <c>secret</c>，重跑时密钥不变；其他环境整份拒绝。</summary>
    [Fact]
    public async Task A_development_secret_is_accepted_only_by_a_development_migrator()
    {
        var n = Guid.NewGuid().ToString("N")[..8];
        var secret = $"dev-secret-{n}";
        var manifest = Write(new ServiceAccessManifestDto
        {
            ServiceApis = [new ServiceAccessManifestApiDto { Name = $"dev-{n}.read", Audience = $"dev-{n}-api", OwnerClientId = $"dev-{n}-service" }],
            ServiceClients =
            [
                new ServiceAccessManifestClientDto { ClientId = $"dev-{n}-service", Scopes = [$"dev-{n}.read"], ClientCredentials = true, Secret = secret }
            ]
        });

        var rejected = await RunAsync(Connection, [manifest, "--apply"]);
        Assert.Equal(1, rejected.Exit);
        Assert.Contains("ServiceAccess:SecretNotAllowed", rejected.Output);

        var applied = await RunAsync(Connection, [manifest, "--apply"], environment: "Development");
        Assert.True(applied.Exit == 0, applied.Output);
        Assert.Equal(secret, Secrets(applied.Output)[$"dev-{n}-service"]);
        var again = await RunAsync(Connection, [manifest, "--apply"], environment: "Development");
        Assert.True(again.Exit == 0, again.Output);
        Assert.Empty(Secrets(again.Output));

        using var client = CreateHttpsClient(Factory);
        using var token = await client.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "client_credentials", ["client_id"] = $"dev-{n}-service", ["client_secret"] = secret, ["scope"] = $"dev-{n}.read"
        }));
        Assert.Equal(HttpStatusCode.OK, token.StatusCode);
    }

    public void Dispose() => Directory.Delete(directory, recursive: true);

    private string Connection => Factory.Services.GetRequiredService<IConfiguration>().GetConnectionString("Default")!;

    private static ServiceAccessManifestDto TwoServices() => new()
    {
        ServiceApis =
        [
            new ServiceAccessManifestApiDto { Name = "orders.read", Audience = "https://orders.internal", OwnerClientId = "orders-service", ExchangeTarget = true },
            new ServiceAccessManifestApiDto { Name = "billing.read", Audience = "billing-api", OwnerClientId = "billing-service", ExchangeTarget = true }
        ],
        ServiceClients =
        [
            new ServiceAccessManifestClientDto
            {
                ClientId = "orders-service", Scopes = ["billing.read"], ClientCredentials = true, TokenExchange = true, ExchangeTargets = ["billing.read"]
            },
            new ServiceAccessManifestClientDto { ClientId = "billing-service", Scopes = ["orders.read"], ClientCredentials = true }
        ]
    };

    private string Write(ServiceAccessManifestDto manifest)
    {
        var path = Path.Combine(directory, $"{Guid.NewGuid():N}.json");
        File.WriteAllText(path, JsonSerializer.Serialize(manifest, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        return path;
    }

    private static Dictionary<string, string> Secrets(string output) =>
        Regex.Matches(output, @"^\s*secret for (\S+): (\S+)$", RegexOptions.Multiline)
            .ToDictionary(match => match.Groups[1].Value, match => match.Groups[2].Value, StringComparer.Ordinal);

    private static async Task<bool> TableExistsAsync(string connection)
    {
        await using var npgsql = new NpgsqlConnection(connection);
        await npgsql.OpenAsync();
        await using var command = npgsql.CreateCommand();
        command.CommandText = $"SELECT to_regclass('\"{DatabaseSchema.Name}\".\"OpenIddictScopes\"') IS NOT NULL";
        return (bool)(await command.ExecuteScalarAsync())!;
    }

    private static async Task<long> ScopeCountAsync(string connection)
    {
        await using var npgsql = new NpgsqlConnection(connection);
        await npgsql.OpenAsync();
        await using var command = npgsql.CreateCommand();
        command.CommandText = $"SELECT count(*) FROM \"{DatabaseSchema.Name}\".\"OpenIddictScopes\"";
        return (long)(await command.ExecuteScalarAsync())!;
    }

    private static async Task<(int Exit, string Output)> RunAsync(string connection, string[] arguments, string environment = "Testing")
    {
        var start = new ProcessStartInfo("dotnet") { RedirectStandardOutput = true, RedirectStandardError = true };
        start.ArgumentList.Add("exec");
        start.ArgumentList.Add("--runtimeconfig");
        start.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "AiRelay.IntegrationTests.runtimeconfig.json"));
        start.ArgumentList.Add("--depsfile");
        start.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "AiRelay.IntegrationTests.deps.json"));
        start.ArgumentList.Add(typeof(MigratorDependencyInjection).Assembly.Location);
        start.ArgumentList.Add("--service-access");
        foreach (var argument in arguments) start.ArgumentList.Add(argument);
        start.Environment["DOTNET_ENVIRONMENT"] = environment;
        start.Environment["Encryption__Key"] = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
        start.Environment["ConnectionStrings__Default"] = connection;
        start.Environment["ConnectionStrings__Redis"] = "";
        start.Environment["DataProtection__KeysPath"] = Path.Combine(Path.GetTempPath(), $"ProjectTests-service-access-keys-{Guid.NewGuid():N}");
        using var process = Process.Start(start)!;
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(120));
        try { await process.WaitForExitAsync(timeout.Token); }
        catch { process.Kill(entireProcessTree: true); throw; }
        return (process.ExitCode, await output + await error);
    }
}
