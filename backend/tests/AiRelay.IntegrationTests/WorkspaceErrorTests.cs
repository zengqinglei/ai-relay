using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AiRelay.Application.Shared;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.Shared.Errors;
using AiRelay.Domain.UsageRecords.Entities;
using AiRelay.Domain.UsageRecords.ValueObjects;
using AiRelay.Infrastructure.Persistence;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;

namespace AiRelay.IntegrationTests;

public sealed class WorkspaceErrorTests(ProjectWebApplicationFactory factory)
    : AuthorizationTestBase(factory), IClassFixture<ProjectWebApplicationFactory>
{
    private const string Account = "private-upstream-account";
    private const string Address = "https://private-upstream.example.test";
    private const string Diagnostic = Account + " failed to connect to " + Address;
    private const string Unavailable = "The requested model is temporarily unavailable.";

    [Theory]
    [InlineData(400, RelayErrorCodes.InvalidRequest, "Invalid input")]
    [InlineData(503, RelayErrorCodes.Unavailable, Unavailable)]
    [InlineData(0, RelayErrorCodes.Unavailable, Unavailable)]
    public async Task Chat_errors_and_history_exclude_private_diagnostics(int status, string code, string content)
    {
        using var host = Factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            services.PostConfigure<HttpClientFactoryOptions>("ModelProxyClient", options =>
                options.HttpMessageHandlerBuilderActions.Add(http => http.PrimaryHandler = new RejectingUpstream(status)))));
        using var admin = await ProjectWebApplicationFactory.SignInAsync(host);
        var owner = await CreateUserAsync(admin.Client);
        using var user = await ProjectWebApplicationFactory.LoginAsync(host, owner.Username, TestPassword);
        user.Client.DefaultRequestHeaders.AcceptLanguage.ParseAdd("en");
        await using var scope = host.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var suffix = Guid.NewGuid().ToString("N");
        var group = new ProviderGroup(suffix, null, [owner.Id]);
        var account = new AccountToken(Provider.OpenAICompatible, AuthMethod.ApiKey, Account + suffix, 1,
            accessToken: Guid.NewGuid().ToString("N"), baseUrl: Address, modelWhites: ["available"]);
        db.AddRange(group, account, new ProviderGroupAccountRelation(group.Id, account.Id));
        await db.SaveChangesAsync();

        const string sessions = "/api/v1/chat-sessions";
        using var created = await user.Client.PostAsJsonAsync(sessions, new { providerGroupId = group.Id, modelId = "available" });
        created.EnsureSuccessStatusCode();
        var id = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        var path = $"{sessions}/{id}/messages";
        using var response = await user.Client.PostAsJsonAsync(path, new { content = "Hello" });
        response.EnsureSuccessStatusCode();
        var stream = await response.Content.ReadAsStringAsync();
        AssertPrivateDataAbsent(stream);
        var events = stream.Split('\n').Where(line => line.StartsWith("data: {", StringComparison.Ordinal))
            .Select(line => JsonSerializer.Deserialize<JsonElement>(line[6..])).ToList();
        var failure = Assert.Single(events, evt => evt.TryGetProperty("code", out _));
        Assert.Equal(code, failure.GetProperty("code").GetString());
        Assert.Equal(content, failure.GetProperty("content").GetString());
        Assert.True(failure.GetProperty("isComplete").GetBoolean());
        AssertPrivateDataAbsent(await user.Client.GetStringAsync(path));
    }

    [Fact]
    public void Request_errors_reject_markup_non_text_and_unstructured_messages_and_limit_text_length()
    {
        using var scope = Factory.Services.CreateScope();
        var errors = scope.ServiceProvider.GetRequiredService<WorkspaceErrors>();
        var fallback = errors.Create(400).Content;
        Assert.NotEmpty(fallback!);
        Assert.Equal(fallback, errors.Create(422, """{"message":"<html>failed</html>"}""").Content);
        Assert.Equal(fallback, errors.Create(413, """{"message":"binary"}""", "application/octet-stream").Content);
        Assert.Equal(fallback, errors.Create(400, Diagnostic).Content);
        Assert.Equal(fallback, errors.Create(400, JsonSerializer.Serialize(new { message = Diagnostic })).Content);
        var text = new string('a', 501);
        Assert.Equal(text[..500], errors.Create(422, JsonSerializer.Serialize(new { message = text })).Content);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Workspace_usage_has_an_explicit_field_list_and_cannot_search_by_account(bool administrator)
    {
        using var admin = await ProjectWebApplicationFactory.SignInAsync(Factory);
        var member = await CreateUserAsync(admin.Client);
        using var user = await Factory.LoginAsync(member.Username, TestPassword);
        var client = administrator ? admin.Client : user.Client;
        client.DefaultRequestHeaders.AcceptLanguage.ParseAdd("en");
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = await scope.ServiceProvider.GetRequiredService<IDbContextProvider<AiRelayDbContext>>().GetDbContextAsync();
        var ownerId = administrator ? await db.Users.Where(u => u.IsSuperAdmin).Select(u => u.Id).SingleAsync() : member.Id;
        var id = Guid.NewGuid();
        var session = id.ToString("N");
        var privateName = Account + session;
        var usage = new UsageRecord(id, ownerId, UsageSource.ApiProxy, session, session, null, "subscription",
            false, "POST", "/v1/messages", "sample", null, null, "X-Business: visible", "visible");
        var attempt = new UsageRecordAttempt(id, 1, Guid.NewGuid(), privateName, Provider.Claude, AuthMethod.ApiKey,
            null, "group", 1, "sample", Diagnostic, Address, "X-Internal: hidden", "hidden");
        attempt.Complete(503, 17, UsageStatus.Failed, Diagnostic, Diagnostic);
        usage.Complete(1, 17, UsageStatus.Failed, Diagnostic, Diagnostic, 11, 2, 3, 0, 0, 1, 503);
        db.AddRange(usage, attempt);
        await db.SaveChangesAsync();

        const string root = "/api/v1/workspace/usage-records";
        var query = $"?sessionId={session}";
        var page = await client.GetFromJsonAsync<JsonElement>($"{root}{query}&authMethod=OAuth");
        var item = Assert.Single(page.GetProperty("items").EnumerateArray());
        AssertAllowed(item, "id creationTime source apiKeyName sessionId provider providerGroupName downModelId upModelId " +
            "downRequestUrl downRequestMethod isStreaming downUserAgent downClientIp inputTokens outputTokens " +
            "cacheReadTokens cacheCreationTokens totalTokens finalCost status durationMs attemptCount upStatusCode " +
            "downStatusCode statusDescription userId username email");
        Assert.Equal(Unavailable, item.GetProperty("statusDescription").GetString());
        Assert.Equal(16, item.GetProperty("totalTokens").GetInt32());
        var detail = await client.GetFromJsonAsync<JsonElement>($"{root}/{id}/detail");
        AssertAllowed(detail, "usageRecordId source apiKeyName totalTokens downRequestUrl downRequestHeaders downRequestBody downResponseBody attempts");
        Assert.Equal("visible", detail.GetProperty("downRequestBody").GetString());
        Assert.Equal(Unavailable, detail.GetProperty("downResponseBody").GetString());
        var first = Assert.Single(detail.GetProperty("attempts").EnumerateArray());
        AssertAllowed(first, "attemptNumber provider upModelId upStatusCode durationMs status startTime endTime statusDescription");
        Assert.Equal(Unavailable, first.GetProperty("statusDescription").GetString());
        var search = await client.GetFromJsonAsync<JsonElement>($"{root}{query}&keyword={privateName}");
        Assert.Empty(search.GetProperty("items").EnumerateArray());

        var platform = await admin.Client.GetStringAsync($"/api/v1/usage-records{query}&keyword={privateName}");
        Assert.Contains(privateName, platform);
        var diagnostic = await admin.Client.GetStringAsync($"/api/v1/usage-records/{id}/detail");
        Assert.Contains(privateName, diagnostic);
        Assert.Contains(Address, diagnostic);
        Assert.Contains("hidden", diagnostic);
    }

    private static void AssertAllowed(JsonElement value, string fields)
    {
        AssertPrivateDataAbsent(value.GetRawText());
        var allowed = fields.Split(' ').ToHashSet(StringComparer.Ordinal);
        Assert.All(value.EnumerateObject(), property => Assert.Contains(property.Name, allowed));
    }

    private static void AssertPrivateDataAbsent(string text)
    {
        Assert.DoesNotContain(Account, text);
        Assert.DoesNotContain(Address, text);
        Assert.DoesNotContain("hidden", text);
    }

    private sealed class RejectingUpstream(int status) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (status == 0)
                throw new InvalidOperationException(Diagnostic);
            var response = new HttpResponseMessage((HttpStatusCode)status)
            {
                Content = JsonContent.Create(new { error = new { message = status == 400 ? "Invalid input" : Diagnostic } })
            };
            response.Headers.TryAddWithoutValidation("Retry-After", "60");
            return Task.FromResult(response);
        }
    }
}
