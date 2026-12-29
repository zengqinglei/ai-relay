using AiRelay.Api.Auth.Authorization;
using AiRelay.Application.UsageRecords.AppServices;
using AiRelay.Application.UsageRecords.Dtos.Query;
using Leistd.Data.Paging;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace AiRelay.Api.Controllers;

/// <summary>工作区的用量与统计，所有查询包括详情均限登录用户。</summary>
[Authorize(Policy = ApiPolicies.CurrentUser)]
[Route("api/v1/workspace")]
public sealed class WorkspaceUsageController(IUsageRecordAppService records, IUsageRecordMetricAppService metrics) : BaseController
{
    [HttpGet("usage-records")]
    public async Task<PagedResult<WorkspaceUsageRecordOutputDto>> GetPagedListAsync(
        [FromQuery] UsageRecordPagedInputDto input, CancellationToken cancellationToken)
    {
        var page = await records.GetPagedListAsync(input, cancellationToken);
        return new(page.TotalCount, page.Items.Select(WorkspaceUsageRecordOutputDto.From).ToList());
    }

    [HttpGet("usage-records/{id}/detail")]
    public async Task<WorkspaceUsageDetailOutputDto> GetDetailAsync(Guid id, CancellationToken cancellationToken)
        => WorkspaceUsageDetailOutputDto.From(await records.GetDetailAsync(id, cancellationToken));

    [HttpGet("usage/query/metrics")]
    public Task<UsageMetricsOutputDto> GetMetricsAsync([FromQuery] DateTime? startTime, [FromQuery] DateTime? endTime, CancellationToken cancellationToken)
        => metrics.GetMetricsAsync(startTime, endTime, cancellationToken);

    [HttpGet("usage/query/trend")]
    public Task<List<UsageTrendOutputDto>> GetTrendAsync([FromQuery] DateTime? startTime, [FromQuery] DateTime? endTime, CancellationToken cancellationToken)
        => metrics.GetTrendAsync(startTime, endTime, cancellationToken);

    [HttpGet("usage/query/top-api-keys")]
    public Task<List<ApiKeyTrendOutputDto>> GetTopApiKeyTrendAsync([FromQuery] DateTime? startTime, [FromQuery] DateTime? endTime, CancellationToken cancellationToken)
        => metrics.GetTopApiKeyTrendAsync(startTime, endTime, cancellationToken);

    [HttpGet("usage/query/model-distribution")]
    public Task<List<ModelDistributionOutputDto>> GetModelDistributionAsync([FromQuery] DateTime? startTime, [FromQuery] DateTime? endTime, CancellationToken cancellationToken)
        => metrics.GetModelDistributionAsync(startTime, endTime, cancellationToken);
}
