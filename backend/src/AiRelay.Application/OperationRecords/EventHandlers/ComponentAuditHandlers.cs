using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using AiRelay.Application.Settings.Provider;
using Leistd.Authorization.Constants;
using Leistd.Authorization.Events;
using Leistd.EventBus.EventHandlers;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using Leistd.Settings.Definitions;
using Leistd.Settings.Events;
using Leistd.Settings.Options;
using Microsoft.Extensions.Localization;
using Microsoft.Extensions.Options;


namespace AiRelay.Application.OperationRecords.EventHandlers;

/// <summary>设置变更留痕：租户层与宿主层的写入记一条，个人偏好不记。</summary>
/// <remarks>
/// <para>目标标识带出作用域：同一个设置名在宿主与租户两层各有一行，只记名字会让两层的变更在审计里长得一模一样。</para>
/// <para>个人偏好刻意不记：不改变能力边界也不改变共享数据，却是高频写入——审计表的价值来自密度。</para>
/// <para>在写入提交之后执行（本地事件处理器的默认阶段），回滚了的写入不会留下"记了但没发生"的记录。</para>
/// <para>目标名写设置页上的显示名（与设置页同一查法），按操作人的语言落库；设置名留在目标标识里供检索。</para>
/// </remarks>
internal sealed class SettingChangedAuditHandler(
    IOperationRecorder recorder,
    ISettingDefinitionManager definitions,
    IStringLocalizerFactory localizerFactory,
    IOptions<SettingManagementOptions> options) : IEventHandler<SettingChangedEvent>
{
    public Task HandleAsync(SettingChangedEvent @event, CancellationToken cancellationToken = default)
        => @event.Scope == SettingScopes.User
            ? Task.CompletedTask
            : recorder.RecordSucceededAsync(
                // 清除会删掉这一层的值所在的行：写入与清除是两种动作，操作记录分开记
                @event.IsCleared ? OperationRecordActions.SettingCleared : OperationRecordActions.SettingChanged,
                OperationTarget.For($"{@event.Scope}/{@event.Name}", DisplayNameOf(@event.Name)),
                SettingAuthorization.For(definitions, @event.Name),
                cancellationToken);

    // 查法与设置页一致：Setting:{设置名} 词条 → 定义上的显示名 → 设置名
    private string DisplayNameOf(string name)
    {
        if (options.Value.LocalizationResource is { } resource
            && localizerFactory.Create(resource)["Setting:" + name] is { ResourceNotFound: false } localized)
        {
            return localized.Value;
        }

        return definitions.GetOrNull(name)?.DisplayName is { Length: > 0 } displayName ? displayName : name;
    }
}

// 凭什么：该设置所在分组的管理子权限；未登记分组的只要求父权限
internal static class SettingAuthorization
{
    public static string For(ISettingDefinitionManager definitions, string name)
        => definitions.GetOrNull(name)?.Group is { } group
           && SettingGroupPermissions.All.TryGetValue(group, out var permission)
            ? permission
            : PermissionConstant.Settings.Default;
}

/// <summary>权限授予整体替换留痕，是整套权限体系里最敏感的写操作之一。</summary>
/// <remarks>
/// 目标标识是 <c>{类型}/{Key}</c>，与端点上补记被拒尝试的元数据拼法逐字一致，按目标检索才查得全。
/// 授权依据按主体类型判定，不能写死成角色那个权限：给用户直授时那会在审计表里留下一条撒谎的"凭什么"。
/// </remarks>
internal sealed class PermissionGrantsReplacedAuditHandler(IOperationRecorder recorder) : IEventHandler<PermissionGrantsReplacedEvent>
{
    public Task HandleAsync(PermissionGrantsReplacedEvent @event, CancellationToken cancellationToken = default)
        => recorder.RecordSucceededAsync(
            OperationRecordActions.PermissionGrantsReplaced,
            OperationTarget.For($"{@event.ProviderName}/{@event.ProviderKey}", @event.SubjectDisplayName),
            @event.ProviderName == PermissionGrantProviderNames.User
                ? OperationRecordAuthorizations.DirectUserGrant
                : PermissionConstant.Roles.ManagePermissions,
            cancellationToken);
}

