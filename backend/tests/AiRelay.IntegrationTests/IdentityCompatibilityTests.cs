using System.Buffers.Text;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using AiRelay.Application.Auth.Options;

namespace AiRelay.IntegrationTests;

public sealed class IdentityCompatibilityTests(ProjectWebApplicationFactory factory)
    : AuthorizationTestBase(factory), IClassFixture<ProjectWebApplicationFactory>
{
    [Fact]
    public async Task Service_token_uses_client_id_as_subject_without_becoming_a_user()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var member = await CreateUserAsync(admin.Client);
        var clientId = member.Id.ToString();
        var resource = new OAuthResourceOptions().Resource;
        var service = await CreateServiceClientAsync(admin.Client, clientId, ["s2s", resource]);
        using var client = CreateHttpsClient(Factory);
        using var response = await client.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "client_credentials",
            ["client_id"] = clientId,
            ["client_secret"] = service.ClientSecret!,
            ["scope"] = $"s2s {resource}"
        }));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var token = await response.Content.ReadFromJsonAsync<TokenResponse>();
        Assert.NotNull(token);
        using var payload = JsonDocument.Parse(Base64Url.DecodeFromChars(token.AccessToken.Split('.')[1]));
        var claims = payload.RootElement;
        Assert.Equal(clientId, claims.GetProperty("sub").GetString());
        Assert.Contains("s2s", claims.GetProperty("scope").GetString()!.Split(' '));
        Assert.Contains(claims.GetProperty("aud").EnumerateArray(), audience => audience.GetString() == "s2s");
        var discovery = await client.GetFromJsonAsync<JsonElement>("/.well-known/openid-configuration");
        Assert.Equal(discovery.GetProperty("issuer").GetString(), claims.GetProperty("iss").GetString());

        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token.AccessToken);
        using var workspace = await client.GetAsync("/api/v1/workspace/api-keys");
        Assert.Equal(HttpStatusCode.Forbidden, workspace.StatusCode);
        using var users = await client.GetAsync("/api/v1/users");
        Assert.Equal(HttpStatusCode.Forbidden, users.StatusCode);
        using var machineDirectory = await client.GetAsync("/internal/v1/systems");
        Assert.Equal(HttpStatusCode.OK, machineDirectory.StatusCode);

        // 同一用户的标识和用户名分别与两个机器客户端重合。授权码令牌仍是用户，不能进入机器目录。
        await CreateServiceClientAsync(admin.Client, member.Username, [resource]);
        using var login = await Factory.LoginAsync(member.Username, TestPassword);
        var (webId, webSecret) = await CreateClientAsync(admin.Client, "profile", resource);
        var personal = await AuthorizeAndExchangeAsync(Factory, login, webId, webSecret, $"profile {resource}");
        using var human = CreateHttpsClient(Factory);
        human.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", personal.AccessToken);
        var info = await human.GetFromJsonAsync<JsonElement>("/connect/userinfo");
        Assert.Equal(member.Id, info.GetProperty("sub").GetGuid());
        Assert.Equal(member.Username, info.GetProperty("preferred_username").GetString());
        using var userWorkspace = await human.GetAsync("/api/v1/workspace/api-keys");
        Assert.Equal(HttpStatusCode.OK, userWorkspace.StatusCode);
        using var denied = await human.GetAsync("/internal/v1/systems");
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
    }

    [Fact]
    public async Task Refresh_token_from_an_unrecognized_session_returns_invalid_grant()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var (clientId, secret) = await CreateClientAsync(admin.Client, "profile");
        using var client = CreateHttpsClient(Factory);
        using var response = await client.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token",
            ["client_id"] = clientId,
            ["client_secret"] = secret,
            ["refresh_token"] = Guid.NewGuid().ToString("N")
        }));
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("invalid_grant", error.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Userinfo_preserves_subject_profile_email_and_role_fields_for_get_and_post()
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var (clientId, secret) = await CreateClientAsync(admin.Client, "profile", "email", "roles");
        var tokens = await AuthorizeAndExchangeAsync(Factory, admin, clientId, secret, "profile email roles");
        using var client = CreateHttpsClient(Factory);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens.AccessToken);
        foreach (var method in new[] { HttpMethod.Get, HttpMethod.Post })
        {
            using var request = new HttpRequestMessage(method, "/connect/userinfo");
            if (method == HttpMethod.Post)
                request.Content = new FormUrlEncodedContent([]);
            using var response = await client.SendAsync(request);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var info = await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.True(Guid.TryParse(info.GetProperty("sub").GetString(), out _));
            Assert.Equal("admin", info.GetProperty("preferred_username").GetString());
            Assert.False(string.IsNullOrEmpty(info.GetProperty("name").GetString()));
            Assert.True(info.TryGetProperty("email", out _));
            Assert.True(info.TryGetProperty("email_verified", out _));
            Assert.Equal(JsonValueKind.Array, info.GetProperty("role").ValueKind);
        }
    }
}
