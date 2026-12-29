using AiRelay.Api.Auth.Proxy;
using AiRelay.Api.Middlewares.SmartProxy;
using AiRelay.Api.Middlewares.SmartProxy.ErrorHandling;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.UsageRecords.Options;
using Microsoft.AspNetCore.Authentication;

namespace AiRelay.Api.Hosting;

internal static class RelayEndpoints
{
    public static void AddRelayEndpoints(this WebApplicationBuilder builder)
    {
        var services = builder.Services;
        services.PostConfigure<ModelPricingOptions>(options =>
        {
            if (string.IsNullOrWhiteSpace(options.LocalPath))
                options.LocalPath = Path.Combine(builder.Environment.ContentRootPath, "model_pricing.json");
        });
        services.AddAuthentication()
            .AddScheme<AuthenticationSchemeOptions, ApiKeyAuthenticationHandler>(AuthenticationSchemes.ApiKey, null);
        services.AddAuthorizationBuilder().AddPolicy(AuthorizationPolicies.AiProxyPolicy, policy =>
            policy.AddAuthenticationSchemes(AuthenticationSchemes.ApiKey).RequireAuthenticatedUser());
        services.AddScoped<ProxyErrorFormatterFactory>();
        services.AddScoped<IProxyErrorFormatter, GeminiProxyErrorFormatter>();
        services.AddScoped<IProxyErrorFormatter, OpenAIProxyErrorFormatter>();
        services.AddScoped<IProxyErrorFormatter, ClaudeProxyErrorFormatter>();
        services.AddScoped<SmartReverseProxyMiddleware>();
    }

    public static void MapRelayEndpoints(this WebApplication app)
    {
        app.MapHealthChecks("/api/health").AllowAnonymous();
        foreach (var (profile, definition) in RouteProfileRegistry.Profiles)
        {
            app.Map($"{definition.PathPrefix}/{{**catch-all}}", (HttpContext context) =>
                    context.RequestServices.GetRequiredService<SmartReverseProxyMiddleware>().InvokeAsync(context))
                .WithMetadata(new PlatformMetadata(profile))
                .RequireAuthorization(AuthorizationPolicies.AiProxyPolicy);
        }
    }
}
