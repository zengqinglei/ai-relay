using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.OpenApplications;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OpenApplications.Errors;
using Leistd.ExceptionHandling;

namespace AiRelay.UnitTests.Application;

/// <summary>服务访问清单的整份校验与差异：新建、对齐（字段级）、多出项，声明状态语义与拒绝规则。</summary>
public sealed class ServiceAccessManifestPlanTests
{
    private const string BuiltIn = "project-api";

    private static readonly ServiceApi Orders = new("orders.read", "https://orders.internal", "Orders", "orders-service",
        ExchangeTarget: true, External: false, Disabled: false, BuiltIn: false);

    private static readonly ServiceApi Retired = new("retired.read", "retired-api", null, "orders-service",
        ExchangeTarget: false, External: true, Disabled: true, BuiltIn: false);

    [Fact]
    public void An_empty_environment_creates_everything_and_lists_nothing_extra()
    {
        var plan = Plan(Manifest(
            [Api("orders.read", "https://orders.internal", "orders-service"), Api("billing.read", "billing-api", "billing-service")],
            [Client("orders-service", ["billing.read"], exchangeTargets: ["billing.read"]), Client("billing-service", [BuiltIn])]),
            ServiceAccessSnapshot.Empty(BuiltIn));

        // 库里还没有内置行：列为待新建（由内置对齐创建，不进写入计划），清单仍能引用它
        Assert.Equal(
            [$"serviceApi:{BuiltIn}", "serviceApi:billing.read", "serviceApi:orders.read", "serviceClient:billing-service", "serviceClient:orders-service"],
            plan.Preview.Created.Select(Key));
        Assert.DoesNotContain(plan.CreateApis, api => api.Name == BuiltIn);
        Assert.Empty(plan.Preview.Aligned);
        Assert.Empty(plan.Preview.Extra);
        Assert.Equal(2, plan.CreateClients.Count);
        Assert.Contains(plan.Catalog, api => api is { Name: BuiltIn, BuiltIn: true });
    }

    [Fact]
    public void Only_changed_fields_are_aligned_and_undeclared_internal_items_are_extra()
    {
        var snapshot = Snapshot([Orders, Retired],
            new ServiceAccessClient("orders-service", "Orders", true, ServiceClientDirectory.InternalKind,
                ["ept:token", "scp:orders.read", "gt:client_credentials"]),
            new ServiceAccessClient("billing-service", null, true, ServiceClientDirectory.InternalKind, ["ept:token"]),
            new ServiceAccessClient("partner-a", null, true, ServiceClientDirectory.PartnerKind, ["ept:token", "scp:retired.read"]),
            new ServiceAccessClient("web-app", null, false, ServiceClientDirectory.InternalKind, ["ept:token"]));

        var unchanged = Plan(Manifest(
            [Api("orders.read", "https://orders.internal", "orders-service", displayName: "Orders")],
            [Client("orders-service", ["orders.read"], displayName: "Orders")]), snapshot);
        Assert.Empty(unchanged.Preview.Created);
        Assert.Empty(unchanged.Preview.Aligned);
        // 合作方与交互应用不在清单范围里，不算多出项
        Assert.Equal(["serviceApi:retired.read", "serviceClient:billing-service"], unchanged.Preview.Extra.Select(Key));

        var changed = Plan(Manifest(
            [Api("orders.read", "https://orders.internal", "billing-service", displayName: "Orders")],
            [Client("orders-service", ["orders.read", "retired.read"], displayName: "Orders")]), snapshot);
        var api = Assert.Single(changed.Preview.Aligned, item => item.Kind == "serviceApi");
        Assert.Equal(("ownerClientId", "orders-service", "billing-service"), Field(Assert.Single(api.Changes)));
        var client = Assert.Single(changed.Preview.Aligned, item => item.Kind == "serviceClient");
        // 声明状态：已停用的 API 也能如实授予
        Assert.Equal(("scopes", "orders.read", "orders.read, retired.read"), Field(Assert.Single(client.Changes)));
        Assert.Single(changed.UpdateApis);
        Assert.Single(changed.UpdateClients);
    }

    [Fact]
    public void A_legacy_mirrored_row_is_aligned_not_created()
    {
        var legacy = new ServiceApi("legacy.read", "legacy-api", "legacy.read", "legacy-api", true, false, false, false);
        var snapshot = new ServiceAccessSnapshot([BuiltInScopeAligner.BuiltIn(BuiltIn), legacy],
            new HashSet<string>(StringComparer.Ordinal) { legacy.Name }, []);

        var plan = Plan(Manifest([Api("legacy.read", "legacy-api", "legacy-api", displayName: "legacy.read")], []), snapshot);

        Assert.Empty(plan.Preview.Created);
        Assert.Equal("legacy.read", Assert.Single(plan.Preview.Aligned).Name);
        Assert.Single(plan.UpdateApis);
    }

