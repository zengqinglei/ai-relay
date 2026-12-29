using AiRelay.Application.OpenApplications.Dtos;
using Leistd.Ddd.Application.Contracts.AppServices;

namespace AiRelay.Application.OpenApplications.AppServices;

/// <summary>服务访问清单：导出当前环境、预览差异、应用（要求操作者本人近期认证）。</summary>
public interface IServiceAccessAppService : IAppService
{
    Task<ServiceAccessManifestDto> ExportAsync(CancellationToken cancellationToken = default);

    Task<ServiceAccessPreviewOutputDto> PreviewAsync(ServiceAccessManifestDto input, CancellationToken cancellationToken = default);

    /// <summary>应用整份清单；返回值带新建客户端的一次性密钥。</summary>
    Task<ImportServiceAccessOutputDto> ImportAsync(ImportServiceAccessInputDto input, CancellationToken cancellationToken = default);
}
