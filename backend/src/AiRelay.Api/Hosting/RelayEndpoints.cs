using AiRelay.Api.Auth.Proxy;
using AiRelay.Domain.Shared.Security.Aes.Options;
using AiRelay.Api.Auth.Authorization;
using AiRelay.Application.Shared;
using Leistd.Security.Users;
using AiRelay.Application.ApiKeys.Options;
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
        services.AddOptions<EncryptionOptions>()
            .Validate(settings => settings.IsKeyFormatValid() && !settings.UsesDefaultKey(null),
                "Provide a unique 32-byte Encryption:Key or ENCRYPTION_KEY.")
            .ValidateOnStart();
        services.AddOptions<DefaultProviderModelsOptions>().BindConfiguration(DefaultProviderModelsOptions.SectionName);
        services.PostConfigure<ModelPricingOptions>(options =>
        {
            if (string.IsNullOrWhiteSpace(options.LocalPath))
                options.LocalPath = Path.Combine(builder.Environment.ContentRootPath, "model_pricing.json");
        });
        services.AddScoped(provider =>
        {
            var http = provider.GetRequiredService<IHttpContextAccessor>().HttpContext;
            var platform = http?.GetEndpoint()?.Metadata.GetMetadata<PlatformRelayAttribute>() != null;
            return new RelayDataScope(provider.GetRequiredService<ICurrentUser>(), platform);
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
        // 旧客户端可能将方法拼在冒号后。仅斜杠子路径支持转发，保留原 405。
        app.MapPost("/v1internal:{method}", () => Results.StatusCode(StatusCodes.Status405MethodNotAllowed))
            .AllowAnonymous();
        foreach (var (profile, definition) in RouteProfileRegistry.Profiles)
        {
            app.Map($"{definition.PathPrefix}/{{**catch-all}}", (HttpContext context) =>
                    context.RequestServices.GetRequiredService<SmartReverseProxyMiddleware>().InvokeAsync(context))
                .WithMetadata(new PlatformMetadata(profile))
                .RequireAuthorization(AuthorizationPolicies.AiProxyPolicy);
        }
    }
}