    [Theory]
    [InlineData("version", ServiceAccessErrorCodes.VersionUnsupported)]
    [InlineData("standard-name", ServiceApiErrorCodes.NameTaken)]
    [InlineData("built-in-name", ServiceApiErrorCodes.BuiltInReadOnly)]
    [InlineData("slash-name", ServiceApiErrorCodes.NameInvalid)]
    [InlineData("duplicate-name", ServiceApiErrorCodes.NameTaken)]
    [InlineData("audience-taken", ServiceApiErrorCodes.AudienceTaken)]
    [InlineData("audience-changed", ServiceAccessErrorCodes.AudienceImmutable)]
    [InlineData("owner-unknown", ServiceApiErrorCodes.OwnerClientInvalid)]
    [InlineData("owner-partner", ServiceApiErrorCodes.OwnerIsPartner)]
    [InlineData("client-id-of-web-app", ServiceClientErrorCodes.ClientIdTaken)]
    [InlineData("client-id-of-partner", ServiceClientErrorCodes.ClientIdTaken)]
    [InlineData("unknown-scope", ServiceClientErrorCodes.ScopeUnsupported)]
    [InlineData("target-outside-scopes", ServiceClientErrorCodes.ExchangeTargetInvalid)]
    [InlineData("close-external-held-by-partner", ServiceApiErrorCodes.GrantedToPartner)]
    [InlineData("secret-outside-development", ServiceAccessErrorCodes.SecretNotAllowed)]
    public void Any_violation_rejects_the_whole_manifest_with_the_editing_error_code(string violation, string code)
    {
        var snapshot = Snapshot([Orders, Retired],
            new ServiceAccessClient("orders-service", null, true, ServiceClientDirectory.InternalKind, ["ept:token"]),
            new ServiceAccessClient("partner-a", null, true, ServiceClientDirectory.PartnerKind, ["ept:token", "scp:retired.read"]),
            new ServiceAccessClient("web-app", null, false, ServiceClientDirectory.InternalKind, ["ept:token"]));
        var valid = Api("new.read", "new-api", "orders-service");
        var manifest = violation switch
        {
            "version" => Manifest([valid], []) with { Version = 2 },
            "standard-name" => Manifest([valid with { Name = "openid" }], []),
            "built-in-name" => Manifest([valid with { Name = BuiltIn }], []),
            "slash-name" => Manifest([valid with { Name = "new/read" }], []),
            "duplicate-name" => Manifest([valid, valid with { Audience = "other-api" }], []),
            "audience-taken" => Manifest([valid with { Audience = "retired-api" }], []),
            "audience-changed" => Manifest([Api("orders.read", "https://changed.internal", "orders-service")], []),
            "owner-unknown" => Manifest([valid with { OwnerClientId = "nobody" }], []),
            "owner-partner" => Manifest([valid with { OwnerClientId = "partner-a" }], []),
            "client-id-of-web-app" => Manifest([], [Client("web-app", [])]),
            "client-id-of-partner" => Manifest([], [Client("partner-a", [])]),
            "unknown-scope" => Manifest([], [Client("new-service", ["missing.read"])]),
            "target-outside-scopes" => Manifest([], [Client("new-service", ["orders.read"], exchangeTargets: ["retired.read"])]),
            "close-external-held-by-partner" => Manifest([Api("retired.read", "retired-api", "orders-service") with { External = false }], []),
            "secret-outside-development" => Manifest([], [Client("new-service", []) with { Secret = "dev-secret" }]),
            _ => throw new ArgumentOutOfRangeException(nameof(violation))
        };

        var exception = Assert.Throws<BusinessException>(() => Plan(manifest, snapshot));
        Assert.Equal(code, exception.Code);
    }

    [Fact]
    public void A_development_secret_is_kept_for_new_clients_only()
    {
        var snapshot = Snapshot([Orders],
            new ServiceAccessClient("orders-service", null, true, ServiceClientDirectory.InternalKind, ["ept:token", "gt:client_credentials"]));

        var plan = ServiceAccessManifestApplier.Plan(Manifest([],
                [Client("orders-service", []) with { Secret = "kept" }, Client("new-service", []) with { Secret = "dev-secret" }]),
            snapshot, BuiltIn, allowSecrets: true);

        Assert.Equal("dev-secret", Assert.Single(plan.CreateClients).Secret);
        Assert.Empty(plan.UpdateClients);
    }

    private static ServiceAccessPlan Plan(ServiceAccessManifestDto manifest, ServiceAccessSnapshot snapshot) =>
        ServiceAccessManifestApplier.Plan(manifest, snapshot, BuiltIn, allowSecrets: false);

    private static ServiceAccessSnapshot Snapshot(IReadOnlyList<ServiceApi> apis, params ServiceAccessClient[] clients) =>
        new([BuiltInScopeAligner.BuiltIn(BuiltIn), .. apis], new HashSet<string>(StringComparer.Ordinal), clients);

    private static ServiceAccessManifestDto Manifest(List<ServiceAccessManifestApiDto> apis, List<ServiceAccessManifestClientDto> clients) =>
        new() { ServiceApis = apis, ServiceClients = clients };

    private static ServiceAccessManifestApiDto Api(string name, string audience, string owner, string? displayName = null) =>
        new() { Name = name, Audience = audience, OwnerClientId = owner, DisplayName = displayName, ExchangeTarget = true };

    private static ServiceAccessManifestClientDto Client(
        string clientId, List<string> scopes, List<string>? exchangeTargets = null, string? displayName = null) =>
        new()
        {
            ClientId = clientId, DisplayName = displayName, Scopes = scopes, ClientCredentials = true,
            TokenExchange = exchangeTargets is { Count: > 0 }, ExchangeTargets = exchangeTargets ?? []
        };

    private static string Key(ServiceAccessChangeOutputDto item) => $"{item.Kind}:{item.Name}";

    private static (string, string?, string?) Field(ServiceAccessFieldChangeOutputDto change) => (change.Field, change.Current, change.Desired);
}
