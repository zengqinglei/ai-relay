using AiRelay.Application.Auth.OAuth;
using AiRelay.Api.Options;
using AiRelay.Application.Auth.Options;
using AiRelay.Infrastructure.Persistence;
using Leistd.BackgroundJobs;
using Leistd.BackgroundJobs.Recurring;
using Leistd.Security.OpenIddict.Server;
using Leistd.Security.OpenIddict.Server.Pruning;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.AspNetCore.Authentication;
using Leistd.Security.AspNetCore.StepUp;
using Leistd.Security.Claims;
using Microsoft.Extensions.Options;
using OpenIddict.Abstractions;
using OpenIddict.Server;
using static OpenIddict.Server.AspNetCore.OpenIddictServerAspNetCoreHandlerFilters;
using static OpenIddict.Server.AspNetCore.OpenIddictServerAspNetCoreHandlers;

namespace AiRelay.Api.Auth.OpenIddict;

/// <summary>授权服务器（OpenIddict Server）与本地令牌校验的注册入口。</summary>
public static class OpenIddictServerExtensions
{
    /// <summary>注册 OAuth 选项、退出确认所需的防伪与交互凭据，以及 OpenIddict 的存储、签发端与本地校验。</summary>
    public static WebApplicationBuilder AddAiRelayOpenIddictServer(this WebApplicationBuilder builder)
    {
        builder.Services.AddTransient<IClaimsTransformation, MachineClaimsTransformation>();
        builder.Services.TryAddEnumerable(ServiceDescriptor.Singleton<IValidateOptions<OAuthServerOptions>, OAuthServerOptionsValidator>());
        builder.Services.AddOptions<OAuthServerOptions>()
            .Bind(builder.Configuration.GetSection(OAuthServerOptions.SectionName))
            .ValidateOnStart();
        // 退出确认是本源表单 POST，用官方防伪令牌校验；Cookie 规则与会话 Cookie 一致（部署环境 __Host- 前缀、仅 HTTPS）
        builder.Services.AddAntiforgery(options =>
        {
            var isDevelopmentEnvironment = builder.Environment.IsDevelopment();
            options.Cookie.Name = isDevelopmentEnvironment ? "AiRelay.Antiforgery" : "__Host-AiRelay.Antiforgery";
            options.Cookie.Path = "/";
            options.Cookie.SecurePolicy = isDevelopmentEnvironment ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
        });
        builder.Services.TryAddSingleton<ConnectInteractionProtector>();
        // 多因素的 acr 值：签发方与资源服务都用框架默认 acr（StepUpOptions.Acr），不经配置
        builder.Services.AddOptions<StepUpOptions>();

        // 组合期读取并校验：下面 AddServer 的回调要到首次解析 OpenIddict 选项时才执行，那时才报错已经晚了。
        // 默认必须显式提供证书：开发证书生成在运行用户的证书存储里、每台机器各一份，多副本互不认，
        // 重建容器后已签发的令牌全部失效，只适合本机开发（由 appsettings.Development.json 打开）。
        var oauthOpts = builder.Configuration.GetSection(OAuthServerOptions.SectionName).Get<OAuthServerOptions>() ?? new OAuthServerOptions();
        // 与启动期校验同一个验证器：这里更早，是因为下面组合 OpenIddict 时就要加载证书
        if (new OAuthServerOptionsValidator().Validate(null, oauthOpts) is { Failed: true } oauthValidation)
            throw new OptionsValidationException(OAuthServerOptions.SectionName, typeof(OAuthServerOptions), oauthValidation.Failures);
        // 证书在组合期逐张加载：路径缺失、文件损坏或口令错误时报出带下标的键名，而不是首个请求时的笼统异常
        var signingCertificates = oauthOpts.UseDevelopmentCertificates ? []
            : OAuthCertificateLoader.Load(oauthOpts.SigningCertificates, "OAuth:SigningCertificates");
        var encryptionCertificates = oauthOpts.UseDevelopmentCertificates ? []
            : OAuthCertificateLoader.Load(oauthOpts.EncryptionCertificates, "OAuth:EncryptionCertificates");

        var resources = builder.Configuration.GetSection(OAuthResourceOptions.SectionName).Get<OAuthResourceOptions>() ?? new OAuthResourceOptions();
        if (new OAuthResourceOptionsValidator().Validate(null, resources) is { Failed: true } resourceValidation)
            throw new OptionsValidationException(OAuthResourceOptions.SectionName, typeof(OAuthResourceOptions), resourceValidation.Failures);
        // 静态登记只含固定定义（标准 scope 与内置 API）：服务 API 登记在 scope 表里，OpenIddict 校验 scope 时回查该表，
        // discovery 的 scopes_supported 因此也只公布固定定义
        var fixedScopes = OAuthScopes.Fixed(resources);

        builder.Services.AddOpenIddict()
            .AddCore(options =>
            {
                options.UseEntityFrameworkCore()
                    .UseDbContext<OpenIddictDbContext>();
            })
            .AddServer(options =>
            {
                options.SetAuthorizationEndpointUris("/connect/authorize")
                    .SetTokenEndpointUris("/connect/token")
                    .SetUserInfoEndpointUris("/connect/userinfo")
                    .SetEndSessionEndpointUris("/connect/logout");
                options.SetAccessTokenLifetime(oauthOpts.AccessTokenLifetime);

                if (!string.IsNullOrWhiteSpace(oauthOpts.Issuer))
                {
                    options.SetIssuer(new Uri(oauthOpts.Issuer));
                }

                options.AllowAuthorizationCodeFlow()
                    .RequireProofKeyForCodeExchange();
                // 授权与退出请求先存为 request token（控制库）再以 request_uri 重入：依赖方可以跨站 POST 发起，
                // 重入是顶层 GET，Lax 会话 Cookie 随之送达；id_token_hint 也不再留在浏览器地址里。
                options.EnableAuthorizationRequestCaching()
                    .EnableEndSessionRequestCaching();
                options.AllowRefreshTokenFlow();
                options.AddEventHandler<OpenIddictServerEvents.ProcessSignInContext>(handler => handler
                    .SetOrder(OpenIddictServerHandlers.PrepareRefreshTokenPrincipal.Descriptor.Order + 1)
                    .UseInlineHandler(context =>
                    {
                        // 官方处理器已准备刷新令牌主体，在生成令牌前写入服务端会话的绝对截止。
                        if (context.RefreshTokenPrincipal is { } refreshToken &&
                            context.Principal?.GetClaim(CustomClaimTypes.SessionId) is not null &&
                            context.Principal.GetExpirationDate() is { } expiresAt)
                            refreshToken.SetExpirationDate(expiresAt);

                        return ValueTask.CompletedTask;
                    }));
                options.AllowClientCredentialsFlow();
                options.AllowTokenExchangeFlow();
                options.Configure(server =>
                {
                    // 与依赖方的 RemoteAuthenticationTimeout 保持一致，为改密码、绑定 MFA 等登录步骤留出时间。
                    server.RequestTokenLifetime = TimeSpan.FromHours(1);
                    server.SubjectTokenTypes.Clear();
                    server.SubjectTokenTypes.Add(OpenIddictConstants.TokenTypeIdentifiers.AccessToken);
                    server.ActorTokenTypes.Clear();
                    server.RequestedTokenTypes.Clear();
                    server.RequestedTokenTypes.Add(OpenIddictConstants.TokenTypeIdentifiers.AccessToken);
                });
                options.RemoveEventHandler(OpenIddictServerHandlers.Exchange.ValidateAuthorizedParty.Descriptor);
                // 官方处理器只拿请求的 audience 与静态登记的受众比对，会把库里登记的服务 API 提前拒掉。
                // 未登记或未授予的受众、目标是否可作交换目标、是否停用都由令牌端点按客户端 aud: 权限与目录判定
                options.RemoveEventHandler(OpenIddictServerHandlers.Exchange.ValidateAudiences.Descriptor);
                options.AddEventHandler<OpenIddictServerEvents.ValidateTokenRequestContext>(handler =>
                    handler.UseScopedHandler<ResourceOwnerAuthorizedPartyHandler>()
                        .SetOrder(OpenIddictServerHandlers.Exchange.ValidateAuthorizedParty.Descriptor.Order));
                // 常规交换未授予或未登记的受众由令牌端点答 invalid_target，其余请求仍由官方处理器检查 aud: 权限
                options.RemoveEventHandler(OpenIddictServerHandlers.Exchange.ValidateAudiencePermissions.Descriptor);
                options.AddEventHandler<OpenIddictServerEvents.ValidateTokenRequestContext>(handler =>
                    handler.UseScopedHandler<ExchangeAudiencePermissionsHandler>()
                        .AddFilter<OpenIddictServerHandlerFilters.RequireClientIdParameter>()
                        .AddFilter<OpenIddictServerHandlerFilters.RequireDegradedModeDisabled>()
                        .AddFilter<OpenIddictServerHandlerFilters.RequireAudiencePermissionsEnabled>()
                        .SetOrder(OpenIddictServerHandlers.Exchange.ValidateAudiencePermissions.Descriptor.Order));
                options.RegisterAudiences(fixedScopes.SelectMany(scope => scope.Resources).Distinct().ToArray());

                // 跨服务用签名 JWT：资源服务经 discovery/JWKS 验签，无需分发解密密钥；claim 对持有者可读（见 auth.md 用户认证小节）。
                options.DisableAccessTokenEncryption();

                options.RegisterScopes(fixedScopes.Select(scope => scope.Name).ToArray());

                if (oauthOpts.UseDevelopmentCertificates)
                {
                    options.AddDevelopmentEncryptionCertificate()
                        .AddDevelopmentSigningCertificate();
                }
                else
                {
                    // 全部登记：重叠轮换期间新旧证书同时发布进 JWKS，旧证书签发或加密的令牌仍可验证、解密
                    foreach (var certificate in encryptionCertificates) options.AddEncryptionCertificate(certificate);
                    foreach (var certificate in signingCertificates) options.AddSigningCertificate(certificate);
                }

                var aspNetCore = options.UseAspNetCore()
                    .EnableAuthorizationEndpointPassthrough()
                    .EnableTokenEndpointPassthrough()
                    .EnableUserInfoEndpointPassthrough()
                    .EnableEndSessionEndpointPassthrough();
                AddRequestTokenErrorPassthrough<OpenIddictServerEvents.ApplyAuthorizationResponseContext>(options);
                AddRequestTokenErrorPassthrough<OpenIddictServerEvents.ApplyEndSessionResponseContext>(options);
                if (oauthOpts.DisableHttpsRequirement)
                {
                    aspNetCore.DisableTransportSecurityRequirement();
                }
            })
            .AddValidation(options =>
            {
                options.UseLocalServer();
                // 只接受签给本服务 API 的令牌：签给下游 API 的令牌（受众是那个 API）不能用来调用这里
                options.AddAudiences(resources.Resource);

                // 每个请求按令牌记录确认令牌未被撤销：停用、删除账号时撤销的令牌立即失效，
                // 在认证阶段就以 invalid_token 拒绝。API 与授权服务器同库部署，这次查库替代了逐请求查用户
                options.EnableTokenEntryValidation();

                // 普通 API 只接受 Bearer 头，避免令牌进入 URL 和访问日志。
                options.UseAspNetCore()
                       .DisableAccessTokenExtractionFromQueryString()
                       .DisableAccessTokenExtractionFromBodyForm();
            });

        builder.Services.AddTokenExchangeExpirationLimit();
        builder.Services.AddOpenIddictPruning();
        builder.Services.AddRecurringJob<OpenIddictPruningJob>(OpenIddictPruningJob.Name,
            RecurringJobSchedule.DailyAt(new TimeOnly(3, 30)), RecurringJobScope.Cluster);

        return builder;
    }

    private static void AddRequestTokenErrorPassthrough<TContext>(OpenIddictServerBuilder options)
        where TContext : OpenIddictServerEvents.BaseRequestContext
    {
        const string redeemedTokenErrorUri = "https://documentation.openiddict.com/errors/ID2013";
        const string expiredTokenErrorUri = "https://documentation.openiddict.com/errors/ID2019";

        // 先让官方处理器完成合法回调。仅把失效的请求令牌交给控制器，其余本地错误继续由官方处理器输出。
        options.AddEventHandler<TContext>(handler => handler
            .AddFilter<RequireHttpRequest>()
            .SetOrder(ProcessStatusCodePagesErrorResponse<TContext>.Descriptor.Order - 500)
            .UseInlineHandler(context =>
            {
                if (context.Transaction.Response is { Error: OpenIddictConstants.Errors.InvalidToken, ErrorUri: redeemedTokenErrorUri or expiredTokenErrorUri }
                    && context.Transaction.Request?.RequestUri?.StartsWith(OpenIddictConstants.RequestUris.Prefixes.Generic, StringComparison.OrdinalIgnoreCase) == true)
                    context.SkipRequest();

                return ValueTask.CompletedTask;
            }));
    }
}
