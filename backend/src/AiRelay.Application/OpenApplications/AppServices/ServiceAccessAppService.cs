using AiRelay.Application.Auth.Policies;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using Leistd.Ddd.Application.AppServices;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;

namespace AiRelay.Application.OpenApplications.AppServices;

/// <inheritdoc cref="IServiceAccessAppService" />
/// <remarks>
/// 规则与写入在 <see cref="ServiceAccessManifestApplier"/>（与 DbMigrator 共用）。导入时整份清单先校验，被拒先于确认身份；
/// 操作记录不含清单内容与密钥。
/// </remarks>
internal sealed class ServiceAccessAppService(
    ServiceAccessManifestApplier applier,
    IReauthenticationGuard reauthenticationGuard,
    IOperationRecorder operationRecorder) : BaseAppService, IServiceAccessAppService
{
    public Task<ServiceAccessManifestDto> ExportAsync(CancellationToken cancellationToken = default) =>
        applier.ExportAsync(cancellationToken);

    public Task<ServiceAccessPreviewOutputDto> PreviewAsync(ServiceAccessManifestDto input, CancellationToken cancellationToken = default) =>
        applier.PreviewAsync(input, cancellationToken);

    public async Task<ImportServiceAccessOutputDto> ImportAsync(ImportServiceAccessInputDto input, CancellationToken cancellationToken = default)
    {
        await applier.PreviewAsync(input.Manifest, cancellationToken);
        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);

        var result = await applier.ApplyAsync(input.Manifest, cancellationToken);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.ServiceAccessImported,
            OperationTarget.None,
            PermissionConstant.OpenApplications.ServiceAccess,
            cancellationToken);
        return new ImportServiceAccessOutputDto { Preview = result.Preview, Secrets = [.. result.Secrets] };
    }
}
