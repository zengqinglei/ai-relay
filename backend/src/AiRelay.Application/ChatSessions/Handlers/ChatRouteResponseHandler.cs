using System.Threading.Channels;
using AiRelay.Application.ModelRoutes.Handlers;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Application.Shared;

namespace AiRelay.Application.ChatSessions.Handlers;

public class ChatRouteResponseHandler(Channel<StreamEvent> channel, WorkspaceErrors errors) : IRouteResponseHandler
{
    private bool _hasStarted = false;

    public bool HasResponseStarted => _hasStarted;

    public bool ShouldHandle(StreamEvent streamEvent, byte[]? bytesToForward)
    {
        return !string.IsNullOrEmpty(streamEvent.Content)
               || !string.IsNullOrEmpty(streamEvent.ReasoningContent)
               || streamEvent.InlineData is { Count: > 0 }
               || streamEvent.IsComplete
               || streamEvent.Type is StreamEventType.Error or StreamEventType.System;
    }

    public Task OnHeadersReadyAsync(int statusCode, Dictionary<string, IEnumerable<string>> headers, CancellationToken ct)
    {
        // 对于工作区聊天，只有真正写出首个事件时才算开始响应。
        // 这样才能与代理入口的健康流检查语义保持一致：首包前异常仍可输出终端错误事件。
        return Task.CompletedTask;
    }

    public async Task OnDataAsync(StreamEvent streamEvent, byte[]? originalBytes, CancellationToken ct)
    {
        _hasStarted = true;
        var outgoing = streamEvent.Type == StreamEventType.Error || streamEvent.IsTerminalFailure
            ? errors.Create() : streamEvent;
        await channel.Writer.WriteAsync(outgoing, ct);
    }

    public async Task<string?> OnTerminalErrorAsync(RouteTerminalError error, CancellationToken ct)
    {
        var outgoing = error.Kind == RouteTerminalErrorKind.UpstreamNormalized
            ? errors.Create(error.StatusCode, error.ErrorBody, error.ContentType)
            : errors.Create();
        await channel.Writer.WriteAsync(outgoing, ct);
        channel.Writer.TryComplete();
        return outgoing.Content;
    }

    public bool Aborted { get; private set; }

    public void AbortConnection()
    {
        Aborted = true;
        channel.Writer.TryComplete();
    }
}
