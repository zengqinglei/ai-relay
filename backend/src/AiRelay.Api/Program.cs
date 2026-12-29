
using AiRelay.Api;
using AiRelay.Api.Auth;
using AiRelay.Api.Auth.OpenIddict;
using AiRelay.Api.Configuration;
using AiRelay.Api.Hosting;
using AiRelay.Api.Localization;
using AiRelay.Api.Middlewares;
using AiRelay.Application;
using AiRelay.Application.Settings.Provider;
using AiRelay.Domain;
using AiRelay.Infrastructure;
using AiRelay.Infrastructure.Shared.Security.Aes;
using AiRelay.Infrastructure.Shared.OAuth.Google;
using Leistd.Authorization.AspNetCore;
using Leistd.Authorization.Options;
using Leistd.BackgroundJobs.InProcess;
using Leistd.DependencyInjection.DynamicProxy.Registration;
using Leistd.ExceptionHandling.AspNetCore;
using Leistd.Localization.AspNetCore;
using Leistd.MultiTenancy;
using Leistd.MultiTenancy.Context;
using Leistd.OperationRecords.AspNetCore;
using Leistd.Security.AspNetCore;
using Leistd.Settings.Hosting;
using Leistd.Settings.Options;
using Leistd.Tracing.AspNetCore;
using Microsoft.AspNetCore.Diagnostics.HealthChecks;

// 启动失败照常非零退出：宿主构建前的异常由运行时输出到标准错误，构建后由宿主日志记录
var builder = WebApplication.CreateBuilder(args);

// 原版 Compose 使用 Jwt:Issuer 占位值，直接换镜像时应先提示操作步骤，避免启动初始化。
if (builder.Environment.IsProduction() && !string.IsNullOrWhiteSpace(builder.Configuration["Jwt:Issuer"]) &&
    string.IsNullOrWhiteSpace(builder.Configuration["OAuth:Issuer"]))
{
    throw new InvalidOperationException(
        "Detected 1.x configuration. Restore the previous image and follow the --upgrade-v1 runbook before starting 2.0: " +
        "https://github.com/zengqinglei/ai-relay/blob/main/docs/operations/runbooks/relay-v2.md");
}

// 生产以外都校验作用域与构建期依赖：开发、集成测试宿主（Testing）、预发在启动时就暴露注册错误，
// 只有生产为启动耗时省掉这一步
var validateServiceProvider = !builder.Environment.IsProduction();
builder.Host.UseServiceProviderFactory(new DynamicProxyServiceRegistrationCallbackFactory(
    new ServiceProviderOptions
    {
        ValidateScopes = validateServiceProvider,
        ValidateOnBuild = validateServiceProvider
    }));

// 宿主级设置作为优先级最高的配置源（日志级别、发信参数、操作记录保留期，见 HostSettingBindings）：
// 设置里有值的项覆盖部署配置，消费方照常注入 IOptionsMonitor<T>。写入后本进程立即应用，
// 其它实例由周期任务跟上（Leistd:Settings:Hosting:RefreshInterval）。配置源在 Build 之后挂上（UseHostSettings）。
// 启动时读不到设置不阻断启动，就绪检查在首次成功应用前挡住流量
builder.Services.AddAiRelayHostSettings(builder.Configuration);
builder.Services.AddHealthChecks().AddHostSettings(tags: ["ready"]);

// 请求体沿用 Kestrel 默认上限（约 30 MB）：需要更大上传的端点用 [RequestSizeLimit] / [RequestFormLimits] 单独放宽
builder.AddAiRelayLogging();
builder.AddAiRelayTelemetry();

builder.Services.AddDomainServices();
builder.Services.AddInfrastructureServices(builder.Configuration);
builder.Services.AddApplicationServices();

builder.AddAiRelayOpenIddictServer();
builder.Services.AddAiRelayWebHost();

// 周期任务调度与进程内队列：组件登记的维护任务（操作记录归档、通知保留期、宿主级设置刷新）由它执行。
// 集群任务经分布式锁 + 完成水位保证多副本同一时段只跑一次（多副本部署须配置 Redis）
builder.Services.AddInProcessBackgroundJobs();

builder.Services.AddGlobalExceptionHandler(ApiExceptionMappings.Configure);
builder.Services.AddJsonLocalization(options =>
{
    options.SupportedCultures = [.. SettingConstant.Display.SupportedLanguages];
    options.ResourceAssemblies.Add(typeof(Program).Assembly);
    // 只有显式登记的强类型资源才路由到 JSON。
    options.JsonResourceTypes.Add(typeof(ApiResource));
});
// 设置页与权限树的显示名按 Setting:{名称}、SettingGroup:{分组} 与权限定义的显示名键查 ApiResource
builder.Services.Configure<SettingManagementOptions>(options => options.LocalizationResource = typeof(ApiResource));
builder.Services.Configure<PermissionManagementOptions>(options => options.LocalizationResource = typeof(ApiResource));
builder.Services.AddSecurity();

