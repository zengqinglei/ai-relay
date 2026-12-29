using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace AiRelay.IntegrationTests.ProxyContracts;

// 文件仅描述客户端请求、账号协议、上游交互和可观测结果。实现细节由宿主适配。
internal sealed class Contract
{
    public required string Id { get; init; }
    public required string Protocol { get; init; }
    public string? Note { get; init; }
    public string KeyState { get; init; } = "active";
    public string AccountModel { get; init; } = "relay-demo";
    public bool CheckStreamHealth { get; init; }
    public Dictionary<string, string>? ModelMapping { get; init; }
    public bool RefusePrimaryConnection { get; init; }
    public int Repetitions { get; init; } = 1;
    public Contract? FollowUp { get; init; }
    public bool ExpectHealthyAccounts { get; init; }
    public decimal RateMultiplier { get; init; } = 1m;
    public ConcurrencyCase? Concurrency { get; init; }
    public required ClientRequest Request { get; init; }
    public UpstreamExchange[] Upstream { get; init; } = [];
    public required ExpectedResult Expect { get; init; }

    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };

    public static string Root => Path.Combine(AppContext.BaseDirectory, "ProxyContracts");

    public static IEnumerable<Contract> Read(string suite) =>
        JsonSerializer.Deserialize<Contract[]>(File.ReadAllText(Path.Combine(Root, "Cases", suite + ".json")), Options)!;
}

internal sealed class ClientRequest
{
    public string Method { get; init; } = "POST";
    public required string Target { get; init; }
    public Dictionary<string, string> Headers { get; init; } = [];
    public JsonNode? Body { get; init; }
}

internal sealed record ConcurrencyCase(bool Redis, int Limit, bool Sticky, Contract Competitor);

internal sealed class UpstreamExchange
{
    public int Account { get; init; } = 1;
    public bool BackupEndpoint { get; init; }
    public required string Target { get; init; }
    public Dictionary<string, string> Headers { get; init; } = [];
    public string[] AbsentHeaders { get; init; } = [];
    public JsonNode? Body { get; init; }
    public bool MatchSubset { get; init; }
    public required Reply Reply { get; init; }
}

internal sealed class Reply
{
    public required int Status { get; init; }
    public required Dictionary<string, string> Headers { get; init; }
    public JsonNode? Body { get; init; }
    public string[] Chunks { get; init; } = [];
    public string End { get; init; } = "complete";
}

internal sealed class ExpectedResult
{
    public required int Status { get; init; }
    public required Dictionary<string, string> Headers { get; init; }
    public string[] AbsentHeaders { get; init; } = [];
    public JsonNode? Body { get; init; }
    public string[]? Chunks { get; init; }
    public JsonArray? DataEvents { get; init; }
    public ExpectedUsage? Usage { get; init; }
}

internal sealed class ExpectedUsage
{
    public required string Status { get; init; }
    public int? DownStatus { get; init; }
    public bool Streaming { get; init; }
    public required string Model { get; init; }
    public string? UpstreamModel { get; init; }
    public string? DownstreamTarget { get; init; }
    public ExpectedAttempt[]? Attempts { get; init; }
    public ExpectedBilling? Billing { get; init; }
}

internal sealed record ExpectedAttempt(int Account, int Status, string? State = null);

internal sealed record ExpectedBilling(
    int Input, int Output, int CacheRead, int CacheCreation, int Total, decimal BaseCost, decimal FinalCost);
