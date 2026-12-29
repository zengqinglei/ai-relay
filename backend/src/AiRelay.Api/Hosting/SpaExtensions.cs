using Microsoft.Net.Http.Headers;

namespace AiRelay.Api.Hosting;

/// <summary>SPA 的静态文件缓存、内容安全策略与静态回退。</summary>
/// <remarks>
/// 只服务部署形态（前端构建产物放在 wwwroot，由本服务同源托管）。本机开发时浏览器访问前端开发服务器，
/// 由它按 proxy.conf.mjs 把 API 与 Hub 请求转发过来，本服务不托管前端。
/// </remarks>
public static class SpaExtensions
{
    private const string FingerprintedCacheControl = "public, max-age=31536000, immutable";
    private const string RevalidateCacheControl = "no-cache";

    /// <summary>前端外壳的内容安全策略。页面要引用站外脚本、样式、字体或接口时，在对应指令里加上来源。</summary>
    /// <remarks>
    /// <para>脚本只放行同源文件：index.html 不写内联脚本，构建关闭关键 CSS 内联（它会插入内联脚本）。
    /// 样式放行内联，Angular 在运行时插入组件样式。图片放行 https，外部登录带来的头像是提供方的地址。</para>
    /// <para>不限制表单提交目标：退出确认页提交到 /connect/logout 后跳回客户端，浏览器会对跳转后的地址执行
    /// form-action，限制为同源会拦下退出。</para>
    /// </remarks>
    private const string ContentSecurityPolicy =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        + "img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; "
        + "object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

    /// <summary>前端静态文件的托管选项：按文件是否带内容哈希设置 Cache-Control，前端外壳另带内容安全策略。</summary>
    /// <remarks>
    /// <para>不设 Cache-Control 时，浏览器按 Last-Modified 自行推算新鲜期，发版后会继续用旧的
    /// index.html 与词条文件，直到推算的期限过去。</para>
    /// <para>按目录约定判断，不按文件名猜哈希（Angular 的哈希长度与字符集并不固定）：
    /// 构建产物（根目录的 .js/.css 与 media/）在 outputHashing=all 下文件名随内容变化，缓存一年；
    /// index.html 与 public/ 下原样拷贝的文件（i18n/、images/、favicon 等）文件名不变，
    /// 用 no-cache 每次校验，未变化时只回 304。所以 public/ 根目录不要放 .js/.css。</para>
    /// </remarks>
    public static StaticFileOptions CreateSpaStaticFileOptions() => new()
    {
        OnPrepareResponse = context =>
        {
            var headers = context.Context.Response.Headers;
            headers[HeaderNames.CacheControl] = GetSpaCacheControl(context.Context.Request.Path, context.File.Name);
            if (IsSpaShell(context.File.Name))
            {
                headers[HeaderNames.ContentSecurityPolicy] = ContentSecurityPolicy;
            }
        }
    };

    private static string GetSpaCacheControl(PathString requestPath, string fileName)
    {
        if (IsSpaShell(fileName))
        {
            return RevalidateCacheControl;
        }

        return requestPath.StartsWithSegments("/media") || IsRootLevelBundle(requestPath)
            ? FingerprintedCacheControl
            : RevalidateCacheControl;
    }

    /// <summary>发出的是否为 index.html。SPA 回退时请求路径是前端路由，只能按文件名判断。</summary>
    private static bool IsSpaShell(string fileName) =>
        string.Equals(fileName, "index.html", StringComparison.OrdinalIgnoreCase);

    /// <summary>是否请求根目录下的 .js/.css，即带内容哈希的构建产物（目录约定见 <see cref="CreateSpaStaticFileOptions"/>）。</summary>
    private static bool IsRootLevelBundle(PathString requestPath)
    {
        var path = requestPath.Value ?? string.Empty;
        return path.LastIndexOf('/') == 0
            && (path.EndsWith(".js", StringComparison.OrdinalIgnoreCase)
                || path.EndsWith(".css", StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>根目录的 .js/.css 按请求协商 Brotli/Gzip；index.html、public/ 下的文件与 API 响应不经过压缩。</summary>
    /// <remarks>
    /// 这些文件可公开缓存一年，不协商编码的原文同样声明 <c>Vary: Accept-Encoding</c>：
    /// 否则缓存先存下原文，之后支持压缩的请求也会拿到它。
    /// </remarks>
    public static IApplicationBuilder UseAiRelaySpaCompression(this IApplicationBuilder app) =>
        app.UseWhen(
            context => IsRootLevelBundle(context.Request.Path),
            bundles => bundles
                .Use((context, next) =>
                {
                    context.Response.Headers.Append(HeaderNames.Vary, HeaderNames.AcceptEncoding);
                    return next(context);
                })
                .UseResponseCompression());

    /// <summary>
    /// 前端外壳的回落路由：排除服务端前缀（/api、/internal、/healthz 等），这些路径上的未知地址不落到前端外壳，
    /// 用错方法或媒体类型时由路由的拒绝端点答 405 / 415，不被回落吞掉。
    /// </summary>
    public static readonly string SpaFallbackPattern =
        "{*path:nonfile:regex(^(?!(" + string.Join('|', ServerPaths.All.Select(prefix => prefix.TrimStart('/').Replace(".", "[.]"))) + ")(/|$)))}";

    public static IEndpointRouteBuilder MapAiRelaySpaFallback(this WebApplication app)
    {
        // 兜底授权策略要求登录：前端外壳必须匿名可达
        app.MapFallbackToFile(SpaFallbackPattern, "index.html", CreateSpaStaticFileOptions()).AllowAnonymous();

        return app;
    }
}