builder.Services.AddMultiTenancyCore();


builder.AddAiRelayAuthentication();
builder.Services.AddApiAuthorization();
builder.AddRelayEndpoints();
// 将权限定义作为 ASP.NET Core 授权策略解析。
builder.Services.AddPermissionAuthorization();

var app = builder.Build();
// 宿主级设置配置源要在构建之后挂上：构建期间追加的配置源（如测试宿主的覆盖）不能排在它后面
app.UseHostSettings();

// 缺 Redis 不阻止启动：单实例配 DataProtection:KeysPath 是合法部署，副本数又无从推断。
// 但分布式缓存随之回落到进程内存，多副本时各副本各一份、彼此看不见，只能靠这条告警在启动日志里发现。
// 分布式锁的回落由锁组件自己告警，这里不重复。
if (!app.Environment.IsDevelopment() && string.IsNullOrEmpty(app.Configuration.GetConnectionString("Redis")))
{
    const string cacheBackedState = "server-side session tickets, session revocation checks, two-factor challenges, captchas and email verification codes";
    app.Logger.LogWarning(
        "ConnectionStrings:Redis is not configured, so the distributed cache falls back to process memory: {CacheBackedState} " +
        "are kept per process. This is only valid for a single instance; configure ConnectionStrings:Redis before running more replicas.",
        cacheBackedState);
}

app.UseMiddleware<ForwardedHeaderDiagnosticsMiddleware>();
app.UseForwardedHeaders();
// 在所有读取当前区域性的中间件之前解析请求区域性。
app.UseJsonRequestLocalization();
app.UseAiRelaySpaCompression();
app.UseDefaultFiles();
app.UseStaticFiles(SpaExtensions.CreateSpaStaticFileOptions());

app.UseCorrelationId();
// 请求完成日志在关联标识的作用域之内、异常转换之外：记下的是最终状态码（开关与租户字段见 RequestLoggingInterceptor）
app.UseHttpLogging();
app.UseGlobalExceptionHandler();
// 框架只写状态码、不写响应体的失败（生产环境的请求体解析失败、415、未匹配路由、认证质询、限流）
// 经问题详情管道补上标准响应体与 traceId。只作用于 API、内部接口与探针前缀：SPA 页面与静态资源的 404 不改写成 JSON。
app.UseWhen(
    context => context.Request.Path.StartsWithSegments(ServerPaths.Api) ||
               context.Request.Path.StartsWithSegments(ServerPaths.Internal) ||
               context.Request.Path.StartsWithSegments(ServerPaths.Health),
    api => api.UseStatusCodePages());
app.MapHealthChecks("/healthz/live", new HealthCheckOptions
{
    Predicate = registration => registration.Tags.Contains("live")
}).AllowAnonymous().DisableHttpMetrics();
app.MapHealthChecks("/healthz/ready", new HealthCheckOptions
{
    Predicate = registration => registration.Tags.Contains("ready")
}).AllowAnonymous().DisableHttpMetrics();

app.UseRouting();
app.UseCors();

app.UseAuthentication();
// 浏览器会话靠 Cookie：跨源写请求与 Hub 握手只接受本源与登记的前端源
app.UseBrowserOriginProtection();
// 租户在认证后、授权前解析；未解析到租户表示宿主上下文。
app.UseMiddleware<HostPrincipalMiddleware>();
// 请求完成日志在租户作用域之外写出：这里记下本请求解析出的租户，由拦截器补进完成日志
app.Use((context, next) =>
{
    RequestLoggingInterceptor.CaptureTenant(context, context.RequestServices.GetRequiredService<ICurrentTenant>().Id);
    return next(context);
});
// 受限会话（租户要求两步验证而本人未启用）只放行完成设置所需的接口；受限与否由会话 Cookie 校验逐请求判定
app.UseMiddleware<TwoFactorSetupEnforcementMiddleware>();
app.UseAuthorization();
app.UseOperationFailureRecording();

app.MapControllers();
app.MapRelayEndpoints();
// 组件自带的端点（设置、权限、操作记录、通知、租户与租户连接），路由与原控制器一致
app.MapComponentEndpoints();
if (app.Environment.IsDevelopment())
{
    // 本机查看接口：/openapi/v1.json。其他环境不暴露接口清单
    app.MapOpenApi().AllowAnonymous();
}


app.MapAiRelaySpaFallback();

// API 只验证 schema；所有 DDL 由 DbMigrator 施加。
await app.VerifyDatabaseSchemaAsync();
await using (var scope = app.Services.CreateAsyncScope())
{
    await scope.ServiceProvider.GetRequiredService<ApiKeyEncryptionCheck>().CheckStartupAsync(app.Lifetime.ApplicationStopping);
    await scope.ServiceProvider.GetRequiredService<ProviderOAuthStartupCheck>().CheckAsync(app.Lifetime.ApplicationStopping);
}

app.Run();

// 向 WebApplicationFactory 集成测试公开顶层语句生成的入口类型。
public partial class Program
{
}
