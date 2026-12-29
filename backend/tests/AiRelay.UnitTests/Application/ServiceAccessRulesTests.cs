using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.OpenApplications;
using AiRelay.Application.OpenApplications.Errors;
using Leistd.ExceptionHandling;

namespace AiRelay.UnitTests.Application;

/// <summary>机器客户端与服务 API 的规则矩阵：client_id、合作方限制、交换目标、内置只读、停用差量与权限落盘往返。</summary>
public sealed class ServiceAccessRulesTests
{
    private static readonly ServiceApi Orders = Api("orders.read", "https://orders.internal", exchangeTarget: true);
    private static readonly ServiceApi Billing = Api("billing.read", "billing-api", exchangeTarget: false);
    private static readonly ServiceApi Public = Api("public.read", "public-api", external: true);
    private static readonly ServiceApi Retired = Api("retired.read", "retired-api", exchangeTarget: true, disabled: true);
    private static readonly IReadOnlyList<ServiceApi> Apis = [Orders, Billing, Public, Retired];

    [Theory]
    [InlineData("orders-worker", "internal", null)]
    [InlineData("orders-service", "internal", null)]
    [InlineData("orders-service", "partner", ServiceClientErrorCodes.ClientIdReserved)]
    [InlineData("Orders", "internal", ServiceClientErrorCodes.ClientIdInvalid)]
    [InlineData("a", "internal", ServiceClientErrorCodes.ClientIdInvalid)]
    [InlineData("-orders", "partner", ServiceClientErrorCodes.ClientIdInvalid)]
    public void Client_ids_follow_the_format_and_the_reserved_suffix(string clientId, string kind, string? error) =>
        AssertRule(() => ServiceClientDirectory.ValidateClientId(clientId, kind), error);

    [Theory]
    [InlineData("internal", new[] { "orders.read", "public.read" }, false, new string[0], null)]
    [InlineData("internal", new[] { "openid" }, false, new string[0], ServiceClientErrorCodes.ScopeUnsupported)]
    [InlineData("partner", new[] { "public.read" }, false, new string[0], null)]
    [InlineData("partner", new[] { "orders.read" }, false, new string[0], ServiceClientErrorCodes.PartnerScopeNotExternal)]
    [InlineData("partner", new[] { "public.read" }, true, new string[0], ServiceClientErrorCodes.PartnerExchangeNotAllowed)]
    [InlineData("internal", new[] { "orders.read" }, true, new[] { "orders.read" }, null)]
    [InlineData("internal", new[] { "public.read" }, true, new[] { "orders.read" }, ServiceClientErrorCodes.ExchangeTargetInvalid)]
    [InlineData("internal", new[] { "billing.read" }, true, new[] { "billing.read" }, ServiceClientErrorCodes.ExchangeTargetInvalid)]
    [InlineData("internal", new[] { "retired.read" }, false, new string[0], ServiceApiErrorCodes.Disabled)]
    public void New_grants_follow_the_combination_rules(string kind, string[] scopes, bool exchange, string[] targets, string? error) =>
        AssertRule(() => ServiceClientDirectory.Validate(kind, Grants(scopes, exchange, targets), previous: null, Apis), error);

    // 整体更新：原本就有的停用项与不再可作交换目标的目标原样保留，新增的才判
    [Fact]
    public void Grants_held_before_are_kept_even_if_the_api_changed_since()
    {
        var held = Grants(["retired.read", "billing.read"], exchange: true, ["retired.read", "billing.read"]);

        ServiceClientDirectory.Validate("internal", held, held, Apis);
        AssertRule(() => ServiceClientDirectory.Validate("internal",
            Grants(["retired.read"], exchange: false, []), Grants([], exchange: false, []), Apis), ServiceApiErrorCodes.Disabled);
    }

