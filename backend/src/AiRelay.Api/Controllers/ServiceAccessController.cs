using AiRelay.Application.OpenApplications.AppServices;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using Leistd.OperationRecords.AspNetCore.Attributes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace AiRelay.Api.Controllers;

/// <summary>服务访问清单：开放应用页「机器客户端」页签的导出与导入。导入的请求体可带操作者本人的确认身份凭证。</summary>
[Authorize(Policy = PermissionConstant.OpenApplications.ServiceAccess)]
[Route("api/v1/open-applications/service-access")]
public sealed class ServiceAccessController(IServiceAccessAppService serviceAccessAppService) : BaseController
{
    /// <summary>当前环境的清单（不含内置 API、合作方客户端与密钥）。</summary>
    [HttpGet("export")]
    public Task<ServiceAccessManifestDto> ExportAsync(CancellationToken cancellationToken) =>
        serviceAccessAppService.ExportAsync(cancellationToken);

    /// <summary>校验整份清单并列出新建、对齐与多出的项，不写库。</summary>
    [HttpPost("preview")]
    public Task<ServiceAccessPreviewOutputDto> PreviewAsync([FromBody] ServiceAccessManifestDto input, CancellationToken cancellationToken) =>
        serviceAccessAppService.PreviewAsync(input, cancellationToken);

    /// <summary>应用整份清单，返回新建客户端的一次性密钥。</summary>
    [HttpPost("import")]
    [OperationRecordAction(OperationRecordActions.ServiceAccessImported)]
    public Task<ImportServiceAccessOutputDto> ImportAsync([FromBody] ImportServiceAccessInputDto input, CancellationToken cancellationToken) =>
        serviceAccessAppService.ImportAsync(input, cancellationToken);
}
