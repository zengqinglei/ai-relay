using AiRelay.Application.OpenApplications.Dtos;
using Leistd.Ddd.Application.Contracts.AppServices;

namespace AiRelay.Application.OpenApplications.AppServices;

/// <summary>机器客户端（<c>applicationType=service</c>）管理；写操作要求操作者本人近期认证。</summary>
public interface IServiceClientAppService : IAppService
{
    /// <summary>全部机器客户端，按 Client ID 排序。</summary>
    Task<IReadOnlyList<ServiceClientOutputDto>> GetListAsync(CancellationToken cancellationToken = default);

    Task<ServiceClientOutputDto> GetAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>新建；返回值带一次性的 Client Secret。</summary>
    Task<ServiceClientOutputDto> CreateAsync(CreateServiceClientInputDto input, CancellationToken cancellationToken = default);

    Task<ServiceClientOutputDto> UpdateAsync(string id, UpdateServiceClientInputDto input, CancellationToken cancellationToken = default);

    Task<ResetOpenApplicationSecretOutputDto> ResetSecretAsync(
        string id, CancellationToken cancellationToken = default);

    /// <summary>删除（幂等：不存在时同样成功）；仍是某个服务 API 的所属客户端时拒绝。</summary>
    Task DeleteAsync(string id, CancellationToken cancellationToken = default);
}
