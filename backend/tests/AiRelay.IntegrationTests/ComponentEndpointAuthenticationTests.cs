using System.Net;
using System.Net.Http.Headers;
using AiRelay.Application.Permissions.Provider;
using Leistd.Authorization.Constants;

namespace AiRelay.IntegrationTests;

/// <summary>组件端点在生产认证组合下的 401/403/成功分界。</summary>
/// <remarks>
/// <para>组件的具名策略不指定认证方案，匿名被拒时由宿主默认挑战方案回应。签发形态的默认挑战若交给 OpenIddict，
/// 它对没经它认证的请求答 insufficient_access，纯权限端点匿名就成了 403，而叠了 CurrentUser（自带方案）的端点照常 401。</para>
/// <para>按端点的真实策略分三类断言：纯权限端点要有权成功对照（只测拒绝发现不了"全部拒绝"），
/// 自用端点普通成员即可访问，机器端点只认 Bearer。</para>
/// </remarks>
public sealed class ComponentEndpointAuthenticationTests(ProjectWebApplicationFactory factory)
    : AuthorizationTestBase(factory), IClassFixture<ProjectWebApplicationFactory>
{
    private static readonly string[] SelfServiceEndpoints =
    [
        "/api/v1/settings",
        "/api/v1/permissions/current",
    ];

    [Fact]
    public async Task Permission_endpoints_answer_anonymous_401_unpermitted_403_and_permitted_success()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var endpoints = new List<string>
        {
            "/api/v1/permissions/definitions",
            "/api/v1/operation-records?offset=0&limit=10",
            "/api/v1/operation-records/filter-options",
            "/api/v1/operation-records/export",
        };
        var member = await CreateUserAsync(admin.Client);
        using var memberSession = await Factory.LoginAsync(member.Username, TestPassword);
        using var anonymous = Factory.CreateProjectClient();

        foreach (var path in endpoints)
        {
            using var rejected = await AssertStatusAsync(anonymous, path, HttpStatusCode.Unauthorized);
            // 无凭据由会话 Cookie 回应：不带 Bearer 的 insufficient_access，也不宣告 Bearer challenge（取舍见认证规范）
            Assert.Empty(rejected.Headers.WwwAuthenticate);
            (await AssertStatusAsync(memberSession.Client, path, HttpStatusCode.Forbidden)).Dispose();
        }

        string[] permissions =
        [
            PermissionConstant.Roles.ManagePermissions,
            PermissionConstant.OperationRecords.Default,
            PermissionConstant.OperationRecords.Export,
        ];
        await GrantAsync(PermissionGrantProviderNames.User, member.Id, permissions);

        foreach (var path in endpoints)
        {
            (await AssertStatusAsync(memberSession.Client, path, HttpStatusCode.OK)).Dispose();
        }
    }

    [Fact]
    public async Task Self_service_endpoints_answer_anonymous_401_and_admit_an_ordinary_member()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        var member = await CreateUserAsync(admin.Client);
        using var memberSession = await Factory.LoginAsync(member.Username, TestPassword);
        using var anonymous = Factory.CreateProjectClient();

        foreach (var path in SelfServiceEndpoints)
        {
            (await AssertStatusAsync(anonymous, path, HttpStatusCode.Unauthorized)).Dispose();
            (await AssertStatusAsync(memberSession.Client, path, HttpStatusCode.OK)).Dispose();
        }
    }

    /// <summary>带 Authorization 头只选 Bearer：令牌无效时 401，不回退到同一请求里有效的会话 Cookie。</summary>
    [Fact]
    public async Task An_invalid_bearer_is_not_rescued_by_a_valid_session_cookie()
    {
        using var admin = await Factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);

        foreach (var path in (string[])["/api/v1/settings", "/api/v1/permissions/definitions"])
        {
            (await AssertStatusAsync(admin.Client, path, HttpStatusCode.OK)).Dispose();

            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", "not-a-token");
            using var response = await admin.Client.SendAsync(request);
            Assert.True(
                response.StatusCode == HttpStatusCode.Unauthorized,
                $"GET {path} with a valid cookie and an invalid bearer returned {(int)response.StatusCode}, expected 401");
            Assert.Contains(response.Headers.WwwAuthenticate, header => header.Scheme == "Bearer");
        }
    }

    private static async Task<HttpResponseMessage> AssertStatusAsync(HttpClient client, string path, HttpStatusCode expected)
    {
        var response = await client.GetAsync(path);
        Assert.True(
            response.StatusCode == expected,
            $"GET {path} returned {(int)response.StatusCode}, expected {(int)expected}: {await response.Content.ReadAsStringAsync()}");
        return response;
    }
}
