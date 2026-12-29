using AiRelay.Application.Systems.Dtos;
using Leistd.Ddd.Application.Contracts.AppServices;

namespace AiRelay.Application.Systems.AppServices;

public interface ISystemAppService : IAppService
{
    Task<IReadOnlyList<SystemOutputDto>> GetListAsync(CancellationToken cancellationToken = default);
}
