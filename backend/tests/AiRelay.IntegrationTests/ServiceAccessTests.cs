using System.Buffers.Text;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.Auth.Options;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Settings.Provider;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;
using OpenIddict.Abstractions;

namespace AiRelay.IntegrationTests;

/// <summary>开放应用的机器客户端与服务 API：接口隔离、授予规则、动态登记、交换归属、停用、确认身份与旧数据升级。</summary>
/// <remarks>整个类共用一个库，服务 API 与客户端名都带随机后缀，互不影响。</remarks>
public sealed class ServiceAccessTests(ProjectWebApplicationFactory factory)
    : AuthorizationTestBase(factory), IClassFixture<ProjectWebApplicationFactory>
{
    private const string ClientsPath = "/api/v1/open-applications/service-clients";
    private const string ApisPath = "/api/v1/open-applications/service-apis";
    private const string AccessTokenType = "urn:ietf:params:oauth:token-type:access_token";
    private static readonly TimeSpan StaleSessionAge = TimeSpan.FromMinutes(6);
    private const string PasswordReverifyPath = "/api/v1/auth/me/reauthentication/password";

    [Fact]
    public async Task The_application_endpoints_neither_list_nor_manage_machine_clients()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var machine = await CreateServiceClientAsync(admin.Client, $"hidden-{Unique()}", []);

        var page = await admin.Client.GetFromJsonAsync<JsonElement>($"/api/v1/open-applications?offset=0&limit=10&keyword={machine.ClientId}");
        Assert.Equal(0, page.GetProperty("totalCount").GetInt32());
        foreach (var response in new[]
                 {
                     await admin.Client.GetAsync($"/api/v1/open-applications/{machine.Id}"),
                     await admin.Client.PutAsJsonAsync($"/api/v1/open-applications/{machine.Id}", WebApplication(machine.ClientId)),
                     await admin.Client.DeleteAsync($"/api/v1/open-applications/{machine.Id}"),
                     await admin.Client.PostAsync($"/api/v1/open-applications/{machine.Id}/reset-secret", null)
                 })
        {
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            Assert.Equal("OpenApp:ServiceClientManagedSeparately", await CodeAsync(response));
        }

        var web = $"web-{Unique()}";
        foreach (var (body, code) in new (object Body, string Code)[]
                 {
                     (WebApplication(web, applicationType: "service"), "OpenApp:ApplicationTypeUnsupported"),
                     (WebApplication(web, "gt:client_credentials"), "OpenApp:MachinePermissionRejected"),
                     (WebApplication(web, "gt:urn:ietf:params:oauth:grant-type:token-exchange"), "OpenApp:MachinePermissionRejected"),
                     (WebApplication(web, "aud:billing-api"), "OpenApp:MachinePermissionRejected"),
                     (WebApplication($"{web}-service"), "OpenApp:ClientIdReserved")
                 })
        {
            using var rejected = await admin.Client.PostAsJsonAsync("/api/v1/open-applications", body);
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            Assert.Equal(code, await CodeAsync(rejected));
        }

        using var created = await admin.Client.PostAsJsonAsync("/api/v1/open-applications", WebApplication(web));
        Assert.Equal(HttpStatusCode.OK, created.StatusCode);
        var id = (await created.Content.ReadFromJsonAsync<OpenApplicationOutputDto>())!.Id;
        using var retyped = await admin.Client.PutAsJsonAsync($"/api/v1/open-applications/{id}", WebApplication(web, applicationType: "service"));
        Assert.Equal("OpenApp:ApplicationTypeUnsupported", await CodeAsync(retyped));
    }

    [Fact]
    public async Task An_internal_client_gets_tokens_for_two_new_apis_and_the_writes_are_recorded()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var owner = await CreateServiceClientAsync(admin.Client, $"owner-{n}", []);
        var orders = await CreateServiceApiAsync(admin.Client, $"orders-{n}.read", $"https://orders-{n}.internal", owner.ClientId);
        var billing = await CreateServiceApiAsync(admin.Client, $"billing-{n}.read", $"billing-{n}-api", owner.ClientId);
        var client = await CreateServiceClientAsync(admin.Client, $"worker-{n}", [orders.Name, billing.Name]);

        foreach (var api in new[] { orders, billing })
        {
            var (status, body) = await TokenAsync(Factory, client, api.Name);
            Assert.True(status == HttpStatusCode.OK, body);
            Assert.Equal([api.Audience], Audiences(body));
        }

        var listed = await admin.Client.GetFromJsonAsync<ServiceClientOutputDto[]>(ClientsPath);
        var item = Assert.Single(listed!, candidate => candidate.ClientId == client.ClientId);
        Assert.Null(item.ClientSecret);
        Assert.Equal("internal", item.Kind);
        Assert.Equal([billing.Name, orders.Name], item.Scopes.Order(StringComparer.Ordinal));
        Assert.Equal([billing.Name, orders.Name], Assert.Single(listed!, candidate => candidate.ClientId == owner.ClientId).OwnedApis.Order(StringComparer.Ordinal));
        Assert.Equal(1, await OperationRecordQueries.CountSucceededAsync(
            Factory, admin.Client, OperationRecordActions.ServiceClientCreated, client.Id, targetName: client.ClientId));
        Assert.Equal(1, await OperationRecordQueries.CountSucceededAsync(
            Factory, admin.Client, OperationRecordActions.ServiceApiCreated, orders.Name));

        using (var reset = await admin.Client.PostAsJsonAsync($"{ClientsPath}/{client.Id}/reset-secret", new { }))
        {
            Assert.Equal(HttpStatusCode.OK, reset.StatusCode);
            var secret = (await reset.Content.ReadFromJsonAsync<ResetOpenApplicationSecretOutputDto>())!.ClientSecret;
            Assert.Equal(HttpStatusCode.OK, (await TokenAsync(Factory, client with { ClientSecret = secret }, orders.Name)).Status);
        }

        Assert.Equal(1, await OperationRecordQueries.CountSucceededAsync(
            Factory, admin.Client, OperationRecordActions.ServiceClientSecretReset, client.Id));
        using (var deleted = await admin.Client.SendAsync(new HttpRequestMessage(HttpMethod.Delete, $"{ClientsPath}/{client.Id}")
               { Content = JsonContent.Create(new { }) }))
            Assert.True(deleted.IsSuccessStatusCode, await deleted.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.NotFound, (await admin.Client.GetAsync($"{ClientsPath}/{client.Id}")).StatusCode);
        Assert.Equal(1, await OperationRecordQueries.CountSucceededAsync(
            Factory, admin.Client, OperationRecordActions.ServiceClientDeleted, client.Id));
    }

    [Fact]
    public async Task Partners_only_get_external_apis_without_exchange_or_ownership()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var owner = await CreateServiceClientAsync(admin.Client, $"owner-{n}", []);
        var open = await CreateServiceApiAsync(admin.Client, $"open-{n}.read", $"open-{n}-api", owner.ClientId, external: true);
        var internalApi = await CreateServiceApiAsync(admin.Client, $"inside-{n}.read", $"inside-{n}-api", owner.ClientId);

        foreach (var (clientId, scopes, exchange, code) in new (string, string[], bool, string)[]
                 {
                     ($"partner-{n}", [internalApi.Name], false, "ServiceClient:PartnerScopeNotExternal"),
                     ($"partner-{n}", [open.Name], true, "ServiceClient:PartnerExchangeNotAllowed"),
                     ($"partner-{n}-service", [open.Name], false, "ServiceClient:ClientIdReserved"),
                     // 归属按 ID 记录：内置 API 的所属客户端 ID（客户端尚未创建）不能给合作方
                     (new OAuthResourceOptions().Resource, [open.Name], false, "ServiceApi:OwnerIsPartner")
                 })
        {
            using var rejected = await admin.Client.PostAsJsonAsync(ClientsPath, new
            {
                clientId, kind = "partner", scopes, clientCredentials = true, tokenExchange = exchange,
                exchangeTargets = exchange ? scopes : []
            });
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            Assert.Equal(code, await CodeAsync(rejected));
        }

        var partner = await CreateServiceClientAsync(admin.Client, $"partner-{n}", [open.Name], kind: "partner");
        Assert.Equal(HttpStatusCode.OK, (await TokenAsync(Factory, partner, open.Name)).Status);
        using (var ownedByPartner = await admin.Client.PutAsJsonAsync($"{ApisPath}/{open.Name}", Settings(open) with { OwnerClientId = partner.ClientId }))
            Assert.Equal("ServiceApi:OwnerIsPartner", await CodeAsync(ownedByPartner));

        // 仍有合作方持有时不能收回对外开放；先撤销合作方的授权
        using (var closed = await admin.Client.PutAsJsonAsync($"{ApisPath}/{open.Name}", Settings(open) with { External = false }))
            Assert.Equal("ServiceApi:GrantedToPartner", await CodeAsync(closed));
        using (var revoked = await admin.Client.PutAsJsonAsync($"{ClientsPath}/{partner.Id}", new { displayName = "Partner", scopes = Array.Empty<string>() }))
            Assert.Equal(HttpStatusCode.OK, revoked.StatusCode);
        using (var closed = await admin.Client.PutAsJsonAsync($"{ApisPath}/{open.Name}", Settings(open) with { External = false }))
            Assert.Equal(HttpStatusCode.OK, closed.StatusCode);
    }

    /// <summary>界面新建的服务 API 立即可用：受众与 scope 名不同，client_credentials 与令牌交换都签发它的受众。</summary>
    [Fact]
    public async Task A_new_api_is_issued_and_exchanged_to_without_restart()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var caller = await CreateServiceClientAsync(admin.Client, $"caller-{n}", []);
        var source = await CreateServiceApiAsync(admin.Client, $"source-{n}.read", $"https://source-{n}.internal", caller.ClientId);
        var target = await CreateServiceApiAsync(admin.Client, $"orders-{n}.read", $"https://orders-{n}.internal", caller.ClientId);
        var exchanger = await UpdateGrantsAsync(admin.Client, caller, [target.Name], clientCredentials: true, exchangeTargets: [target.Name]);
        var presenter = await CreateClientAsync(admin.Client, source.Name);
        var subject = (await AuthorizeAndExchangeAsync(Factory, admin, presenter.ClientId, presenter.ClientSecret, source.Name)).AccessToken;

        var (direct, directBody) = await TokenAsync(Factory, exchanger, target.Name);
        Assert.True(direct == HttpStatusCode.OK, directBody);
        Assert.Equal([target.Audience], Audiences(directBody));
        var (exchanged, exchangedBody) = await ExchangeAsync(Factory, exchanger, subject, target);
        Assert.True(exchanged == HttpStatusCode.OK, exchangedBody);
        Assert.Equal([target.Audience], Audiences(exchangedBody));
    }

    /// <summary>交换归属读所属客户端：两个客户端持有相同的目标授权，只有源 API 的所属客户端能换；改了所属客户端结果对调。</summary>
    [Fact]
    public async Task Exchange_ownership_follows_the_owner_client_without_restart()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var x = await CreateServiceClientAsync(admin.Client, $"x-{n}", []);
        var source = await CreateServiceApiAsync(admin.Client, $"owned-{n}.read", $"owned-{n}-api", x.ClientId);
        var target = await CreateServiceApiAsync(admin.Client, $"target-{n}.read", $"target-{n}-api", x.ClientId);
        x = await UpdateGrantsAsync(admin.Client, x, [target.Name], clientCredentials: false, exchangeTargets: [target.Name]);
        var y = await CreateServiceClientAsync(admin.Client, $"y-{n}", [target.Name], clientCredentials: false, exchangeTargets: [target.Name]);
        var presenter = await CreateClientAsync(admin.Client, source.Name);
        var subject = (await AuthorizeAndExchangeAsync(Factory, admin, presenter.ClientId, presenter.ClientSecret, source.Name)).AccessToken;

        Assert.Equal(HttpStatusCode.OK, (await ExchangeAsync(Factory, x, subject, target)).Status);
        Assert.Equal("unauthorized_client", ErrorOf((await ExchangeAsync(Factory, y, subject, target)).Body));

        using (var moved = await admin.Client.PutAsJsonAsync($"{ApisPath}/{source.Name}", Settings(source) with { OwnerClientId = y.ClientId }))
            Assert.Equal(HttpStatusCode.OK, moved.StatusCode);

        Assert.Equal("unauthorized_client", ErrorOf((await ExchangeAsync(Factory, x, subject, target)).Body));
        Assert.Equal(HttpStatusCode.OK, (await ExchangeAsync(Factory, y, subject, target)).Status);
    }

    /// <summary>停用后不再签发以它为受众的新令牌，已有授权保留但不能新授；刷新时缩减到仍启用的 API 可以继续。</summary>
    [Fact]
    public async Task A_disabled_api_keeps_existing_grants_but_issues_no_new_tokens()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var holder = await CreateServiceClientAsync(admin.Client, $"holder-{n}", []);
        var source = await CreateServiceApiAsync(admin.Client, $"src-{n}.read", $"src-{n}-api", holder.ClientId);
        var disabled = await CreateServiceApiAsync(admin.Client, $"retiring-{n}.read", $"retiring-{n}-api", holder.ClientId);
        var kept = await CreateServiceApiAsync(admin.Client, $"kept-{n}.read", $"kept-{n}-api", holder.ClientId);
        holder = await UpdateGrantsAsync(admin.Client, holder, [disabled.Name], clientCredentials: true, exchangeTargets: [disabled.Name]);
        var presenter = await CreateClientAsync(admin.Client, source.Name, disabled.Name, kept.Name);
        var subject = (await AuthorizeAndExchangeAsync(Factory, admin, presenter.ClientId, presenter.ClientSecret, source.Name)).AccessToken;
        var refresh = (await AuthorizeAndExchangeAsync(Factory, admin, presenter.ClientId, presenter.ClientSecret, $"{disabled.Name} {kept.Name}")).RefreshToken!;
        var (code, verifier) = await AuthorizeAsync(Factory, admin, presenter.ClientId, disabled.Name);

        using (var off = await admin.Client.PutAsJsonAsync($"{ApisPath}/{disabled.Name}", Settings(disabled) with { Disabled = true }))
            Assert.Equal(HttpStatusCode.OK, off.StatusCode);

        // 原有授权在保存其他字段时原样保留，另一个客户端不能新勾
        holder = await UpdateGrantsAsync(admin.Client, holder, [disabled.Name], clientCredentials: true, exchangeTargets: [disabled.Name]);
        Assert.Equal([disabled.Name], holder.Scopes);
        Assert.Equal([disabled.Name], holder.ExchangeTargets);
        using (var granted = await admin.Client.PostAsJsonAsync(ClientsPath, new { clientId = $"late-{n}", kind = "internal", scopes = new[] { disabled.Name } }))
            Assert.Equal("ServiceApi:Disabled", await CodeAsync(granted));
        var scopes = await admin.Client.GetFromJsonAsync<OpenApplicationScopeOutputDto[]>("/api/v1/open-applications/scopes");
        Assert.DoesNotContain(scopes!, scope => scope.Name == disabled.Name);

        Assert.Equal("invalid_scope", ErrorOf((await TokenAsync(Factory, holder, disabled.Name)).Body));
        Assert.Equal("invalid_target", ErrorOf((await ExchangeAsync(Factory, holder, subject, disabled)).Body));
        Assert.Equal("invalid_grant", ErrorOf((await RedeemAsync(Factory, presenter, code, verifier)).Body));
        Assert.Equal("invalid_grant", ErrorOf((await RefreshAsync(Factory, presenter, refresh, scope: null)).Body));
        var (narrowed, narrowedBody) = await RefreshAsync(Factory, presenter, refresh, $"openid offline_access {kept.Name}");
        Assert.True(narrowed == HttpStatusCode.OK, narrowedBody);
        Assert.Equal([kept.Audience], Audiences(narrowedBody));

        using var browser = CreateHttpsClient(Factory);
        browser.DefaultRequestHeaders.Add("Cookie", admin.Cookie);
        using var authorize = await browser.GetCachedAsync(AuthorizeUrl(presenter.ClientId, disabled.Name, Challenge(Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N"))));
        Assert.Contains("error=invalid_scope", authorize.Headers.Location!.Query);
    }

    [Fact]
    public async Task Owners_cannot_be_deleted_and_the_built_in_api_is_read_only()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var owner = await CreateServiceClientAsync(admin.Client, $"owner-{n}", []);
        var api = await CreateServiceApiAsync(admin.Client, $"held-{n}.read", $"held-{n}-api", owner.ClientId);

        using (var deleted = await admin.Client.SendAsync(new HttpRequestMessage(HttpMethod.Delete, $"{ClientsPath}/{owner.Id}")
               { Content = JsonContent.Create(new { }) }))
        {
            Assert.Equal(HttpStatusCode.Conflict, deleted.StatusCode);
            Assert.Equal("ServiceClient:OwnsServiceApi", await CodeAsync(deleted));
            Assert.Contains(api.Name, await deleted.Content.ReadAsStringAsync());
        }

        var apis = await admin.Client.GetFromJsonAsync<ServiceApiOutputDto[]>(ApisPath) ?? [];
        var builtIns = apis.Where(candidate => candidate.BuiltIn).ToArray();
        Assert.Equal(2, builtIns.Length);
        foreach (var name in new[] { new OAuthResourceOptions().Resource, "s2s" })
        {
            var builtIn = Assert.Single(builtIns, candidate => candidate.Name == name);
            using var edited = await admin.Client.PutAsJsonAsync($"{ApisPath}/{builtIn.Name}", Settings(builtIn) with { DisplayName = "Renamed" });
            Assert.Equal(HttpStatusCode.BadRequest, edited.StatusCode);
            Assert.Equal("ServiceApi:BuiltInReadOnly", await CodeAsync(edited));
        }
    }

    /// <summary>写操作始终要求近期验证（不受开关影响）：会话刚认证过直接成功；开久了要求确认身份，用口令重新验证后重发即可。</summary>
    [Fact]
    public async Task Writes_from_an_older_session_require_recent_verification_even_with_the_switch_off()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        using var host = Factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(clock);
        }));
        using var admin = await ProjectWebApplicationFactory.LoginAsync(host, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var n = Unique();
        var owner = await CreateServiceClientAsync(admin.Client, $"owner-{n}", []);
        await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationEnabled, "false");
        clock.Advance(StaleSessionAge);

        var body = new { name = $"late-{n}.read", audience = $"late-{n}-api", ownerClientId = owner.ClientId };
        using (var bare = await admin.Client.PostAsJsonAsync(ApisPath, body))
            Assert.Equal("Auth:ReauthenticationRequired", await CodeAsync(bare));
        using (var verified = await admin.Client.PostAsJsonAsync(PasswordReverifyPath, new { password = ProjectWebApplicationFactory.TestAdminPassword }))
            Assert.True(verified.IsSuccessStatusCode);
        using (var confirmed = await admin.Client.PostAsJsonAsync(ApisPath, body))
            Assert.Equal(HttpStatusCode.OK, confirmed.StatusCode);
        clock.Advance(StaleSessionAge);

        var client = await admin.Client.GetFromJsonAsync<ServiceClientOutputDto>($"{ClientsPath}/{owner.Id}");
        Assert.NotNull(client);
        using (var bareDelete = await admin.Client.SendAsync(new HttpRequestMessage(HttpMethod.Delete, $"{ClientsPath}/{client.Id}")
               { Content = JsonContent.Create(new { }) }))
            Assert.Equal("ServiceClient:OwnsServiceApi", await CodeAsync(bareDelete));
        using (var bareReset = await admin.Client.PostAsJsonAsync($"{ClientsPath}/{client.Id}/reset-secret", new { }))
            Assert.Equal("Auth:ReauthenticationRequired", await CodeAsync(bareReset));
        using (await admin.Client.PostAsJsonAsync(PasswordReverifyPath, new { password = ProjectWebApplicationFactory.TestAdminPassword }))
        using (var reset = await admin.Client.PostAsJsonAsync($"{ClientsPath}/{client.Id}/reset-secret", new { }))
            Assert.Equal(HttpStatusCode.OK, reset.StatusCode);
        await ProjectWebApplicationFactory.SetTenantSettingAsync(host, SettingConstant.Security.RecentVerificationEnabled, null);
    }

    /// <summary>
    /// 升级：旧版本按配置镜像出的 scope 行（没有目录属性，行名与受众不同、没有显式所属客户端）重启时补齐，所属客户端取这一行保存的受众，
    /// 原来与受众同名的客户端照旧能交换；之后界面上的修改以库为准，再次重启不改回。旧的只开交换的客户端出现在机器客户端里，
    /// 保存显示名不会多出 client_credentials。
    /// </summary>
    [Fact]
    public async Task Legacy_mirrored_scopes_are_upgraded_with_the_stored_resource_as_owner()
    {
        var n = Unique();
        var name = $"legacy-{n}.read";
        var audience = $"legacy-{n}-api";
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var targetOwner = await CreateServiceClientAsync(admin.Client, $"target-owner-{n}", []);
        var target = await CreateServiceApiAsync(admin.Client, $"target-{n}.read", $"target-{n}-api", targetOwner.ClientId);
        const string legacySecret = "legacy-secret";
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var scopes = scope.ServiceProvider.GetRequiredService<IOpenIddictScopeManager>();
            var descriptor = new OpenIddictScopeDescriptor { Name = name, DisplayName = name };
            descriptor.Resources.Add(audience);
            await scopes.CreateAsync(descriptor);
            var applications = scope.ServiceProvider.GetRequiredService<IOpenIddictApplicationManager>();
            await applications.CreateAsync(new OpenIddictApplicationDescriptor
            {
                ClientId = audience, ClientSecret = legacySecret, ApplicationType = "service", ClientType = "confidential",
                Permissions = { "ept:token", "gt:urn:ietf:params:oauth:grant-type:token-exchange", $"scp:{target.Name}", $"aud:{target.Audience}" }
            });
        }

        string newOwner;
        using (var upgraded = Factory.WithWebHostBuilder(_ => { }))
        {
            using var upgradedAdmin = await ProjectWebApplicationFactory.LoginAsync(upgraded, "admin", ProjectWebApplicationFactory.TestAdminPassword);
            var api = Assert.Single(await upgradedAdmin.Client.GetFromJsonAsync<ServiceApiOutputDto[]>(ApisPath) ?? [], candidate => candidate.Name == name);
            Assert.Equal((audience, audience, true, false, false), (api.Audience, api.OwnerClientId, api.ExchangeTarget, api.External, api.Disabled));

            var presenter = await CreateClientAsync(upgradedAdmin.Client, name);
            var subject = (await AuthorizeAndExchangeAsync(upgraded, upgradedAdmin, presenter.ClientId, presenter.ClientSecret, name)).AccessToken;
            var legacyCaller = new ServiceClientOutputDto { Id = string.Empty, ClientId = audience, ClientSecret = legacySecret, Kind = "internal" };
            var (exchanged, exchangedBody) = await ExchangeAsync(upgraded, legacyCaller, subject, target);
            Assert.True(exchanged == HttpStatusCode.OK, exchangedBody);

            var legacy = Assert.Single(await upgradedAdmin.Client.GetFromJsonAsync<ServiceClientOutputDto[]>(ClientsPath) ?? [],
                candidate => candidate.ClientId == audience);
            Assert.Equal(("internal", false, true), (legacy.Kind, legacy.ClientCredentials, legacy.TokenExchange));
            Assert.Equal([target.Name], legacy.ExchangeTargets);
            Assert.Equal([name], legacy.OwnedApis);
            using (var saved = await upgradedAdmin.Client.PutAsJsonAsync($"{ClientsPath}/{legacy.Id}", new
                   {
                       displayName = "Renamed", legacy.Scopes, legacy.ClientCredentials, legacy.TokenExchange, legacy.ExchangeTargets
                   }))
                Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
            var reread = await upgradedAdmin.Client.GetFromJsonAsync<ServiceClientOutputDto>($"{ClientsPath}/{legacy.Id}");
            Assert.False(reread!.ClientCredentials);
            Assert.Equal([target.Name], reread.ExchangeTargets);

            newOwner = (await CreateServiceClientAsync(upgradedAdmin.Client, $"new-owner-{n}", [])).ClientId;
            using var moved = await upgradedAdmin.Client.PutAsJsonAsync($"{ApisPath}/{name}", Settings(api) with { OwnerClientId = newOwner });
            Assert.Equal(HttpStatusCode.OK, moved.StatusCode);
        }

        using var restarted = Factory.WithWebHostBuilder(_ => { });
        using var restartedAdmin = await ProjectWebApplicationFactory.LoginAsync(restarted, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        Assert.Equal(newOwner, Assert.Single(await restartedAdmin.Client.GetFromJsonAsync<ServiceApiOutputDto[]>(ApisPath) ?? [],
            candidate => candidate.Name == name).OwnerClientId);
    }

    /// <summary>冷启动：空库启动后内置 API 已登记且只读属性齐全，标准 scope 不算服务 API。</summary>
    [Fact]
    public async Task A_cold_start_registers_the_built_in_api()
    {
        using var isolated = new ProjectWebApplicationFactory();
        using var admin = await ProjectWebApplicationFactory.LoginAsync(isolated, "admin", ProjectWebApplicationFactory.TestAdminPassword);
        var apis = await admin.Client.GetFromJsonAsync<ServiceApiOutputDto[]>(ApisPath) ?? [];
        var resource = new OAuthResourceOptions().Resource;
        Assert.Equal(2, apis.Length);
        var compatibility = Assert.Single(apis, api => api.Name == "s2s");
        Assert.True(compatibility is { BuiltIn: true, Disabled: false, Audience: "s2s" });
        var builtIn = Assert.Single(apis, api => api.Name == resource);
        Assert.True(builtIn is { BuiltIn: true, ExchangeTarget: true, External: false, Disabled: false } &&
                    builtIn.Name == resource && builtIn.Audience == resource && builtIn.OwnerClientId == resource);
        Assert.DoesNotContain(apis, api => OAuthScopes.StandardNames.Contains(api.Name));
    }

    private static string Unique() => Guid.NewGuid().ToString("N")[..8];

    private static object WebApplication(string clientId, string? extraPermission = null, string applicationType = "web") => new
    {
        sessionBound = false,
        clientId,
        displayName = clientId,
        applicationType,
        clientType = "confidential",
        permissions = (string[])["ept:token", "gt:authorization_code", .. extraPermission is null ? Array.Empty<string>() : [extraPermission]],
        requirements = Array.Empty<string>(),
        redirectUris = new[] { RedirectUri },
        postLogoutRedirectUris = Array.Empty<string>()
    };

    private sealed record ApiSettings(string? DisplayName, string OwnerClientId, bool ExchangeTarget, bool External, bool Disabled);

    private static ApiSettings Settings(ServiceApiOutputDto api) =>
        new(api.DisplayName, api.OwnerClientId, api.ExchangeTarget, api.External, api.Disabled);

    private static async Task<ServiceClientOutputDto> UpdateGrantsAsync(
        HttpClient admin, ServiceClientOutputDto client, string[] scopes, bool clientCredentials, string[] exchangeTargets)
    {
        using var updated = await admin.PutAsJsonAsync($"{ClientsPath}/{client.Id}", new
        {
            displayName = client.DisplayName, scopes, clientCredentials, tokenExchange = exchangeTargets.Length > 0, exchangeTargets
        });
        Assert.True(updated.IsSuccessStatusCode, await updated.Content.ReadAsStringAsync());
        return (await updated.Content.ReadFromJsonAsync<ServiceClientOutputDto>())! with { ClientSecret = client.ClientSecret };
    }

    private static Task<(HttpStatusCode Status, string Body)> TokenAsync(
        WebApplicationFactory<Program> host, ServiceClientOutputDto client, string scope) =>
        PostTokenAsync(host, new Dictionary<string, string>
        {
            ["grant_type"] = "client_credentials", ["client_id"] = client.ClientId, ["client_secret"] = client.ClientSecret!, ["scope"] = scope
        });

    private static Task<(HttpStatusCode Status, string Body)> ExchangeAsync(
        WebApplicationFactory<Program> host, ServiceClientOutputDto caller, string subject, ServiceApiOutputDto target) =>
        PostTokenAsync(host, new Dictionary<string, string>
        {
            ["grant_type"] = "urn:ietf:params:oauth:grant-type:token-exchange",
            ["client_id"] = caller.ClientId, ["client_secret"] = caller.ClientSecret!,
            ["subject_token"] = subject, ["subject_token_type"] = AccessTokenType, ["requested_token_type"] = AccessTokenType,
            ["audience"] = target.Audience, ["scope"] = target.Name
        });

    private static Task<(HttpStatusCode Status, string Body)> RedeemAsync(
        WebApplicationFactory<Program> host, (string ClientId, string ClientSecret) client, string code, string verifier) =>
        PostTokenAsync(host, new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code", ["code"] = code, ["redirect_uri"] = RedirectUri,
            ["client_id"] = client.ClientId, ["client_secret"] = client.ClientSecret, ["code_verifier"] = verifier
        });

    private static Task<(HttpStatusCode Status, string Body)> RefreshAsync(
        WebApplicationFactory<Program> host, (string ClientId, string ClientSecret) client, string refreshToken, string? scope)
    {
        var form = new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token", ["refresh_token"] = refreshToken,
            ["client_id"] = client.ClientId, ["client_secret"] = client.ClientSecret
        };
        if (scope is not null)
            form["scope"] = scope;
        return PostTokenAsync(host, form);
    }

    private static async Task<(HttpStatusCode Status, string Body)> PostTokenAsync(
        WebApplicationFactory<Program> host, Dictionary<string, string> form)
    {
        using var client = CreateHttpsClient(host);
        using var response = await client.PostAsync("/connect/token", new FormUrlEncodedContent(form));
        return (response.StatusCode, await response.Content.ReadAsStringAsync());
    }

    // 只取授权码、不兑换：停用之后再兑换
    private static async Task<(string Code, string Verifier)> AuthorizeAsync(
        WebApplicationFactory<Program> host, AuthenticatedSession session, string clientId, string scope)
    {
        var verifier = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
        var challenge = Challenge(verifier);
        using var browser = CreateHttpsClient(host);
        browser.DefaultRequestHeaders.Add("Cookie", session.Cookie);
        using var authorize = await browser.GetCachedAsync(AuthorizeUrl(clientId, scope, challenge));
        Assert.Equal(HttpStatusCode.Found, authorize.StatusCode);
        var code = authorize.Headers.Location!.Query.TrimStart('?').Split('&')
            .Select(pair => pair.Split('=', 2))
            .Single(pair => pair[0] == "code")[1];
        return (Uri.UnescapeDataString(code), verifier);
    }

    private static string Challenge(string verifier) => Base64Url.EncodeToString(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));

    private static string AuthorizeUrl(string clientId, string scope, string challenge) =>
        "/connect/authorize" +
        $"?client_id={Uri.EscapeDataString(clientId)}&redirect_uri={Uri.EscapeDataString(RedirectUri)}" +
        $"&response_type=code&scope=openid%20offline_access%20{Uri.EscapeDataString(scope)}" +
        $"&code_challenge={challenge}&code_challenge_method=S256";

    private static string[] Audiences(string tokenResponse)
    {
        using var response = JsonDocument.Parse(tokenResponse);
        var token = response.RootElement.GetProperty("access_token").GetString()!;
        using var payload = JsonDocument.Parse(Base64Url.DecodeFromChars(token.Split('.')[1]));
        var aud = payload.RootElement.GetProperty("aud");
        return aud.ValueKind == JsonValueKind.Array ? [.. aud.EnumerateArray().Select(value => value.GetString()!)] : [aud.GetString()!];
    }

    private static string? ErrorOf(string body)
    {
        using var json = JsonDocument.Parse(body);
        return json.RootElement.TryGetProperty("error", out var error) ? error.GetString() : null;
    }

    private static async Task<string?> CodeAsync(HttpResponseMessage response)
    {
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
    }
}
