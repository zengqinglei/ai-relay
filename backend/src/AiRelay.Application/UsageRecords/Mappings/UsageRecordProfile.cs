using AiRelay.Domain.UsageRecords;
using AiRelay.Application.UsageRecords.Dtos.Query;
using AiRelay.Domain.UsageRecords.Entities;
using Mapster;

namespace AiRelay.Application.UsageRecords.Mappings;

public class UsageRecordProfile : IRegister
{
    public void Register(TypeAdapterConfig config)
    {
        config.NewConfig<UsageRecord, UsageRecordOutputDto>();

        config.NewConfig<UsageRecordAttempt, UsageRecordAttemptOutputDto>()
            .Map(d => d.UpRequestHeaders, s => UsageRedaction.Headers(s.Detail != null ? s.Detail.UpRequestHeaders : null))
            .Map(d => d.UpRequestBody, s => UsageRedaction.Body(s.Detail != null ? s.Detail.UpRequestBody : null))
            .Map(d => d.UpResponseBody, s => UsageRedaction.Body(s.Detail != null ? s.Detail.UpResponseBody : null));

        config.NewConfig<UsageRecord, UsageRecordDetailOutputDto>()
            .Map(d => d.UsageRecordId, s => s.Id)
            .Map(d => d.ApiKeyName, s => s.ApiKeyName)
            .Map(d => d.Source, s => s.Source)
            .Map(d => d.DownRequestUrl, s => s.DownRequestUrl)
            .Map(d => d.DownRequestHeaders, s => s.Detail != null ? s.Detail.DownRequestHeaders : null)
            .Map(d => d.DownRequestBody, s => s.Detail != null ? s.Detail.DownRequestBody : null)
            .Map(d => d.DownResponseBody, s => s.Detail != null ? s.Detail.DownResponseBody : null)
            .Map(d => d.Attempts, s => s.Attempts);
    }
}