    // 已授予 scope、新增为交换目标、该 API 既停用又不再可作目标：停用先判，答 ServiceApi:Disabled
    [Fact]
    public void A_newly_added_disabled_exchange_target_reports_disabled_first()
    {
        var retiredNoTarget = Api("retired2.read", "retired2-api", exchangeTarget: false, disabled: true);
        ServiceApi[] apis = [.. Apis, retiredNoTarget];
        var previous = Grants(["retired2.read"], exchange: false, []);

        AssertRule(() => ServiceClientDirectory.Validate("internal",
            Grants(["retired2.read"], exchange: true, ["retired2.read"]), previous, apis), ServiceApiErrorCodes.Disabled);
    }

    [Fact]
    public void The_disabled_rule_only_rejects_newly_added_names()
    {
        ServiceApiRules.EnsureNotNewlyDisabled(["retired.read", "orders.read"], ["retired.read"], Apis);
        AssertRule(() => ServiceApiRules.EnsureNotNewlyDisabled(["retired.read"], [], Apis), ServiceApiErrorCodes.Disabled);
    }

    [Theory]
    [InlineData("orders.read", "https://orders.internal", null)]
    [InlineData("orders/read", "orders-api", ServiceApiErrorCodes.NameInvalid)]
    [InlineData("orders read", "orders-api", ServiceApiErrorCodes.NameInvalid)]
    [InlineData("openid", "openid-api", ServiceApiErrorCodes.NameTaken)]
    [InlineData("orders.read", "orders api", ServiceApiErrorCodes.AudienceInvalid)]
    public void New_service_apis_need_a_valid_name_and_audience(string name, string audience, string? error) =>
        AssertRule(() => ServiceApiRules.ValidateNew(name, audience), error);

    [Fact]
    public void The_built_in_api_is_read_only()
    {
        ServiceApiRules.EnsureEditable(Orders);
        AssertRule(() => ServiceApiRules.EnsureEditable(Orders with { BuiltIn = true }), ServiceApiErrorCodes.BuiltInReadOnly);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public void Grants_round_trip_through_the_permission_strings(bool clientCredentials, bool exchange)
    {
        var grants = ServiceClientDirectory.Normalize(new ServiceClientGrants(
            ["orders.read", "public.read"], clientCredentials, exchange, ["orders.read"]));
        var permissions = new HashSet<string>(StringComparer.Ordinal) { "gt:refresh_token" };

        ServiceClientDirectory.Write(permissions, grants, Apis);

        Assert.DoesNotContain("gt:refresh_token", permissions);
        Assert.Contains("ept:token", permissions);
        Assert.Equal(clientCredentials, permissions.Contains("gt:client_credentials"));
        Assert.Equal(exchange, permissions.Contains("aud:https://orders.internal"));
        var read = ServiceClientDirectory.Read(permissions, Apis);
        Assert.Equal(grants.Scopes, read.Scopes);
        Assert.Equal(grants.ClientCredentials, read.ClientCredentials);
        Assert.Equal(grants.TokenExchange, read.TokenExchange);
        Assert.Equal(grants.ExchangeTargets, read.ExchangeTargets);
    }

    [Fact]
    public void Turning_exchange_off_clears_the_targets()
    {
        var grants = ServiceClientDirectory.Normalize(new ServiceClientGrants(["orders.read"], true, false, ["orders.read"]));
        Assert.Empty(grants.ExchangeTargets);
    }

    private static ServiceClientGrants Grants(string[] scopes, bool exchange, string[] targets) =>
        ServiceClientDirectory.Normalize(new ServiceClientGrants(scopes, ClientCredentials: true, exchange, targets));

    private static ServiceApi Api(string name, string audience, bool exchangeTarget = false, bool external = false, bool disabled = false) =>
        new(name, audience, null, "owner-service", exchangeTarget, external, disabled, BuiltIn: false);

    private static void AssertRule(Action rule, string? error)
    {
        if (error is null)
        {
            rule();
            return;
        }

        Assert.Equal(error, Assert.Throws<BusinessException>(rule).Code);
    }
}
