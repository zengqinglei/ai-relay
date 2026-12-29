using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.UsageRecords.Entities;
using AiRelay.Domain.UsageRecords.ValueObjects;
using AiRelay.Api.Auth.Authorization;
using AiRelay.Api.Auth.Proxy;
using AiRelay.Api.Hosting;
using AiRelay.Infrastructure.Persistence;
using AiRelay.Application.Permissions.Provider;
using Leistd.Authorization.Constants;
using Leistd.Authorization.Definitions;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace AiRelay.IntegrationTests;

/// <summary>以宿主实际路由为准，覆盖控制器、组件端点与代理，新增接口默认进入检查。</summary>
public sealed class AccessPolicyTests(ProjectWebApplicationFactory factory)
    : AuthorizationTestBase(factory), IClassFixture<ProjectWebApplicationFactory>
{
    private static readonly HashSet<string> Anonymous = new(StringComparer.Ordinal)
    {
        "/healthz/live", "/healthz/ready", "/api/health", "/v1internal:{method}",
        "/" + SpaExtensions.SpaFallbackPattern, "/api/v1/service-info",
        "/connect/authorize", "/connect/logout", "/connect/token",
        "/api/v1/auth/session-login", "/api/v1/auth/passkey-login/options", "/api/v1/auth/passkey-login",
        "/api/v1/auth/two-factor", "/api/v1/auth/two-factor/passkey-options", "/api/v1/auth/two-factor/cancel",
        "/api/v1/auth/two-factor/email-code", "/api/v1/auth/logout", "/api/v1/auth/interaction-application",
        "/api/v1/auth/logout-confirmation", "/api/v1/auth/security-config", "/api/v1/auth/captcha",
        "/api/v1/auth/send-email-code", "/api/v1/auth/password-reset/send-code", "/api/v1/auth/password-reset",
        "/api/v1/auth/register", "/api/v1/auth/external/{provider}/challenge", "/api/v1/auth/external/{provider}/complete",
        "/api/v1/auth/external/providers"
    };

    private IEnumerable<RouteEndpoint> Routes =>
        Factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>();

    private static string PathOf(RouteEndpoint endpoint) => "/" + endpoint.RoutePattern.RawText!.TrimStart('/');

    private static IEnumerable<string> Policies(RouteEndpoint endpoint) =>
        endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>().SelectMany(data =>
            data.Policy?.Split('|', StringSplitOptions.TrimEntries) ?? []);

    [Fact]
    public void Each_endpoint_requires_permission_or_an_explicit_self_service_or_protocol_policy()
    {
        var catalog = Factory.Services.GetRequiredService<IPermissionDefinitionManager>();
        var violations = new List<string>();
        foreach (var endpoint in Routes)
        {
            var path = PathOf(endpoint);
            var policies = Policies(endpoint).ToArray();
            var data = endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>();
            if (endpoint.Metadata.GetMetadata<IAllowAnonymous>() != null)
            {
                if (!Anonymous.Contains(path))
                    violations.Add(path);
                continue;
            }

            if (policies.Length > 0 && policies.All(policy => catalog.GetOrNull(policy) != null))
                continue;
            if (endpoint.Metadata.GetMetadata<PlatformRelayAttribute>() != null)
            {
                violations.Add(path);
                continue;
            }
            if (policies.Contains(ApiPolicies.CurrentUser) || policies.Contains(ApiPolicies.IdentityMachine) ||
                policies.Contains(AuthorizationPolicies.AiProxyPolicy))
                continue;

            // 二次验证只认当前会话，userinfo 只认 OIDC 令牌，均已显式指定认证方案。
            if ((path == "/connect/userinfo" || path.StartsWith("/api/v1/auth/step-up", StringComparison.Ordinal) ||
                path == "/api/v1/auth/me/reauthentication/password") &&
                data.Any(d => !string.IsNullOrEmpty(d.AuthenticationSchemes)))
                continue;

            violations.Add(path);
        }
        Assert.Empty(violations);
    }

    [Fact]
    public async Task Every_management_action_rejects_guests_and_members_without_mutating_data()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var user = await CreateUserAsync(admin.Client);
        using var member = await Factory.LoginAsync(user.Username, TestPassword);
        using var anonymous = Factory.CreateProjectClient();
        var catalog = Factory.Services.GetRequiredService<IPermissionDefinitionManager>();
        var before = await BusinessRowsAsync();
        var failures = new List<string>();
        var checkedActions = 0;

        foreach (var endpoint in Routes.Where(e => Policies(e).Any(p => catalog.GetOrNull(p) != null)))
        {
            var path = Regex.Replace(PathOf(endpoint), @"\{[^}]+\}", user.Id.ToString(), RegexOptions.None, TimeSpan.FromSeconds(1));

            foreach (var method in endpoint.Metadata.GetRequiredMetadata<IHttpMethodMetadata>().HttpMethods)
            {
                await CheckAsync(anonymous, method, path, HttpStatusCode.Unauthorized);
                await CheckAsync(member.Client, method, path, HttpStatusCode.Forbidden);
                checkedActions++;
            }
        }

        Assert.True(checkedActions > 45);
        Assert.Empty(failures);
        Assert.Equal(before, await BusinessRowsAsync());

        async Task CheckAsync(HttpClient client, string method, string path, HttpStatusCode expected)
        {
            using var request = new HttpRequestMessage(new HttpMethod(method), path);
            if (method is "POST" or "PATCH" or "PUT")
                request.Content = JsonContent.Create(new { });
            using var response = await client.SendAsync(request);
            if (response.StatusCode != expected)
                failures.Add($"{method} {path} returned {response.StatusCode}, expected {expected}");
        }
    }

    [Fact]
    public async Task Provider_filter_counts_each_group_once_and_excludes_deleted_accounts()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var prefix = Guid.NewGuid().ToString("N");
        var match = new ProviderGroup(prefix + "-match", null, []);
        var excluded = new ProviderGroup(prefix + "-excluded", null, []);
        var first = new AccountToken(Provider.Claude, AuthMethod.ApiKey, prefix + "-a", 1);
        var second = new AccountToken(Provider.Claude, AuthMethod.ApiKey, prefix + "-b", 1);
        var deleted = new AccountToken(Provider.Claude, AuthMethod.ApiKey, prefix + "-c", 1);
        var other = new AccountToken(Provider.OpenAI, AuthMethod.ApiKey, prefix + "-d", 1);
        db.AddRange(match, excluded, first, second, deleted, other,
            new ProviderGroupAccountRelation(match.Id, first.Id), new ProviderGroupAccountRelation(match.Id, second.Id),
            new ProviderGroupAccountRelation(excluded.Id, deleted.Id), new ProviderGroupAccountRelation(excluded.Id, other.Id));
        await db.SaveChangesAsync();
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE airelay."AccountTokens" SET "IsDeleted" = true WHERE "Id" = {deleted.Id}
            """);
        var page = await admin.Client.GetFromJsonAsync<JsonElement>($"/api/v1/provider-groups?keyword={prefix}&provider=Claude");
        Assert.Equal(1, page.GetProperty("totalCount").GetInt32());
        Assert.Equal(match.Id, Assert.Single(page.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
    }

    [Fact]
    public async Task Session_filter_matches_exactly_and_keeps_workspace_ownership()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var owner = await CreateUserAsync(admin.Client);
        var outsider = await CreateUserAsync(admin.Client);
        using var member = await Factory.LoginAsync(owner.Username, TestPassword);
        using var other = await Factory.LoginAsync(outsider.Username, TestPassword);
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var session = Guid.NewGuid().ToString("N");
        var exact = Record(session);
        db.AddRange(exact, Record(session + "-suffix"));
        await db.SaveChangesAsync();
        var path = $"/usage-records?sessionId={session}&onlyCurrentUser=false";
        var platform = await admin.Client.GetFromJsonAsync<JsonElement>("/api/v1" + path);
        var own = await member.Client.GetFromJsonAsync<JsonElement>("/api/v1/workspace" + path);
        foreach (var page in new[] { platform, own })
        {
            Assert.Equal(1, page.GetProperty("totalCount").GetInt32());
            Assert.Equal(exact.Id, Assert.Single(page.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
        }
        var hidden = await other.Client.GetFromJsonAsync<JsonElement>("/api/v1/workspace" + path);
        Assert.Equal(0, hidden.GetProperty("totalCount").GetInt32());
        Assert.Empty(hidden.GetProperty("items").EnumerateArray());

        UsageRecord Record(string id) => new(Guid.NewGuid(), owner.Id, UsageSource.ApiProxy, Guid.NewGuid().ToString("N"),
            id, null, "test", false, "POST", "/v1/messages", "sample", null, null, null, null);
    }

    [Theory]
    [InlineData(0, 100)]
    [InlineData(1, 100)]
    [InlineData(2, 0)]
    public async Task Request_metrics_distinguish_an_empty_baseline_from_growth_and_respect_workspace_scope(int previous, int trend)
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var owner = await CreateUserAsync(admin.Client);
        var outsider = await CreateUserAsync(admin.Client);
        using var member = await Factory.LoginAsync(owner.Username, TestPassword);
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var start = new DateTime(2024, 1, 2 + 3 * previous, 0, 0, 0, DateTimeKind.Utc);
        var path = $"/usage/query/metrics?startTime={start:O}&endTime={start.AddDays(1):O}";
        for (var i = 0; i < previous; i++)
            await RecordAsync(owner.Id, start.AddDays(-1));
        await RecordAsync(owner.Id, start);
        await RecordAsync(owner.Id, start.AddHours(1));
        var platform = await admin.Client.GetFromJsonAsync<JsonElement>("/api/v1" + path);
        AssertMetrics(platform);
        await RecordAsync(outsider.Id, start.AddHours(-1));
        await RecordAsync(outsider.Id, start.AddHours(2));
        var workspace = await member.Client.GetFromJsonAsync<JsonElement>("/api/v1/workspace" + path);
        AssertMetrics(workspace);

        void AssertMetrics(JsonElement metrics)
        {
            Assert.Equal(previous, metrics.GetProperty("previousRequests").GetInt32());
            Assert.Equal(2, metrics.GetProperty("totalRequests").GetInt32());
            Assert.Equal((decimal)trend, metrics.GetProperty("requestsTrend").GetDecimal());
        }

        async Task RecordAsync(Guid userId, DateTime timestamp)
        {
            var id = Guid.NewGuid();
            var usage = new UsageRecord(id, userId, UsageSource.ApiProxy, id.ToString("N"), null,
                null, "test", false, "POST", "/v1/messages", "sample", null, null, null, null);
            db.UsageRecords.Add(usage);
            await db.SaveChangesAsync();
            await db.UsageRecords.Where(r => r.Id == id)
                .ExecuteUpdateAsync(setters => setters.SetProperty(r => r.CreationTime, timestamp));
        }
    }

    [Fact]
    public async Task Workspace_reports_count_provider_cache_once_and_hide_other_users_details()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var user = await CreateUserAsync(admin.Client);
        using var member = await Factory.LoginAsync(user.Username, TestPassword);
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        foreach (var provider in new[] { Provider.Claude, Provider.OpenAI, Provider.Gemini })
        {
            var id = Guid.NewGuid();
            var usage = new UsageRecord(id, user.Id, UsageSource.ApiProxy, id.ToString("N"), null,
                null, "test", true, "POST", "/v1/messages", "sample", null, null, null, null);
            usage.Complete(1, 1, UsageStatus.Success, null, null, 10, 2, 4, 0, 0, 1, 200);
            db.UsageRecords.Add(usage);
            db.UsageRecordAttempts.Add(new UsageRecordAttempt(id, 1, Guid.NewGuid(), "sample", provider,
                AuthMethod.ApiKey, null, null, 1, "sample", null, null, null, null));
        }
        await db.SaveChangesAsync();

        const string root = "/api/v1/workspace";
        var records = await member.Client.GetFromJsonAsync<JsonElement>($"{root}/usage-records");
        var items = records.GetProperty("items").EnumerateArray().ToArray();
        Assert.Equal(new[] { 12, 12, 16 }, items.Select(x => x.GetProperty("totalTokens").GetInt32()).Order().ToArray());
        var detail = $"{root}/usage-records/{items[0].GetProperty("id").GetGuid()}/detail";
        using var hidden = await admin.Client.GetAsync(detail);
        Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
        using var visible = await member.Client.GetAsync(detail);
        visible.EnsureSuccessStatusCode();

        var range = $"?startTime={DateTime.UtcNow.AddHours(-1):O}&endTime={DateTime.UtcNow.AddMinutes(1):O}";
        var metrics = await member.Client.GetFromJsonAsync<JsonElement>($"{root}/usage/query/metrics{range}");
        Assert.Equal(40, metrics.GetProperty("totalTokens").GetInt32());
        foreach (var chart in new[] { "trend", "model-distribution", "top-api-keys" })
        {
            using var response = await member.Client.GetAsync($"{root}/usage/query/{chart}{range}");
            response.EnsureSuccessStatusCode();
        }
    }

    [Fact]
    public async Task Account_updates_keep_blank_credentials_private_and_reusable()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var credential = Guid.NewGuid().ToString("N");
        const string accounts = "/api/v1/account-tokens";
        using var created = await admin.Client.PostAsJsonAsync(accounts, new
        {
            name = Guid.NewGuid().ToString("N"),
            provider = "OpenAICompatible",
            authMethod = "ApiKey",
            baseUrl = "https://example.com",
            credential
        });
        created.EnsureSuccessStatusCode();
        var dto = await created.Content.ReadFromJsonAsync<JsonElement>();
        var id = dto.GetProperty("id").GetGuid();
        Assert.False(dto.ToString().Contains(credential, StringComparison.Ordinal));
        using var updated = await admin.Client.PutAsJsonAsync($"{accounts}/{id}", new { credential = "", description = "changed" });
        updated.EnsureSuccessStatusCode();
        Assert.False((await updated.Content.ReadAsStringAsync()).Contains(credential, StringComparison.Ordinal));
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var account = await db.AccountTokens.SingleAsync(x => x.Id == id);
        Assert.NotNull(account.AccessToken);
        Assert.True(CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(account.AccessToken), Encoding.UTF8.GetBytes(credential)));
        var stored = await db.Database.SqlQuery<string>($"""
            SELECT "AccessToken" AS "Value" FROM airelay."AccountTokens" WHERE "Id" = {id}
            """).SingleAsync();
        Assert.False(stored.Contains(credential, StringComparison.Ordinal));
    }

    [Fact]
    public async Task Chat_rechecks_group_and_model_visibility_and_hides_foreign_sessions()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var user = await CreateUserAsync(admin.Client);
        using var member = await Factory.LoginAsync(user.Username, TestPassword);
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var group = new ProviderGroup("private", null, [user.Id]);
        var account = new AccountToken(Provider.Claude, AuthMethod.ApiKey, "limited", 1, modelWhites: ["available"]);
        db.AddRange(group, account, new ProviderGroupAccountRelation(group.Id, account.Id));
        await db.SaveChangesAsync();
        const string sessions = "/api/v1/chat-sessions";
        var options = $"{sessions}/model-options?providerGroupId={group.Id}";
        using var warmed = await member.Client.GetAsync(options);
        warmed.EnsureSuccessStatusCode();
        using var denied = await admin.Client.GetAsync(options);
        Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
        using var unavailable = await member.Client.PostAsJsonAsync(sessions, new { providerGroupId = group.Id, modelId = "other" });
        Assert.Equal(HttpStatusCode.NotFound, unavailable.StatusCode);
        using var created = await member.Client.PostAsJsonAsync(sessions, new { providerGroupId = group.Id, modelId = "available" });
        created.EnsureSuccessStatusCode();
        var id = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        var path = $"{sessions}/{id}";
        using var foreign = await admin.Client.GetAsync(path);
        using var messages = await admin.Client.GetAsync($"{path}/messages");
        using var send = await admin.Client.PostAsJsonAsync($"{path}/messages", new { content = "message" });
        using var delete = await admin.Client.DeleteAsync(path);
        foreach (var response in new[] { foreign, messages, send, delete })
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.False(await db.ChatMessages.AnyAsync(x => x.SessionId == id));
    }

    [Fact]
    public async Task Account_editors_without_group_permission_preserve_hidden_bindings()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var user = await CreateUserAsync(admin.Client);
        var owner = await CreateUserAsync(admin.Client);
        await GrantAsync(PermissionGrantProviderNames.User, user.Id, PermissionConstant.AccountTokens.Default,
            PermissionConstant.AccountTokens.Update);
        using var member = await Factory.LoginAsync(user.Username, TestPassword);
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var hidden = new ProviderGroup(Guid.NewGuid().ToString("N"), null, [owner.Id]);
        var account = new AccountToken(Provider.Claude, AuthMethod.ApiKey, "scoped", 1);
        db.AddRange(hidden, account, new ProviderGroupAccountRelation(hidden.Id, account.Id));
        await db.SaveChangesAsync();
        var url = $"/api/v1/account-tokens/{account.Id}";
        var before = await member.Client.GetFromJsonAsync<JsonElement>(url);
        Assert.Empty(before.GetProperty("providerGroupIds").EnumerateArray());
        using var update = await member.Client.PutAsJsonAsync(url, new { description = "sample", providerGroupIds = Array.Empty<Guid>() });
        update.EnsureSuccessStatusCode();
        var after = await admin.Client.GetFromJsonAsync<JsonElement>(url);
        Assert.Equal(hidden.Id, Assert.Single(after.GetProperty("providerGroupIds").EnumerateArray()).GetGuid());
        using var attach = await member.Client.PutAsJsonAsync(url, new { providerGroupIds = new[] { hidden.Id } });
        Assert.Equal(HttpStatusCode.NotFound, attach.StatusCode);
    }

    // 仅比较行版本，无需读取列值。被拒操作会留下审计记录，认证也会更新会话最后活动时间。
    private async Task<string[]> BusinessRowsAsync()
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        return await db.Database.SqlQueryRaw<string>("""
            SELECT 'users:' || xmin::text AS "Value" FROM airelay."Users"
            UNION ALL SELECT 'roles:' || xmin::text FROM airelay."Roles"
            UNION ALL SELECT 'members:' || xmin::text FROM airelay."UserRoles"
            UNION ALL SELECT 'grants:' || xmin::text FROM airelay."PermissionGrantRecords"
            UNION ALL SELECT 'settings:' || xmin::text FROM airelay."SettingRecord"
            UNION ALL SELECT 'clients:' || xmin::text FROM airelay."OpenIddictApplications"
            UNION ALL SELECT 'accounts:' || xmin::text FROM airelay."AccountTokens"
            UNION ALL SELECT 'groups:' || xmin::text FROM airelay."ProviderGroups"
            UNION ALL SELECT 'keys:' || xmin::text FROM airelay."ApiKeys"
            UNION ALL SELECT 'usage:' || xmin::text FROM airelay."UsageRecords"
            ORDER BY 1
            """).ToArrayAsync();
    }

    [Fact]
    public async Task Workspace_is_owner_scoped_for_both_administrators_and_members()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var user = await CreateUserAsync(admin.Client);
        using var member = await Factory.LoginAsync(user.Username, TestPassword);
        const string keys = "/api/v1/workspace/api-keys";
        using var group = await admin.Client.PostAsJsonAsync("/api/v1/provider-groups", new { name = Guid.NewGuid().ToString("N") });
        group.EnsureSuccessStatusCode();
        var groupId = (await group.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        using var created = await member.Client.PostAsJsonAsync(keys, new
        {
            name = Guid.NewGuid().ToString("N"),
            bindings = new[] { new { priority = 1, providerGroupId = groupId } }
        });
        created.EnsureSuccessStatusCode();
        var keyId = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        using var forbiddenRead = await admin.Client.GetAsync($"{keys}/{keyId}");
        using var forbiddenDelete = await admin.Client.DeleteAsync($"{keys}/{keyId}");
        Assert.Equal(HttpStatusCode.NotFound, forbiddenRead.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, forbiddenDelete.StatusCode);
        using var own = await member.Client.GetAsync($"{keys}/{keyId}");
        own.EnsureSuccessStatusCode();
        var list = await member.Client.GetFromJsonAsync<JsonElement>($"{keys}?onlyCurrentUser=false");
        Assert.All(list.GetProperty("items").EnumerateArray(), item =>
        {
            Assert.Equal(user.Id, item.GetProperty("userId").GetGuid());
            Assert.False(item.TryGetProperty("secret", out _));
        });
    }
}
