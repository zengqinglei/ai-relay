using AiRelay.Application.ProviderGroups.Dtos;
using AiRelay.Domain.ProviderGroups.Entities;
using Mapster;

namespace AiRelay.Application.ProviderGroups.Mappings;

/// <summary>
/// 提供商分组 Mappings 配置
/// </summary>
public class ProviderGroupProfile : IRegister
{
    public void Register(TypeAdapterConfig config)
    {
        config.NewConfig<ProviderGroup, ProviderGroupOutputDto>()
            .Map(d => d.AssignedUserIds, s => s.AssignedUsers.Select(x => x.UserId).ToList())
            .Map(d => d.IsPublic, s => !s.AssignedUsers.Any())
            .Map(d => d.ScopeType, s => s.AssignedUsers.Any() ? "Private" : "Public");
    }
}
