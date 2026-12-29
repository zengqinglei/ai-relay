using AiRelay.Api.Auth.Authorization;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using AiRelay.Application.Settings.Provider;
using Leistd.Authorization.AspNetCore.Endpoints;
using Leistd.Authorization.Constants;
using Leistd.OperationRecords.AspNetCore.Attributes;
using AiRelay.Application.Auth.AppServices;
using Leistd.OperationRecords.AspNetCore.Endpoints;
using Leistd.Settings.AspNetCore.Endpoints;


namespace AiRelay.Api.Hosting;

/// <summary>组件自带的 HTTP 端点：本项目只给前缀、授权策略与个别端点的附加元数据。</summary>
/// <remarks>
/// <para>业务动作（发信测试、模拟登录）由控制器提供，与组件端点共用前缀，路由不重叠。</para>
/// <para>个别端点要追加元数据时按组件公开的端点名定位（<see cref="WithMetadataOn{TBuilder}"/>），
/// 不改组件、不复制端点。</para>
/// </remarks>
public static class ComponentEndpoints
{
    /// <summary>映射本项目用到的组件端点。</summary>
    /// <param name="app">应用。</param>
    public static WebApplication MapComponentEndpoints(this WebApplication app)
    {
        var api = app.MapGroup("/api/v1");

        api.MapGroup("settings")
            .MapSettings(options =>
            {
                options.AccessPolicy = ApiPolicies.CurrentUser;
                options.TenantWritePolicy = PermissionConstant.Settings.Default;
                foreach (var (group, permission) in SettingGroupPermissions.All)
                {
                    options.GroupPolicies[group] = permission;
                }
            })
            // 界面启动就要读：受限会话（要求两步验证而本人未启用）也得能渲染出两步验证设置页
            .WithMetadataOn(SettingEndpoints.GetName, new AllowDuringTwoFactorSetupAttribute())
            // 只有敏感设置（安全策略、外部连接、机密值，见 SensitiveSettings）的写入与清除要求近期验证，日常设置不要求；
            // 看请求体里的设置名才知道，因此是写入端点上的过滤器，不是授权元数据
            .AddEndpointFilter(SensitiveSettingVerification.InvokeAsync)
            ;

        api.MapGroup("permissions")
            .MapPermissionManagement(options =>
            {
                options.CurrentPolicy = ApiPolicies.CurrentUser;
                // 权限树只为授予而读，能配置角色权限的人才需要它；不另设「查看权限目录」权限
                options.DefinitionsPolicy = PermissionConstant.Roles.ManagePermissions;
                options.GrantPolicies[PermissionGrantProviderNames.Role] = PermissionConstant.Roles.ManagePermissions;
            })
            .WithMetadataOn(PermissionManagementEndpoints.GetCurrentName, new AllowDuringTwoFactorSetupAttribute())
            // 角色授权替换是管理他人的敏感操作：与角色、用户管理同一判定（开关关闭时放行）
            .AddEndpointFilter(async (context, next) =>
            {
                if (context.HttpContext.GetEndpoint()?.Metadata.GetMetadata<IEndpointNameMetadata>()?.EndpointName ==
                    PermissionManagementEndpoints.ReplaceGrantsName(PermissionGrantProviderNames.Role))
                {
                    await context.HttpContext.RequestServices.GetRequiredService<IAuthAppService>()
                        .EnsureRecentVerificationForOthersAsync(context.HttpContext.RequestAborted);
                }

                return await next(context);
            })
            // 授权阶段被拒也要留痕；目标标识拼成 "Role/{roleId}"，与成功路径写下的逐字一致，按目标检索才查得全
            .WithMetadataOn(
                PermissionManagementEndpoints.ReplaceGrantsName(PermissionGrantProviderNames.Role),
                new OperationRecordActionAttribute(OperationRecordActions.PermissionGrantsReplaced, "providerKey")
                {
                    TargetIdPrefix = PermissionGrantProviderNames.Role + "/"
                });

        // 导出与查看分开授权：整批带离系统的影响面与在线翻页不是一个量级；导出本身也留痕
        api.MapGroup("operation-records").MapOperationRecords(options =>
        {
            options.ReadPolicy = PermissionConstant.OperationRecords.Default;
            options.ExportPolicy = PermissionConstant.OperationRecords.Export;
            options.ExportAction = OperationRecordActions.OperationRecordsExported;
        });


        return app;
    }

    // 按组件公开的端点名给个别端点追加元数据；Finally 在端点自己的约定之后执行，端点名此时已经在元数据里
    private static TBuilder WithMetadataOn<TBuilder>(this TBuilder builder, string endpointName, params object[] metadata)
        where TBuilder : IEndpointConventionBuilder
    {
        builder.Finally(endpoint =>
        {
            if (endpoint.Metadata.OfType<IEndpointNameMetadata>().Any(name => name.EndpointName == endpointName))
            {
                foreach (var item in metadata)
                {
                    endpoint.Metadata.Add(item);
                }
            }
        });
        return builder;
    }
}
