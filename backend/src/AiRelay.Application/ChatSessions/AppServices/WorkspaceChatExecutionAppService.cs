using System.Runtime.CompilerServices;
using System.Threading.Channels;
using AiRelay.Application.ChatSessions.Dtos;
using AiRelay.Application.ChatSessions.Handlers;
using AiRelay.Application.Shared;
using AiRelay.Application.ModelRoutes;
using AiRelay.Application.ModelRoutes.Dtos;
using AiRelay.Application.ProviderAccounts.Dtos;
using AiRelay.Domain.ChatSessions.Entities;
using AiRelay.Domain.ChatSessions.ValueObjects;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.ExternalServices.ModelClient;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Context;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Domain.UsageRecords.ValueObjects;
using Leistd.Ddd.Application.AppServices;
using Microsoft.Extensions.Logging;

namespace AiRelay.Application.ChatSessions.AppServices;

/// <summary>
/// 工作区聊天执行编排服务
/// </summary>
public class WorkspaceChatExecutionAppService(
    IModelRouteAppService modelRouteAppService,
    IChatModelHandlerFactory chatModelHandlerFactory,
    ILogger<WorkspaceChatExecutionAppService> logger,
    WorkspaceErrors errors,
    AutoModelResolver autoModelResolver) : BaseAppService, IWorkspaceChatExecutionAppService
{
    public async IAsyncEnumerable<StreamEvent> ExecuteAsync(
        ChatSession session,
        WorkspaceChatRequestContextDto requestContext,
        [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var channel = Channel.CreateBounded<StreamEvent>(new BoundedChannelOptions(1000)
        {
            SingleReader = true,
            SingleWriter = false,
            FullMode = BoundedChannelFullMode.Wait
        });

        var responseHandler = new ChatRouteResponseHandler(channel, errors);

        var baseDownContext = new DownRequestContext
        {
            Method = HttpMethod.Post,
            RelativePath = $"/api/v1/chat-sessions/{session.Id}/messages",
            IsStreaming = true,
            ModelId = session.ModelId,
            SessionId = session.Id.ToString("N"),
            DownRequestUrl = requestContext.RequestUrl,
            PreloadedBodyPreview = session.Messages.LastOrDefault(x => x.Role == ChatMessageRole.User)?.Content,
            ClientIp = requestContext.ClientIp,
            Headers = new Dictionary<string, string>(requestContext.Headers, StringComparer.OrdinalIgnoreCase)
        };

        // auto 模型解析：非 auto 请求返回 null，不影响现有逻辑
        var failoverContext = await autoModelResolver.ResolveAsync(baseDownContext, cancellationToken);

        var metadata = new RouteExecutionMetadata(
            UsageRecordId: Guid.CreateVersion7(),
            UserId: session.UserId,
            Source: UsageSource.WorkspaceChat,
            CorrelationId: Guid.CreateVersion7().ToString("N"),
            ApiKeyId: null,
            ApiKeyName: null);

        Func<SelectAccountResultDto, DownRequestContext> downContextModifier = selectResult =>
        {
            var handler = chatModelHandlerFactory.CreateHandler(
                selectResult.AccountToken.Provider,
                selectResult.AccountToken.AuthMethod,
                selectResult.AccountToken.AccessToken,
                selectResult.AccountToken.BaseUrl,
                selectResult.AccountToken.ExtraProperties,
                selectResult.AccountToken.AllowOfficialClientMimic,
                selectResult.AccountToken.ModelWhites,
                selectResult.AccountToken.ModelMapping);

            var downContext = handler.CreateChatDownContext(MapToChatDownContextInput(session, selectResult.AccountToken));

            downContext.ModelId = session.ModelId;
            downContext.SessionId = baseDownContext.SessionId;
            downContext.StickySessionId = baseDownContext.StickySessionId;
            downContext.FingerprintClientId = baseDownContext.FingerprintClientId;

            foreach (var (key, value) in baseDownContext.Headers)
            {
                if (key.Equals("content-length", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                downContext.Headers[key] = value;
            }

            downContext.Headers["content-type"] = "application/json";

            return downContext;
        };

        var executeTask = ExecuteRouteAndCompleteChannelAsync();

        try
        {
            await foreach (var evt in channel.Reader.ReadAllAsync(linkedCts.Token))
            {
                yield return evt;
            }
            await executeTask;
            if (responseHandler.Aborted && !linkedCts.IsCancellationRequested)
                yield return errors.Create();
        }
        finally
        {
            if (!executeTask.IsCompleted)
            {
                linkedCts.Cancel();
            }

            try
            {
                await executeTask;
            }
            catch (OperationCanceledException) when (linkedCts.IsCancellationRequested)
            {
                // 调用方提前停止消费或显式取消时，确保后台执行链正常收敛。
            }
        }

        async Task ExecuteRouteAndCompleteChannelAsync()
        {
            try
            {
                var candidateGroups = await modelRouteAppService.ResolveWorkspaceRouteCandidatesAsync(new SelectWorkspaceAccountInputDto
                {
                    UserId = session.UserId,
                    SessionId = session.Id,
                    ProviderGroupId = session.ProviderGroupId,
                    AccountId = session.AccountId,
                    ModelId = session.ModelId
                }, linkedCts.Token);

                var isSuccess = await modelRouteAppService.ExecuteRouteAsync(
                    baseDownContext, metadata, candidateGroups, downContextModifier, responseHandler,
                    failoverContext, linkedCts.Token);

                // 仅在路由成功时写入粘性缓存，避免把失败的模型记为"上次成功模型"
                if (isSuccess)
                {
                    await autoModelResolver.SaveStickyModelAsync(baseDownContext, failoverContext, linkedCts.Token);
                }
            }
            catch (OperationCanceledException) when (linkedCts.IsCancellationRequested)
            {
                logger.LogInformation("Chat client disconnected");
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Workspace chat failed");
                await channel.Writer.WriteAsync(errors.Create(), linkedCts.Token);
            }
            finally
            {
                channel.Writer.TryComplete();
            }
        }
    }

    private static ChatDownContextInput MapToChatDownContextInput(ChatSession session, AvailableAccountTokenOutputDto account)
    {
        return new ChatDownContextInput(
            session.ModelId,
            session.Id.ToString("N"),
            session.Messages
                .OrderBy(message => message.CreationTime)
                .ThenBy(message => message.Id)
                .Select(message => new ChatDownContextMessageInput(
                    message.Role switch
                    {
                        ChatMessageRole.System => ChatDownContextMessageRole.System,
                        ChatMessageRole.Assistant => ChatDownContextMessageRole.Assistant,
                        _ => ChatDownContextMessageRole.User
                    },
                    message.Content,
                    message.Attachments.Select(attachment => new ChatDownContextAttachmentInput(
                        attachment.MimeType,
                        attachment.Url,
                        attachment.Data)).ToArray()))
                .ToArray(),
            Stream: true,
            MaxTokens: 4096,
            DisableStore: account.AuthMethod == AuthMethod.OAuth);
    }
}
