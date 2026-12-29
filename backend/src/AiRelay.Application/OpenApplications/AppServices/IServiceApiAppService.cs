using AiRelay.Application.OpenApplications.Dtos;
using Leistd.Ddd.Application.Contracts.AppServices;

namespace AiRelay.Application.OpenApplications.AppServices;

/// <summary>服务 API 管理：不提供删除，只能停用；写操作要求操作者本人近期认证。</summary>
public interface IServiceApiAppService : IAppService
{
    /// <summary>全部服务 API（含内置与停用的），不含标准 scope。</summary>
    Task<IReadOnlyList<ServiceApiOutputDto>> GetListAsync(CancellationToken cancellationToken = default);

    Task<ServiceApiOutputDto> CreateAsync(CreateServiceApiInputDto input, CancellationToken cancellationToken = default);

    Task<ServiceApiOutputDto> UpdateAsync(string name, UpdateServiceApiInputDto input, CancellationToken cancellationToken = default);
}
