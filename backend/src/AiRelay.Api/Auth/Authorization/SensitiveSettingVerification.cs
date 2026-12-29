using AiRelay.Application.Auth.AppServices;
using AiRelay.Application.Settings.Provider;
using Leistd.Settings.AspNetCore.Endpoints;
using Leistd.Settings.Definitions;
using Leistd.Settings.Dtos;
using Microsoft.AspNetCore.Authorization;

namespace AiRelay.Api.Auth.Authorization;

/// <summary>写入或清除敏感设置（<see cref="SensitiveSettings"/>）前要求近期验证，其余设置不要求。</summary>
/// <remarks>
/// <para>要不要求取决于请求体里的设置名，授权阶段看不到，因此放在设置写入端点（敏感设置唯一的写入入口）的过滤器里，
/// 写入与清除同样判定一次。值校验器做不到：清除后没有回落值（如机密设置）时设置组件不调用校验器。</para>
/// <para>本地身份形态走近期验证守卫，始终要求、不受开关影响，回应与其他「始终要求」的操作一致。</para>
/// <para>没有该分组管理权的请求放给端点按原规则拒绝，不先要求验证（验证完了也写不进去）。</para>
/// </remarks>
internal static class SensitiveSettingVerification
{
    /// <summary>挂在设置端点组上，只作用于写当前上下文的端点。</summary>
    public static async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        if (http.GetEndpoint()?.Metadata.GetMetadata<IEndpointNameMetadata>()?.EndpointName != SettingEndpoints.SetForCurrentTenantName
            || context.Arguments.OfType<SetSettingInputDto>().FirstOrDefault() is not { } input
            || http.RequestServices.GetRequiredService<ISettingDefinitionManager>().GetOrNull(input.Name) is not { } definition
            || !SensitiveSettings.Contains(definition))
        {
            return await next(context);
        }

        var authorization = http.RequestServices.GetRequiredService<IAuthorizationService>();
        if (definition.Group is { } group
            && SettingGroupPermissions.All.TryGetValue(group, out var permission)
            && !(await authorization.AuthorizeAsync(http.User, permission)).Succeeded)
        {
            return await next(context);
        }

        await http.RequestServices.GetRequiredService<IAuthAppService>().EnsureRecentVerificationAsync(http.RequestAborted);
        return await next(context);
    }
}
