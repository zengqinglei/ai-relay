using System.Security.Cryptography;
using AiRelay.Api.Controllers;
using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ProviderAccounts.DomainServices;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.ProviderGroups.DomainServices.SchedulingStrategy.AccountConcurrencyStrategy;
using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.Shared.Security.Aes;
using AiRelay.Infrastructure.Persistence;
using Leistd.BackgroundJobs.Options;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace AiRelay.IntegrationTests.ProxyContracts;

public class RelayFixture : IAsyncLifetime
{
    protected virtual string RedisConnection => "";
    private readonly FakeUpstream _upstream = new();
    private RelayFactory _factory = null!;
    private string _database = null!;
    private readonly string _keys = Path.Combine(Path.GetTempPath(), $"relay-{Guid.NewGuid():N}");
    public HttpClient Client { get; private set; } = null!;

    public async Task InitializeAsync()
    {
        _database = PostgreSqlTestDatabase.CreateDatabase();
        await _upstream.StartAsync();
        _factory = new RelayFactory(_database, RedisConnection, _upstream, _keys);
        _factory.UseKestrel(0);
        _factory.StartServer();
        var transport = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false,
            MaxResponseDrainSize = 0
        };
        var relay = _factory.ClientOptions.BaseAddress;
        Client = new HttpClient(new ContractClientHandler(relay, _upstream.Origin, transport)) { BaseAddress = relay };
        using var health = await Client.GetAsync("/api/health");
        Assert.True(health.IsSuccessStatusCode);
    }

    public async Task DisposeAsync()
    {
        Client?.Dispose();
        if (_factory != null)
            await _factory.DisposeAsync();
        await _upstream.DisposeAsync();
        if (_database != null)
            PostgreSqlTestDatabase.DropDatabase(_database);
        if (Directory.Exists(_keys))
            Directory.Delete(_keys, recursive: true);
    }

    internal AsyncServiceScope CreateScope() => _factory.Services.CreateAsyncScope();

    internal AiRelayDbContext OpenDatabase() => new(
        new DbContextOptionsBuilder<AiRelayDbContext>().UseNpgsql(_database).Options, _factory.Services);

    internal async Task WaitForQueueAsync(Guid accountId, Task competingResponse, CancellationToken ct)
    {
        // 仅作同步信号，让首个响应保持打开直到后续请求已排队。对外结果由 HTTP 和用量表验证。
        await using var scope = _factory.Services.CreateAsyncScope();
        var slots = scope.ServiceProvider.GetRequiredService<IConcurrencyStrategy>();
        while (!competingResponse.IsCompleted && await slots.GetWaitingCountAsync(accountId, ct) == 0)
            await Task.Delay(25, ct);
    }

    internal static string RandomValue() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32));

    internal (ClientRequest Request, ExchangePlan Plan) DirectRequest(Contract contract, Scenario scenario)
    {
        var plan = new ExchangePlan(contract.Upstream);
        var exchange = contract.Upstream.Single();
        return (new ClientRequest
        {
            Method = contract.Request.Method,
            Target = _upstream.Register(plan, scenario.Expand("$account")) + exchange.Target,
            Headers = exchange.Headers,
            Body = exchange.Body ?? contract.Request.Body
        }, plan);
    }

    internal async Task AssertHealthyAsync(Scenario scenario, CancellationToken ct)
    {
        await using var db = OpenDatabase();
        await using var scope = _factory.Services.CreateAsyncScope();
        var limits = scope.ServiceProvider.GetRequiredService<AccountRateLimitDomainService>();
        foreach (var id in scenario.AccountIds)
        {
            var account = await db.AccountTokens.SingleAsync(a => a.Id == id, ct);
            Assert.True(account.IsActive);
            Assert.Equal(AccountStatus.Normal, account.Status);
            Assert.Null(account.LockedUntil);
            Assert.Null(account.RateLimitDurationSeconds);
            Assert.Equal(0, await limits.GetBackoffCountAsync(id, ct));
            Assert.False(await limits.IsRateLimitedAsync(id, ct));
        }
    }

    internal async Task<Scenario> SeedAsync(Contract contract, bool sharedOrigin = false)
    {
        var exchanges = contract.Concurrency == null
            ? Enumerable.Repeat(contract.Upstream, contract.Repetitions).SelectMany(x => x)
                .Concat(contract.FollowUp?.Upstream ?? []).ToArray()
            : contract.Upstream.Concat(contract.Concurrency.Competitor.Upstream).ToArray();
        var plan = new ExchangePlan(exchanges);
        await using var db = OpenDatabase();
        await using var scope = _factory.Services.CreateAsyncScope();
        var encryption = scope.ServiceProvider.GetRequiredService<IAesEncryptionProvider>();
        var userId = await db.Users.Where(u => u.IsSuperAdmin).Select(u => u.Id).FirstAsync();
        var suffix = Guid.NewGuid().ToString("N");
        var clientKey = RandomValue();
        var key = new ApiKey(userId, "key-" + suffix, null, encryption.Encrypt(clientKey), encryption.ComputeHash(clientKey));
        switch (contract.KeyState)
        {
            case "active": break;
            case "disabled": key.Disable(); break;
            case "expired": key.UpdateExpiration(DateTime.UtcNow.AddDays(-1)); break;
            default: throw new InvalidOperationException("Unknown API key state.");
        }
        var group = new ProviderGroup("group-" + suffix, null,
            enableStickySession: contract.Concurrency?.Sticky ?? false, rateMultiplier: contract.RateMultiplier);
        var (provider, auth) = contract.Protocol switch
        {
            "messages" => (Provider.Claude, AuthMethod.ApiKey),
            "messages-oauth" => (Provider.Claude, AuthMethod.OAuth),
            "chat" => (Provider.OpenAICompatible, AuthMethod.ApiKey),
            "responses" => (Provider.OpenAI, AuthMethod.ApiKey),
            "codex" => (Provider.OpenAI, AuthMethod.OAuth),
            "gemini" => (Provider.Gemini, AuthMethod.ApiKey),
            "gemini-internal" => (Provider.Gemini, AuthMethod.OAuth),
            "antigravity" => (Provider.Antigravity, AuthMethod.OAuth),
            _ => throw new InvalidOperationException("Unknown contract protocol.")
        };
        // 用独立上下文准备数据，避免为测试账号触发后台同步。
        db.AddRange(group, key, new ApiKeyProviderGroupBinding(key.Id, 1, group.Id));
        var count = contract.Upstream.Select(x => x.Account).DefaultIfEmpty(1).Max();
        var accountIds = new Guid[count];
        var credentials = new string[count];
        for (var i = 0; i < count; i++)
        {
            credentials[i] = RandomValue();
            var origin = _upstream.Register(plan, credentials[i], i == 0 && contract.RefusePrimaryConnection, sharedOrigin);
            var account = new AccountToken(provider, auth, $"account-{i + 1}-{suffix}", contract.Concurrency?.Limit ?? 10,
                priority: i + 1, accessToken: credentials[i], expiresIn: 3600, baseUrl: origin,
                modelWhites: [contract.AccountModel], modelMapping: contract.ModelMapping,
                extraProperties: new() { ["project_id"] = "project-demo" },
                isCheckStreamHealth: contract.CheckStreamHealth);
            accountIds[i] = account.Id;
            db.AddRange(account, new ProviderGroupAccountRelation(group.Id, account.Id));
        }
        await db.SaveChangesAsync();
        return new Scenario(key.Id, accountIds, clientKey, credentials, plan);
    }

    private sealed class RelayFactory(string database, string redis, FakeUpstream upstream, string keys)
        : WebApplicationFactory<ProxyModelsController>
    {
        protected override IHost CreateHost(IHostBuilder builder)
        {
            // 在应用注册数据库和缓存之前提供隔离配置。使用真实迁移、认证、调度和用量队列。
            builder.ConfigureHostConfiguration(config => config.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectionStrings:Default"] = database,
                ["ConnectionStrings:Redis"] = redis,
                ["DataProtection:KeysPath"] = keys,
                ["OTEL_SDK_DISABLED"] = "true",
                ["DefaultAdmin:Username"] = "admin",
                ["Leistd:Security:VerificationCodes:Key"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
                ["DefaultAdmin:Password"] = "Aa!" + RandomValue()[..24] + "1",
                ["Encryption:Key"] = RandomValue(),
                ["Encryption:PreviousKey"] = "",
                ["Encryption:IncludeFallbackKey"] = "false",
                ["ModelPricing:RemoteUrl"] = "",
                ["ModelPricing:LocalPath"] = Path.Combine(Contract.Root, "prices.json"),
                ["UsageLogging:IsBodyLoggingEnabled"] = "false",
                ["OAuth:UseDevelopmentCertificates"] = "true"
            }));
            return new ApplicationHost(base.CreateHost(builder));
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment("Testing");
            builder.UseSetting("ConnectionStrings:Default", database);
            builder.UseSetting("ConnectionStrings:Redis", redis);
            builder.UseSetting("DataProtection:KeysPath", keys);
            builder.UseSetting("OAuth:UseDevelopmentCertificates", "true");
            builder.ConfigureServices(services =>
            {
                // 周期配额刷新随机在启动后 30 秒内运行。隔离计费脚本，另由用例显式触发同一刷新服务。
                services.PostConfigure<BackgroundJobOptions>(options => options.DisabledJobs.Add("relay.accounts.quota"));
                services.RemoveAll<ILoggerFactory>();
                services.AddSingleton<ILoggerFactory>(NullLoggerFactory.Instance);
                services.PostConfigureAll<HttpClientFactoryOptions>(options =>
                    options.HttpMessageHandlerBuilderActions.Add(http =>
                    {
                        if (http.PrimaryHandler is SocketsHttpHandler sockets)
                        {
                            sockets.AllowAutoRedirect = false;
                            sockets.UseProxy = false;
                        }
                        else if (http.PrimaryHandler is HttpClientHandler handler)
                        {
                            handler.AllowAutoRedirect = false;
                            handler.UseProxy = false;
                        }
                        http.AdditionalHandlers.Insert(0, new LocalOnlyHandler(upstream));
                    }));
            });
        }
    }

    // 入口的 app.Run() 已负责停止和释放宿主。让工厂通知它退出，避免并发执行两次 StopAsync。
    private sealed class ApplicationHost : IHost
    {
        private readonly IHost _host;
        private readonly IHostApplicationLifetime _lifetime;
        private readonly TaskCompletionSource _stopped = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly CancellationTokenRegistration _registration;

        public ApplicationHost(IHost host)
        {
            _host = host;
            _lifetime = host.Services.GetRequiredService<IHostApplicationLifetime>();
            _registration = _lifetime.ApplicationStopped.Register(() => _stopped.TrySetResult());
        }

        public IServiceProvider Services => _host.Services;
        public Task StartAsync(CancellationToken cancellationToken) => _host.StartAsync(cancellationToken);

        public async Task StopAsync(CancellationToken cancellationToken)
        {
            _lifetime.StopApplication();
            await _stopped.Task.WaitAsync(TimeSpan.FromSeconds(45), cancellationToken);
        }

        public void Dispose() => _registration.Dispose();
    }

    // 用例的客户端只访问测试应用，基线的直连对照只访问假上游。
    private sealed class ContractClientHandler(Uri relay, Uri upstream, HttpMessageHandler inner)
        : DelegatingHandler(inner)
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var uri = request.RequestUri!;
            if (!uri.IsLoopback || uri.Scheme != Uri.UriSchemeHttp ||
                (uri.Authority != relay.Authority && uri.Authority != upstream.Authority))
                throw new InvalidOperationException("Contract client blocked outside loopback test endpoints.");
            return base.SendAsync(request, ct);
        }
    }

    // 仅允许请求测试的回环端口，避免凭据刷新、备用域名或定价更新访问外部网络。
    private sealed class LocalOnlyHandler(FakeUpstream upstream) : DelegatingHandler
    {
        private readonly Guid _pipeline = Guid.NewGuid();

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var plan = upstream.RequireLocalEndpoint(request);
            plan?.Connections.Enqueue((request.RequestUri!.Port, _pipeline));
            try
            {
                var response = await base.SendAsync(request, ct);
                plan?.Transport.Enqueue($"HTTP {(int)response.StatusCode}");
                return response;
            }
            catch (Exception error)
            {
                // 仅允许异常类型和枚举值，不能输出 Uri、头、消息或异常栈上的业务参数。
                var reason = error is HttpRequestException http ? http.HttpRequestError.ToString() : error.GetType().Name;
                var detail = error.GetBaseException() is System.Net.Sockets.SocketException socket
                    ? socket.SocketErrorCode.ToString() : error.GetBaseException().GetType().Name;
                plan?.Transport.Enqueue($"{reason}/{detail}");
                throw;
            }
        }
    }
}

public sealed class RedisRelayFixture : RelayFixture
{
    internal const string RedisPort = "AIRELAY_TEST_REDIS_PORT";
    protected override string RedisConnection => $"127.0.0.1:{int.Parse(Environment.GetEnvironmentVariable(RedisPort)!)}";
}

internal sealed class Scenario(Guid keyId, Guid[] accountIds, string clientKey, string[] credentials, ExchangePlan plan)
{
    private readonly string _invalid = RelayFixture.RandomValue();
    public Guid KeyId => keyId;
    public IReadOnlyList<Guid> AccountIds => accountIds;
    public Guid AccountId(int account = 1) => accountIds[account - 1];
    public ExchangePlan Plan => plan;
    public bool ContainsClientKey(string? text) =>
        text != null && (text.Contains(clientKey, StringComparison.Ordinal) || text.Contains(_invalid, StringComparison.Ordinal));
    public string Expand(string value, int account = 1) =>
        value.Replace("$client", clientKey).Replace("$account", credentials[account - 1]).Replace("$invalid", _invalid);
}
