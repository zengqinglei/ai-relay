using AiRelay.Domain.ApiKeys.Events;
using Leistd.EventBus.EventHandlers;
using Microsoft.Extensions.Logging;

namespace AiRelay.Application.ApiKeys.EventHandlers;

public class ApiKeyCreatedEventHandler(ILogger<ApiKeyCreatedEventHandler> logger)
    : IEventHandler<ApiKeyCreatedEvent>
{
    public async Task HandleAsync(ApiKeyCreatedEvent @event, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Handling API key creation: {Name}", @event.Name);
        await Task.CompletedTask;
    }
}

