using AiRelay.Application.ProviderAccounts.Dtos;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider.Dto;
using Mapster;

namespace AiRelay.Application.ProviderAccounts.Mappings;

/// <summary>
/// Model Option Mapster 配置
/// </summary>
public class ModelOptionProfile : IRegister
{
    public void Register(TypeAdapterConfig config)
    {
        config.NewConfig<ModelOption, ModelOptionOutputDto>();
    }
}
