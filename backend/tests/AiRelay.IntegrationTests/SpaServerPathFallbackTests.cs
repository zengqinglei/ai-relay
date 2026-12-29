using System.Net;
using Microsoft.AspNetCore.Hosting;

namespace AiRelay.IntegrationTests;

/// <summary>服务端前缀下未匹配的路径答 404，不落到前端外壳；前端路由照常回退到 index.html。</summary>
public sealed class SpaServerPathFallbackTests : IDisposable
{
    private readonly DirectoryInfo webRoot = Directory.CreateTempSubdirectory("spa-fallback-");

    [Fact]
    public async Task Unmatched_server_paths_return_404_and_frontend_routes_fall_back_to_the_shell()
    {
        await File.WriteAllTextAsync(Path.Combine(webRoot.FullName, "index.html"), "shell");

        using var factory = new ProjectWebApplicationFactory();
        using var host = factory.WithWebHostBuilder(builder =>
            builder.UseSetting(WebHostDefaults.WebRootKey, webRoot.FullName));
        using var anonymous = ProjectWebApplicationFactory.CreateProjectClient(host);
        // 服务端前缀的未知路径受兜底授权策略约束，未登录答 401，以登录后的 404 区分是否落到前端外壳
        using var session = await ProjectWebApplicationFactory.SignInAsync(host);

        using var shell = await anonymous.GetAsync("/workspace/x");
        var responses = new Dictionary<string, (HttpStatusCode Status, string? MediaType)>();
        foreach (var path in new[] { "/api/x", "/internal/x", "/healthz/x", "/hubs/x", "/connect/x", "/.well-known/x" })
        {
            using var response = await session.Client.GetAsync(path);
            responses[path] = (response.StatusCode, response.Content.Headers.ContentType?.MediaType);
        }

        Assert.Equal(HttpStatusCode.OK, shell.StatusCode);
        Assert.All(responses, pair => Assert.Equal(HttpStatusCode.NotFound, pair.Value.Status));
        // 接口、内部接口与探针前缀的未知路径带问题详情响应体
        Assert.All(new[] { "/api/x", "/internal/x", "/healthz/x" }, path => Assert.Equal("application/problem+json", responses[path].MediaType));
    }

    public void Dispose() => webRoot.Delete(recursive: true);
}
