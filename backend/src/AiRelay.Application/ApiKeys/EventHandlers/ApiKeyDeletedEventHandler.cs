using AiRelay.Domain.ApiKeys.Events;
using Leistd.EventBus.EventHandlers;
using Microsoft.Extensions.Logging;

namespace AiRelay.Application.ApiKeys.EventHandlers;

public class ApiKeyDeletedEventHandler(ILogger<ApiKeyDeletedEventHandler> logger)
    : IEventHandler<ApiKeyDeletedEvent>
{
    public async Task HandleAsync(ApiKeyDeletedEvent @event, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Handling API key deletion: {Name}", @event.Name);
        await Task.CompletedTask;
    }
}

