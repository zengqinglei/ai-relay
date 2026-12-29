namespace AiRelay.Application.Settings.Validators;

/// <summary>出站基地址的写法，遥测导出与服务连接的地址共用这一条。</summary>
/// <remarks>
/// 绝对 http/https 地址，不带查询串与片段：使用方在基地址后追加相对路径（遥测追加 <c>/v1/{signal}</c>，
/// 服务客户端补 <c>/</c> 后解析相对路径），带查询串的基址会丢掉路径前缀。不带 userinfo：地址会出现在日志与界面上，凭据另有去处。
/// </remarks>
internal static class HttpBaseAddress
{
    public static bool IsValid(string? value)
        => Uri.TryCreate(value, UriKind.Absolute, out var uri)
            && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps)
            && string.IsNullOrEmpty(uri.UserInfo)
            && string.IsNullOrEmpty(uri.Query) && string.IsNullOrEmpty(uri.Fragment);
}
