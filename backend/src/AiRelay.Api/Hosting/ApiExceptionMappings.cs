using AiRelay.Api.Hosting.ExceptionMappings;
using Leistd.ExceptionHandling.Options;

namespace AiRelay.Api.Hosting;

/// <summary>登记本项目业务模块的非默认 HTTP 状态。</summary>
/// <remarks>组件默认映射由其注册入口登记；宿主可用 <see cref="GlobalExceptionOptions.MapCode"/> 覆盖。</remarks>
internal static class ApiExceptionMappings
{
    public static void Configure(GlobalExceptionOptions options)
    {
        AuthExceptionMappings.Configure(options);
        OpenApplicationExceptionMappings.Configure(options);
        UserExceptionMappings.Configure(options);
        RoleExceptionMappings.Configure(options);
        AppSettingExceptionMappings.Configure(options);
    }

    internal static void Map(GlobalExceptionOptions options, int statusCode, params string[] codes)
    {
        foreach (var code in codes)
            options.MapCode(code, statusCode);
    }
}
