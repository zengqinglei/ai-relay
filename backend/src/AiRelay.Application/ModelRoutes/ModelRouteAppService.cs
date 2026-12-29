using AiRelay.Domain.UsageRecords;
using AiRelay.Domain.Shared;
using System.Diagnostics;
using System.Text;
using AiRelay.Application.ModelRoutes.Dtos;
using AiRelay.Application.ModelRoutes.Handlers;
using AiRelay.Application.ProviderAccounts.AppServices;
using AiRelay.Application.ProviderAccounts.Dtos;
using AiRelay.Application.UsageRecords.Queue;
using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ProviderAccounts.DomainServices;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.Options;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.ProviderGroups.DomainServices.SchedulingStrategy.AccountConcurrencyStrategy;
using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.ProviderGroups.Repositories;
using AiRelay.Domain.Shared.ExternalServices.ModelClient;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Context;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Domain.UsageRecords.Options;
using Leistd.Ddd.Application.AppServices;
using Leistd.Ddd.Domain.Repositories;
using Leistd.Data.Querying;
using Leistd.ExceptionHandling;
using AiRelay.Domain.Shared.Errors;
using Leistd.ObjectMapping.Abstractions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace AiRelay.Application.ModelRoutes;

public class ModelRouteAppService(
    AccountTokenDomainService accountTokenDomainService,
    AccountModelResolverDomainService accountModelResolver,
    AccountResultHandlerDomainService accountResultHandlerDomainService,
    AccountRateLimitDomainService rateLimitDomainService,
    AccountFingerprintAppService fingerprintAppService,
    AccountRetryStrategyDomainService accountRetryStrategyDomainService,
    RouteAccountSchedulingDomainService routeAccountSchedulingDomainService,
    IProviderGroupRepository providerGroupRepository,
    IProviderGroupAccountRelationRepository relationRepository,
    IRepository<ApiKeyProviderGroupBinding, Guid> apiKeyProviderGroupBindingRepository,
    IRepository<AccountToken, Guid> accountRepository,
    IObjectMapper objectMapper,
    IConcurrencyStrategy concurrencyStrategy,
    IQueryableAsyncExecuter queryableAsyncExecuter,
    IChatModelHandlerFactory chatModelHandlerFactory,
    IUsageRecordQueue usageRecordQueue,
    IOptions<UsageLoggingOptions> loggingOptions,
    IOptions<ModelSchedulingOptions> schedulingOptions,
    ILogger<ModelRouteAppService> logger) : BaseAppService, IModelRouteAppService
{
    private readonly UsageLoggingOptions _loggingOptions = loggingOptions.Value;
    private readonly ModelSchedulingOptions _schedulingOptions = schedulingOptions.Value;

    public async Task<IReadOnlyList<RouteAccountSchedulingGroup>> ResolveProxyRouteCandidatesAsync(
        SelectProxyAccountInputDto input,
        CancellationToken cancellationToken = default)
    {
        var bindingGroupQuery = await apiKeyProviderGroupBindingRepository
            .GetQueryableAsync(cancellationToken);

        var bindings = await queryableAsyncExecuter.ToListAsync(
            bindingGroupQuery
                .Where(b => b.ApiKeyId == input.ApiKeyId)
                .OrderBy(b => b.Priority).Select(b => b.ProviderGroup), cancellationToken);

        if (!bindings.Any())
        {
            throw new BusinessException(RelayErrorCodes.Forbidden, RelayText.Get("NoGroup", input.ApiKeyName));
        }

        var candidateGroups = await BuildSchedulingGroupsAsync(
            bindings.Select((binding, index) => (binding, index)).ToList(),
            input.AllowedCombinations,
            cancellationToken);

        if (candidateGroups.Count == 0)
        {
            throw new BusinessException(RelayErrorCodes.Unavailable, RelayText.Get("NoAccount", input.ModelId));
        }

        return candidateGroups;
    }

    public async Task<IReadOnlyList<RouteAccountSchedulingGroup>> ResolveWorkspaceRouteCandidatesAsync(
        SelectWorkspaceAccountInputDto input,
        CancellationToken cancellationToken = default)
    {
        if (!input.ProviderGroupId.HasValue)
        {
            if (input.AccountId.HasValue)
            {
                throw new BusinessException(RelayErrorCodes.InvalidRequest, "Select a provider group for a fixed account");
            }

            var visibleGroups = await providerGroupRepository.GetVisibleGroupsAsync(input.UserId, cancellationToken);
            var candidateGroups = await BuildSchedulingGroupsAsync(
                visibleGroups.Select((group, index) => (group, index)).ToList(),
                allowedCombinations: null,
                cancellationToken);

            if (candidateGroups.Count == 0)
            {
                throw new BusinessException(RelayErrorCodes.Unavailable, RelayText.Get("NoAccount", input.ModelId));
            }

            return candidateGroups;
        }

        var targetGroup = await providerGroupRepository.GetVisibleByIdAsync(input.ProviderGroupId.Value, input.UserId, cancellationToken)
            ?? throw new BusinessException(RelayErrorCodes.NotFound, $"Group not found: {input.ProviderGroupId}");

        if (input.AccountId.HasValue)
        {
            var candidates = await relationRepository.GetCandidatesAsync(input.ProviderGroupId.Value, cancellationToken: cancellationToken);
            var relation = candidates.FirstOrDefault(x => x.AccountTokenId == input.AccountId.Value);

            if (relation?.AccountToken == null)
            {
                throw new BusinessException(RelayErrorCodes.NotFound, $"Account not found in group: {input.AccountId}");
            }

            return [new RouteAccountSchedulingGroup(targetGroup, [relation], 0)];
        }

        var singleGroupCandidates = await BuildSchedulingGroupsAsync([(targetGroup, 0)], allowedCombinations: null, cancellationToken);
        if (singleGroupCandidates.Count == 0)
        {
            throw new BusinessException(RelayErrorCodes.Unavailable, RelayText.Get("GroupExhausted", targetGroup.Name, input.ModelId));
        }

        return singleGroupCandidates;
    }

    private async Task<SelectAccountResultDto> PrepareSelectedAccountAsync(
        RouteAccountSchedulingResult selectedAccount,
        string sessionHash,
        Dictionary<string, string> downHeaders,
        CancellationToken cancellationToken)
    {
        var accountToken = selectedAccount.AccountToken;
        var providerGroup = selectedAccount.ProviderGroup;
        var isStickyBound = selectedAccount.IsStickyBound;
        var availableCount = selectedAccount.AvailableCount;

        await accountTokenDomainService.RefreshTokenIfNeededAsync(accountToken, cancellationToken);

        if (string.IsNullOrEmpty(accountToken.AccessToken) && accountToken.AuthMethod != AuthMethod.ApiKey) // 仅非APIKey检查AccessToken
        {
            throw new BusinessException(RelayErrorCodes.Unauthenticated, $"{accountToken.Provider} account '{accountToken.Name}' has no credential");
        }

        logger.LogDebug("Selected account: {AccountTokenName} (ProviderGroupId: {ProviderGroupId}, IsStickyBound: {IsStickyBound})",
            accountToken.Name, providerGroup.Id, isStickyBound);

        // 决定等待策略
        var waitPlan = new WaitPlan
        {
            ShouldWait = isStickyBound,
            Timeout = isStickyBound
                ? TimeSpan.FromSeconds(_schedulingOptions.StickyWaitTimeoutSeconds)
                : TimeSpan.FromSeconds(_schedulingOptions.NonStickyWaitTimeoutSeconds),
            MaxConcurrency = accountToken.MaxConcurrency,
            IsStickyBound = isStickyBound
        };

        // 预取并发数据
        var concurrencyCount = await concurrencyStrategy.GetConcurrencyCountAsync(accountToken.Id, cancellationToken);
        var contextItems = new Dictionary<string, object>
        {
            ["ConcurrencyCounts"] = new Dictionary<Guid, int> { [accountToken.Id] = concurrencyCount }
        };

        var accountTokenResult = objectMapper.Map<AccountToken, AvailableAccountTokenOutputDto>(accountToken, contextItems);
        var backoffCount = await rateLimitDomainService.GetBackoffCountAsync(accountToken.Id, cancellationToken);

        // 4. 初始化官方指纹（若需要）
        FingerprintSetupResult? fingerprint = null;
        if (accountTokenResult.AllowOfficialClientMimic)
        {
            var enableMasking = accountTokenResult.ExtraProperties.TryGetValue("session_id_masking_enabled", out var maskingValue)
                && bool.TryParse(maskingValue, out var enabled) && enabled;

            var stickySessionId = await fingerprintAppService.GenerateSessionUuidAsync(
                accountToken.Id, sessionHash, enableMasking, cancellationToken);

            var fingerprintResult = await fingerprintAppService.GetOrCreateFingerprintAsync(
                accountToken.Id, downHeaders, cancellationToken);

            fingerprint = new FingerprintSetupResult(stickySessionId, fingerprintResult.ClientId);
        }

        return new SelectAccountResultDto
        {
            AccountToken = accountTokenResult,
            ProviderGroupId = providerGroup.Id,
            ProviderGroupName = providerGroup.Name,
            GroupRateMultiplier = providerGroup.RateMultiplier,
            WaitPlan = waitPlan,
            AvailableAccountCount = availableCount,
            MaxSameAccountRetries = backoffCount switch { 0 => 3, 1 => 2, _ => 1 },
            Fingerprint = fingerprint
        };
    }

    public async Task<bool> ExecuteRouteAsync(
        DownRequestContext baseDownContext,
        RouteExecutionMetadata metadata,
        IReadOnlyList<RouteAccountSchedulingGroup> candidateGroups,
        Func<SelectAccountResultDto, DownRequestContext> downContextModifier,
        IRouteResponseHandler responseHandler,
        ModelFailoverContext? failoverContext = null,
        CancellationToken cancellationToken = default)
    {
        var attemptNumber = 0;
        var overallStopwatch = Stopwatch.StartNew();
        var finalStatus = UsageStatus.Failed;
        string? finalStatusDescription = null;
        string? downResponseBody = null;
        ResponseUsage? finalUsage = null;
        int? finalDownStatusCode = null;
        RouteTerminalError? rejectedRequest = null;

        async Task<bool> ReturnRejectionAsync(RouteTerminalError rejection)
        {
            finalStatus = UsageStatus.Failed;
            finalDownStatusCode = rejection.StatusCode;
            finalStatusDescription = $"Upstream rejected request ({rejection.StatusCode})";
            downResponseBody = LoggingSubBody(await responseHandler.OnTerminalErrorAsync(rejection, cancellationToken), force: true);
            return false;
        }

        var downRequestHeaders = CaptureHeaders(baseDownContext.Headers);
        var downRequestBody = baseDownContext.IsMultipart ? "[Multipart Data - Logging Skipped]" : baseDownContext.PreloadedBodyPreview;

        var loggingDownRequestHeaders = _loggingOptions.IsBodyLoggingEnabled ? downRequestHeaders : null;
        var loggingDownRequestBody = _loggingOptions.IsBodyLoggingEnabled ? downRequestBody : null;

        usageRecordQueue.TryEnqueue(new UsageRecordStartItem(
            UsageRecordId: metadata.UsageRecordId,
            UserId: metadata.UserId,
            Source: metadata.Source,
            CorrelationId: metadata.CorrelationId,
            SessionId: baseDownContext.SessionId,
            ApiKeyId: metadata.ApiKeyId,
            ApiKeyName: metadata.ApiKeyName,
            IsStreaming: baseDownContext.IsStreaming,
            DownRequestMethod: baseDownContext.Method.Method,
            DownRequestUrl: baseDownContext.DownRequestUrl ?? baseDownContext.RelativePath,
            DownModelId: baseDownContext.ModelId,
            DownClientIp: baseDownContext.ClientIp,
            DownUserAgent: baseDownContext.GetUserAgent(),
            DownRequestHeaders: loggingDownRequestHeaders,
            DownRequestBody: loggingDownRequestBody
        ));

        try
        {
            var excludedAccountIds = new HashSet<Guid>();
            var maxCandidateAttempts = Math.Min(
                candidateGroups.SelectMany(group => group.CandidateRelations)
                    .Select(relation => relation.AccountTokenId)
                    .Distinct()
                    .Count(),
                _schedulingOptions.MaxAccountSwitches);

            while (true)
            {
                RouteAccountSchedulingResult selectedAccount;
                try
                {
                    selectedAccount = await SelectRouteAccountAsync(
                        candidateGroups,
                        baseDownContext.SessionId ?? string.Empty,
                        baseDownContext.ResolvedModelId ?? baseDownContext.ModelId,
                        baseDownContext.Headers,
                        excludedAccountIds,
                        cancellationToken);
                }
                catch (BusinessException ex) when (rejectedRequest != null &&
                    ex.Code is RelayErrorCodes.NotFound or RelayErrorCodes.Unavailable)
                {
                    // 没有可补偿的账号时，保留上游对请求本身的判断。
                    return await ReturnRejectionAsync(rejectedRequest);
                }
                catch (Exception ex) when (
                    failoverContext is { HasNextModel: true } &&
                    ex is BusinessException { Code: RelayErrorCodes.NotFound or RelayErrorCodes.Unavailable })
                {
                    var oldModel = failoverContext.CurrentModel;
                    failoverContext.CurrentModelIndex++;
                    baseDownContext.ResolvedModelId = failoverContext.CurrentModel;
                    excludedAccountIds.Clear();

                    logger.LogWarning("No accounts left for {OldModel}, switching to {NewModel}",
                        oldModel, failoverContext.CurrentModel);
                    continue;
                }

                SelectAccountResultDto selectResult;
                try
                {
                    selectResult = await PrepareSelectedAccountAsync(
                        selectedAccount,
                        baseDownContext.SessionId ?? string.Empty,
                        baseDownContext.Headers,
                        cancellationToken);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    var prepareFailureStatusCode = ResolveInternalExceptionStatusCode(ex);
                    var prepareFailureDesc = $"Preparation failed for '{selectedAccount.AccountToken.Name}' ({ex.GetType().Name})";
                    var prepareFailureBody = LoggingSubBody(ex.Message);

                    attemptNumber++;
                    EnqueueAttemptStart(
                        metadata.UsageRecordId,
                        attemptNumber,
                        selectedAccount.AccountToken,
                        selectedAccount.ProviderGroup,
                        null,
                        null,
                        null,
                        null,
                        null);
                    EnqueueAttemptEnd(
                        metadata.UsageRecordId,
                        attemptNumber,
                        prepareFailureStatusCode,
                        0,
                        UsageStatus.Failed,
                        prepareFailureDesc,
                        prepareFailureBody,
                        null,
                        null);

                    logger.LogWarning("Account preparation failed with {ErrorType}", ex.GetType().Name);

                    // 客户端配置按部署共享。这类错误仅记录本次尝试，不能改变单个账号的可用性。
                    if (ex is not BusinessException { Code: RelayErrorCodes.ProviderOAuthConfiguration })
                    {
                        await HandleFailureAsync(new HandleFailureInputDto(
                            selectedAccount.AccountToken.Id,
                            prepareFailureStatusCode,
                            ex.Message,
                            baseDownContext.ResolvedModelId ?? baseDownContext.ModelId,
                            baseDownContext.ResolvedModelId ?? baseDownContext.ModelId,
                            new ModelErrorAnalysisResult
                            {
                                RetryType = RetryType.NoRetry,
                                Description = prepareFailureDesc
                            }), cancellationToken);
                    }

                    excludedAccountIds.Add(selectedAccount.AccountToken.Id);
                    if (excludedAccountIds.Count >= maxCandidateAttempts)
                    {
                        throw;
                    }

                    continue;
                }

                var currentAccountRetryCount = 1;
                var shouldSwitchAccount = false;
                var degradationLevel = 0;
                var maxSameAccountRetries = selectResult.MaxSameAccountRetries;

                while (!shouldSwitchAccount)
                {
                    var downContext = downContextModifier(selectResult);

                    if (selectResult.Fingerprint != null)
                    {
                        downContext.StickySessionId = selectResult.Fingerprint.StickySessionId;
                        downContext.FingerprintClientId = selectResult.Fingerprint.FingerprintClientId;
                    }

                    var activeRequestId = Guid.CreateVersion7();

                    await using var slot = await TryAcquireReadySlotAsync(selectResult, activeRequestId, cancellationToken);
                    if (!slot.Acquired)
                    {
                        attemptNumber++;
                        var schedulingFailureDesc = slot.FailureDescription
                            ?? $"Scheduling failed for '{selectResult.AccountToken.Name}'";
                        EnqueueAttemptStart(
                            metadata.UsageRecordId,
                            attemptNumber,
                            selectResult,
                            null,
                            null,
                            null,
                            null,
                            null);
                        EnqueueAttemptEnd(
                            metadata.UsageRecordId,
                            attemptNumber,
                            null,
                            0,
                            UsageStatus.Failed,
                            schedulingFailureDesc,
                            null,
                            null,
                            null);
                        logger.LogWarning("{SchedulingFailure}", schedulingFailureDesc);
                        shouldSwitchAccount = true;
                        break;
                    }

                    var accountedHandler = chatModelHandlerFactory.CreateHandler(
                        selectResult.AccountToken.Provider,
                        selectResult.AccountToken.AuthMethod,
                        selectResult.AccountToken.AccessToken!,
                        selectResult.AccountToken.BaseUrl,
                        selectResult.AccountToken.ExtraProperties,
                        selectResult.AccountToken.AllowOfficialClientMimic,
                        selectResult.AccountToken.ModelWhites,
                        selectResult.AccountToken.ModelMapping);

                    var upContext = await accountedHandler.ProcessRequestContextAsync(downContext, degradationLevel, cancellationToken);

                    var upRequestHeaders = CaptureHeaders(upContext.Headers);
                    var upRequestBody = downContext.IsMultipart ? "[Multipart Data - Logging Skipped]" : upContext.GetBodyPreview(downContext.PreloadedBodyPreview, _loggingOptions.MaxBodyLength);

                    var loggingUpRequestHeaders = _loggingOptions.IsBodyLoggingEnabled ? upRequestHeaders : null;
                    var loggingUpRequestBody = _loggingOptions.IsBodyLoggingEnabled ? upRequestBody : null;

                    var attemptStopwatch = Stopwatch.StartNew();
                    attemptNumber++;
                    int? httpStatusCode = null;
                    var attemptStatus = UsageStatus.Failed;
                    string? attemptStatusDesc = null;
                    string? upResponseBody = null;
                    ModelErrorAnalysisResult? streamFailureAnalysis = null;

                    EnqueueAttemptStart(
                        metadata.UsageRecordId,
                        attemptNumber,
                        selectResult,
                        upContext.MappedModelId,
                        upContext.GetUserAgent(),
                        upContext.GetFullUrl(),
                        loggingUpRequestHeaders,
                        loggingUpRequestBody);

                    try
                    {
                        var proxyResponse = await accountedHandler.SendChatRequestAsync(upContext, downContext, downContext.IsStreaming, cancellationToken);
                        httpStatusCode = proxyResponse.StatusCode;

                        bool isStreamCrash = false;

                        if (proxyResponse.IsSuccess)
                        {
                            attemptStatus = UsageStatus.Success;
                            finalStatus = UsageStatus.Success;

                            bool isCheckStreamHealth = downContext.IsStreaming && selectResult.AccountToken.IsCheckStreamHealth;
                            var tempUpBody = new StringBuilder();
                            var tempDownBody = new StringBuilder();

                            try
                            {
                                var (crash, terminalFailure, statusDesc, usage, failureAnalysis) = await HandleSuccessResponseAsync(
                                    responseHandler, proxyResponse, selectResult.AccountToken.Id,
                                    upContext.MappedModelId ?? downContext.ResolvedModelId ?? downContext.ModelId,
                                    isCheckStreamHealth, tempUpBody, tempDownBody, _loggingOptions.IsBodyLoggingEnabled, cancellationToken);

                                finalUsage = usage ?? finalUsage;
                                isStreamCrash = crash;
                                streamFailureAnalysis = failureAnalysis;
                                attemptStatusDesc = streamFailureAnalysis?.Description ?? statusDesc;

                                if (!isStreamCrash)
                                {
                                    finalDownStatusCode = proxyResponse.StatusCode;
                                    if (terminalFailure)
                                    {
                                        attemptStatus = finalStatus = UsageStatus.Failed;
                                        finalStatusDescription = attemptStatusDesc;
                                        return false;
                                    }
                                    return true;
                                }

                                attemptStatus = UsageStatus.Failed;
                                finalStatus = UsageStatus.Failed;
                            }
                            catch (Exception ex) when (ex is not OperationCanceledException)
                            {
                                attemptStatus = UsageStatus.Failed;
                                finalStatus = UsageStatus.Failed;
                                attemptStatusDesc = ex is IOException
                                    ? $"Upstream stream closed after partial delivery: {ex.Message}"
                                    : $"Stream forwarding failed: {ex.Message}";
                                throw;
                            }
                            finally
                            {
                                if (tempUpBody.Length > 0) upResponseBody = tempUpBody.ToString();
                                if (tempDownBody.Length > 0) downResponseBody = tempDownBody.ToString();
                            }
                        }

                        if (!proxyResponse.IsSuccess || isStreamCrash)
                        {
                            if (!isStreamCrash)
                            {
                                attemptStatus = UsageStatus.Failed;
                                upResponseBody = LoggingSubBody(proxyResponse.ErrorBody, force: true);
                            }

                            logger.LogWarning("Upstream request failed with status {StatusCode}", httpStatusCode);

                            var retryPolicy = isStreamCrash && streamFailureAnalysis != null
                                ? streamFailureAnalysis
                                : await accountedHandler.CheckRetryPolicyAsync(httpStatusCode!.Value, downContext.RelativePath, proxyResponse.Headers, proxyResponse.ErrorBody);

                            if (!string.IsNullOrEmpty(retryPolicy.Description))
                            {
                                attemptStatusDesc = retryPolicy.Description;
                                logger.LogDebug("Retry decision {Action}", retryPolicy.GetType().Name);
                            }

                            var (instruction, retryAfter) = DetermineFailureInstruction(retryPolicy, currentAccountRetryCount, maxSameAccountRetries, excludedAccountIds.Count);

                            if (retryPolicy.RequestRejected)
                            {
                                rejectedRequest = RouteTerminalError.UpstreamNormalized(proxyResponse.StatusCode,
                                    proxyResponse.ErrorBody, proxyResponse.Headers.GetValueOrDefault("Content-Type")?.FirstOrDefault())
                                    with { PreserveBody = true };
                                attemptStatusDesc = $"Upstream rejected request ({proxyResponse.StatusCode})";
                                if (instruction == FailureInstruction.SwitchAccount && maxCandidateAttempts > 1)
                                {
                                    shouldSwitchAccount = true;
                                    break;
                                }
                                return await ReturnRejectionAsync(rejectedRequest);
                            }

                            switch (instruction)
                            {
                                case FailureInstruction.RetrySameAccount:
                                    if (retryPolicy.RetryType == RetryType.RetrySameAccountWithDowngrade)
                                    {
                                        degradationLevel++;
                                        attemptStatusDesc = $"Retry with fallback level {degradationLevel} (status: {httpStatusCode}, Retry {currentAccountRetryCount})" + (attemptStatusDesc != null ? $": {attemptStatusDesc}" : "");
                                    }
                                    else
                                    {
                                        attemptStatusDesc = $"Retry {currentAccountRetryCount} after {httpStatusCode} in {retryAfter.TotalMilliseconds}ms" + (attemptStatusDesc != null ? $": {attemptStatusDesc}" : "");
                                    }
                                    await Task.Delay(retryAfter, cancellationToken);
                                    currentAccountRetryCount++;
                                    break;

                                case FailureInstruction.SwitchAccount:
                                    await HandleFailureAsync(new HandleFailureInputDto(selectResult.AccountToken.Id, httpStatusCode!.Value, proxyResponse.ErrorBody, downContext.ResolvedModelId ?? downContext.ModelId, upContext.MappedModelId ?? downContext.ResolvedModelId ?? downContext.ModelId, retryPolicy), cancellationToken);
                                    shouldSwitchAccount = true;
                                    attemptStatusDesc = $"Switching unavailable account '{selectResult.AccountToken.Name}' after status {httpStatusCode}" + (attemptStatusDesc != null ? $": {attemptStatusDesc}" : "");
                                    break;

                                case FailureInstruction.Fail:
                                    if (retryPolicy.RetryType != RetryType.UnsupportedEndpoint)
                                    {
                                        await HandleFailureAsync(new HandleFailureInputDto(selectResult.AccountToken.Id, httpStatusCode!.Value, proxyResponse.ErrorBody, downContext.ResolvedModelId ?? downContext.ModelId, upContext.MappedModelId ?? downContext.ResolvedModelId ?? downContext.ModelId, retryPolicy), cancellationToken);
                                    }
                                    attemptStatusDesc = retryPolicy.RetryType == RetryType.UnsupportedEndpoint
                                        ? $"Unsupported endpoint ({httpStatusCode}), forwarding response"
                                        : $"Request failed ({httpStatusCode}), no retries remaining";
                                    finalStatusDescription = attemptStatusDesc;
                                    finalDownStatusCode = httpStatusCode;
                                    downResponseBody = LoggingSubBody(await responseHandler.OnTerminalErrorAsync(
                                        RouteTerminalError.UpstreamNormalized(httpStatusCode ?? 500, proxyResponse.ErrorBody,
                                            proxyResponse.Headers.GetValueOrDefault("Content-Type")?.FirstOrDefault()),
                                        cancellationToken), force: true);
                                    return false;
                            }

                            if (!string.IsNullOrEmpty(attemptStatusDesc)) logger.LogWarning("Retrying after upstream status {StatusCode}", httpStatusCode);
                        }
                    }
                    finally
                    {
                        attemptStopwatch.Stop();
                        EnqueueAttemptEnd(
                            metadata.UsageRecordId,
                            attemptNumber,
                            httpStatusCode,
                            attemptStopwatch.ElapsedMilliseconds,
                            attemptStatus,
                            attemptStatusDesc,
                            upResponseBody,
                            loggingUpRequestHeaders,
                            loggingUpRequestBody);
                    }
                }

                if (shouldSwitchAccount)
                {
                    excludedAccountIds.Add(selectResult.AccountToken.Id);
                }
            }
        }
        catch (OperationCanceledException)
        {
            finalStatus = UsageStatus.Failed;
            finalStatusDescription = "Client disconnected";
            finalDownStatusCode ??= 499;
            logger.LogInformation("Client disconnected");
            responseHandler.AbortConnection();
        }
        catch (Exception ex)
        {
            finalStatus = UsageStatus.Failed;
            if (responseHandler.HasResponseStarted)
            {
                finalStatusDescription = ex is IOException ? $"Upstream stream interrupted: {ex.Message}" : $"Proxy forwarding failed: {ex.Message}";
                finalDownStatusCode ??= 200;
                logger.LogWarning("Relay request failed with {ErrorType}", ex.GetType().Name);
                responseHandler.AbortConnection();
                return false;
            }
            else
            {
                finalStatusDescription = $"Relay error: {ex.Message}";
                finalDownStatusCode = ResolveInternalExceptionStatusCode(ex);
                logger.LogWarning("Relay request failed with {ErrorType}", ex.GetType().Name);
            }

            downResponseBody = LoggingSubBody(await responseHandler.OnTerminalErrorAsync(
                RouteTerminalError.InternalException(ex, finalDownStatusCode ?? 500, finalStatusDescription),
                cancellationToken), force: true);
        }
        finally
        {
            overallStopwatch.Stop();
            usageRecordQueue.TryEnqueue(new UsageRecordEndItem(
                UsageRecordId: metadata.UsageRecordId,
                Duration: overallStopwatch.ElapsedMilliseconds,
                Status: finalStatus,
                StatusDescription: finalStatusDescription,
                DownResponseBody: downResponseBody,
                InputTokens: finalUsage?.InputTokens,
                OutputTokens: finalUsage?.OutputTokens,
                CacheReadTokens: finalUsage?.CacheReadTokens,
                CacheCreationTokens: finalUsage?.CacheCreationTokens,
                AttemptCount: attemptNumber,
                DownStatusCode: finalDownStatusCode,
                DownRequestHeaders: null,
                DownRequestBody: null,
                InputIncludesCacheRead: finalUsage?.InputIncludesCacheRead ?? false
            ));
        }

        return finalStatus == UsageStatus.Success;
    }

    private async Task<RouteAccountSchedulingResult> SelectRouteAccountAsync(
        IReadOnlyList<RouteAccountSchedulingGroup> candidateGroups,
        string sessionHash,
        string? modelId,
        Dictionary<string, string> downHeaders,
        IReadOnlyCollection<Guid> excludedAccountIds,
        CancellationToken cancellationToken)
    {
        if (excludedAccountIds.Count >= _schedulingOptions.MaxAccountSwitches)
        {
            throw new BusinessException(RelayErrorCodes.Unavailable, RelayText.Get("SwitchLimit", _schedulingOptions.MaxAccountSwitches, modelId));
        }

        var candidateAccountIds = candidateGroups
            .SelectMany(group => group.CandidateRelations)
            .Select(relation => relation.AccountTokenId)
            .Where(accountId => !excludedAccountIds.Contains(accountId))
            .Distinct()
            .ToList();

        var concurrencyCountsTask = concurrencyStrategy.GetConcurrencyCountsAsync(candidateAccountIds);
        var rateLimitedIdsTask = rateLimitDomainService.GetRateLimitedAccountIdsAsync(candidateAccountIds, cancellationToken);
        await Task.WhenAll(concurrencyCountsTask, rateLimitedIdsTask);

        var schedulingContext = new RouteAccountSchedulingContext(sessionHash, modelId, excludedAccountIds);
        var schedulingState = new RouteAccountSchedulingStateSnapshot(
            concurrencyCountsTask.Result,
            rateLimitedIdsTask.Result);

        var result = await routeAccountSchedulingDomainService.ResolveBestAccountAsync(
            candidateGroups,
            schedulingContext,
            schedulingState,
            cancellationToken);

        if (result != null)
        {
            return result;
        }

        // 候选耗尽：区分"模型未开通(404)"与"临时不可用(503)"。
        // 支持性判断覆盖全部候选账号（含被排除/冷却中的），模型是否开通与临时状态无关。
        var anyAccountSupportsModel = string.IsNullOrEmpty(modelId);
        if (!anyAccountSupportsModel)
        {
            foreach (var account in candidateGroups
                         .SelectMany(group => group.CandidateRelations)
                         .Select(relation => relation.AccountToken)
                         .Where(account => account != null)
                         .DistinctBy(account => account!.Id))
            {
                if (await accountTokenDomainService.IsModelSupportedAsync(account!, modelId!, cancellationToken))
                {
                    anyAccountSupportsModel = true;
                    break;
                }
            }
        }

        throw CreateNoAccountForModelException(anyAccountSupportsModel, modelId);
    }

    /// <summary>
    /// 候选账号耗尽时的异常分类：模型无人支持返回 404（不应重试），
    /// 有账号支持但临时不可用返回 503（可重试）。
    /// </summary>
    internal static Exception CreateNoAccountForModelException(bool anyAccountSupportsModel, string? modelId)
    {
        return anyAccountSupportsModel
            ? new BusinessException(RelayErrorCodes.Unavailable, RelayText.Get("NoAccount", modelId))
            : new BusinessException(RelayErrorCodes.NotFound, RelayText.Get("ModelNotFound", modelId));
    }

    private async Task<IReadOnlyList<RouteAccountSchedulingGroup>> BuildSchedulingGroupsAsync(
        IReadOnlyList<(ProviderGroup Group, int Priority)> groups,
        IReadOnlyList<(Provider Provider, AuthMethod AuthMethod)>? allowedCombinations,
        CancellationToken cancellationToken)
    {
        if (groups.Count == 0)
        {
            return [];
        }

        var groupIds = groups.Select(x => x.Group.Id).Distinct().ToList();
        var relations = await relationRepository.GetCandidatesByGroupIdsAsync(
            groupIds,
            allowedCombinations?.ToList(),
            cancellationToken);

        var relationsByGroupId = relations
            .GroupBy(x => x.ProviderGroupId)
            .ToDictionary(x => x.Key, x => (IReadOnlyList<ProviderGroupAccountRelation>)x.ToList());

        return groups
            .Where(x => relationsByGroupId.ContainsKey(x.Group.Id))
            .Select(x => new RouteAccountSchedulingGroup(
                x.Group,
                relationsByGroupId[x.Group.Id],
                x.Priority))
            .ToList();
    }

    private async Task<(bool IsStreamCrash, bool IsTerminalFailure, string? StatusDesc, ResponseUsage? Usage, ModelErrorAnalysisResult? ErrorAnalysis)> HandleSuccessResponseAsync(
        IRouteResponseHandler responseHandler,
        ProxyResponse proxyResponse,
        Guid accountTokenId,
        string? upModelId,
        bool isCheckStreamHealth,
        StringBuilder tempUpBody,
        StringBuilder tempDownBody,
        bool forceBodyCapture,
        CancellationToken ct)
    {
        bool headersWritten = false;
        bool isStreamCrash = false;
        bool isTerminalFailure = false;
        string? statusDesc = null;
        ResponseUsage? usage = null;
        ModelErrorAnalysisResult? errorAnalysis = null;
        var bufferedEvents = new List<(StreamEvent Event, byte[]? Bytes)>();

        if (!isCheckStreamHealth && !proxyResponse.IsJson)
        {
            await HandleSuccessAsync(accountTokenId, upModelId, ct);
            await responseHandler.OnHeadersReadyAsync(proxyResponse.StatusCode, proxyResponse.Headers, ct);
            headersWritten = true;
        }

        try
        {
            await foreach (var evt in proxyResponse.Events!.WithCancellation(ct))
            {
                if (evt.IsComplete && evt.Usage != null)
                    usage = evt.Usage;

                // 开启流健康检查时，首个有效输出前的错误仍交给下方重试逻辑，不能提前写出响应头。
                if (!headersWritten && !isCheckStreamHealth)
                {
                    if (evt.IsTerminalFailure)
                    {
                        isTerminalFailure = true;
                        statusDesc = "Upstream response failed or cancelled";
                    }
                    else
                    {
                        await HandleSuccessAsync(accountTokenId, upModelId, ct);
                    }
                    await responseHandler.OnHeadersReadyAsync(proxyResponse.StatusCode, proxyResponse.Headers, ct);
                    headersWritten = true;
                }

                if (isCheckStreamHealth && !headersWritten)
                {
                    if (evt.Type == StreamEventType.Error)
                    {
                        isStreamCrash = true;
                        errorAnalysis = accountRetryStrategyDomainService.AnalyzePreCommitStreamFailure(
                            isEmptyStream: false,
                            isHealthCheckError: true,
                            isIoException: false,
                            detail: $"Stream error event '{evt.Content ?? "unknown"}'");
                        statusDesc = errorAnalysis.Description;
                        AppendBodyLog(tempUpBody, evt.OriginalBytes, forceBodyCapture);
                        break;
                    }

                    if (evt.HasOutput)
                    {
                        await HandleSuccessAsync(accountTokenId, upModelId, ct);
                        await responseHandler.OnHeadersReadyAsync(proxyResponse.StatusCode, proxyResponse.Headers, ct);
                        headersWritten = true;

                        foreach (var bufferedEvent in bufferedEvents)
                        {
                            AppendBodyLog(tempDownBody, bufferedEvent.Bytes, forceBodyCapture);
                            await responseHandler.OnDataAsync(bufferedEvent.Event, bufferedEvent.Bytes, ct);
                        }
                        bufferedEvents.Clear();
                    }
                }

                var bytesToForward = evt.ConvertedBytes ?? evt.OriginalBytes;
                if (!responseHandler.ShouldHandle(evt, bytesToForward)) continue;

                AppendBodyLog(tempUpBody, evt.OriginalBytes, forceBodyCapture);

                if (isCheckStreamHealth && !headersWritten)
                {
                    bufferedEvents.Add((evt, bytesToForward));
                }
                else
                {
                    AppendBodyLog(tempDownBody, bytesToForward, forceBodyCapture);
                    await responseHandler.OnDataAsync(evt, bytesToForward, ct);
                }
            }

            if (isCheckStreamHealth && !headersWritten && !isStreamCrash)
            {
                isStreamCrash = true;
                errorAnalysis = accountRetryStrategyDomainService.AnalyzePreCommitStreamFailure(
                    isEmptyStream: true,
                    isHealthCheckError: false,
                    isIoException: false);
                statusDesc = errorAnalysis.Description;
            }

            if (isStreamCrash)
            {
                logger.LogWarning("Upstream stream failed before delivery");
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            if (responseHandler.HasResponseStarted)
            {
                throw;
            }

            isStreamCrash = true;
            errorAnalysis = accountRetryStrategyDomainService.AnalyzePreCommitStreamFailure(
                isEmptyStream: false,
                isHealthCheckError: false,
                isIoException: ex is IOException,
                detail: ex.Message);
            statusDesc = errorAnalysis.Description;
            logger.LogWarning("Stream failed with {ErrorType}", ex.GetType().Name);
        }

        return (isStreamCrash, isTerminalFailure, statusDesc, usage, errorAnalysis);
    }

    private void AppendBodyLog(StringBuilder target, byte[]? data, bool force = false)
    {
        if (data == null) return;
        if (!force && !_loggingOptions.IsBodyLoggingEnabled) return;
        if (target.Length >= _loggingOptions.MaxBodyLength) return;
        var maxLength = _loggingOptions.MaxBodyLength - target.Length;
        var length = Math.Min(data.Length, maxLength);
        target.Append(Encoding.UTF8.GetString(data, 0, length));
        if (data.Length > maxLength) target.Append("...[Truncated]");
    }

    private string? LoggingSubBody(string? sourceStr, bool force = false)
    {
        if (string.IsNullOrEmpty(sourceStr)) return sourceStr;
        if (!force && !_loggingOptions.IsBodyLoggingEnabled) return null;
        var length = Math.Min(sourceStr.Length, _loggingOptions.MaxBodyLength);
        var content = sourceStr[..length];
        return sourceStr.Length > _loggingOptions.MaxBodyLength ? content + "...[Truncated]" : content;
    }

    private static string? CaptureHeaders(Dictionary<string, string> headers)
    {
        var filtered = headers
            .Where(h => !UsageRedaction.IsSensitive(h.Key))
            .Select(h => $"{h.Key}: {h.Value}");

        return string.Join("\n", filtered);
    }

    private void EnqueueAttemptStart(
        Guid usageRecordId,
        int attemptNumber,
        SelectAccountResultDto selectResult,
        string? upModelId,
        string? upUserAgent,
        string? upRequestUrl,
        string? upRequestHeaders,
        string? upRequestBody)
    {
        usageRecordQueue.TryEnqueue(new UsageRecordAttemptStartItem(
            UsageRecordId: usageRecordId,
            AttemptNumber: attemptNumber,
            AccountTokenId: selectResult.AccountToken.Id,
            AccountTokenName: selectResult.AccountToken.Name,
            Provider: selectResult.AccountToken.Provider,
            AuthMethod: selectResult.AccountToken.AuthMethod,
            ProviderGroupId: selectResult.ProviderGroupId,
            ProviderGroupName: selectResult.ProviderGroupName,
            GroupRateMultiplier: selectResult.GroupRateMultiplier,
            UpModelId: upModelId,
            UpUserAgent: upUserAgent,
            UpRequestUrl: upRequestUrl,
            UpRequestHeaders: upRequestHeaders,
            UpRequestBody: upRequestBody
        ));
    }

    private void EnqueueAttemptStart(
        Guid usageRecordId,
        int attemptNumber,
        AccountToken accountToken,
        ProviderGroup providerGroup,
        string? upModelId,
        string? upUserAgent,
        string? upRequestUrl,
        string? upRequestHeaders,
        string? upRequestBody)
    {
        usageRecordQueue.TryEnqueue(new UsageRecordAttemptStartItem(
            UsageRecordId: usageRecordId,
            AttemptNumber: attemptNumber,
            AccountTokenId: accountToken.Id,
            AccountTokenName: accountToken.Name,
            Provider: accountToken.Provider,
            AuthMethod: accountToken.AuthMethod,
            ProviderGroupId: providerGroup.Id,
            ProviderGroupName: providerGroup.Name,
            GroupRateMultiplier: providerGroup.RateMultiplier,
            UpModelId: upModelId,
            UpUserAgent: upUserAgent,
            UpRequestUrl: upRequestUrl,
            UpRequestHeaders: upRequestHeaders,
            UpRequestBody: upRequestBody
        ));
    }

    private void EnqueueAttemptEnd(
        Guid usageRecordId,
        int attemptNumber,
        int? upStatusCode,
        long durationMs,
        UsageStatus status,
        string? statusDescription,
        string? upResponseBody,
        string? upRequestHeaders,
        string? upRequestBody)
    {
        usageRecordQueue.TryEnqueue(new UsageRecordAttemptEndItem(
            UsageRecordId: usageRecordId,
            AttemptNumber: attemptNumber,
            UpStatusCode: upStatusCode,
            DurationMs: durationMs,
            Status: status,
            StatusDescription: statusDescription,
            UpResponseBody: upResponseBody,
            UpRequestHeaders: upRequestHeaders,
            UpRequestBody: upRequestBody
        ));
    }

    private async Task HandleSuccessAsync(
        Guid accountId,
        string? upModelId,
        CancellationToken cancellationToken = default)
    {
        var account = await accountRepository.GetByIdAsync(accountId, cancellationToken);
        if (account == null) return;

        if (account.RateLimitScope == RateLimitScope.Model && !string.IsNullOrWhiteSpace(upModelId))
        {
            await rateLimitDomainService.ClearModelBackoffCountAsync(accountId, upModelId, cancellationToken);
            await rateLimitDomainService.ClearModelLockAsync(accountId, upModelId, cancellationToken);

            if (account.ClearModelRateLimit(upModelId))
            {
                await accountRepository.UpdateAsync(account, cancellationToken);
            }

            return;
        }

        await rateLimitDomainService.ClearBackoffCountAsync(accountId, cancellationToken);

        if (account.ResetStatus())
        {
            await accountRepository.UpdateAsync(account, cancellationToken);
        }
    }

    private async Task HandleFailureAsync(
        HandleFailureInputDto input,
        CancellationToken cancellationToken = default)
    {
        var account = await accountRepository.GetByIdAsync(input.AccountId, cancellationToken);
        if (account == null) return;

        // 调用领域服务执行熔断/禁用
        await accountResultHandlerDomainService.HandleFailureAsync(
            account,
            input.StatusCode,
            input.ErrorContent,
            input.ErrorAnalysis.RetryType is RetryType.RetrySameAccount or RetryType.RetrySameAccountWithDowngrade,
            input.ErrorAnalysis.RetryAfter,
            input.DownModelId,
            input.UpModelId,
            cancellationToken);

        await accountRepository.UpdateAsync(account, cancellationToken);
    }

    private async Task<ConcurrencySlot> TryAcquireReadySlotAsync(
        SelectAccountResultDto selectResult,
        Guid activeRequestId,
        CancellationToken cancellationToken = default)
    {
        // 1. 熔断与限流检查
        if (await rateLimitDomainService.IsRateLimitedAsync(selectResult.AccountToken.Id, cancellationToken))
        {
            var description = $"Skipping rate limited account '{selectResult.AccountToken.Name}'";
            logger.LogDebug("Skipping account {AccountName} after concurrent circuit break", selectResult.AccountToken.Name);
            return new ConcurrencySlot(false, failureDescription: description);
        }

        // 2. 尝试获取并发槽位
        bool acquired = await concurrencyStrategy.AcquireSlotAsync(
            selectResult.AccountToken.Id, activeRequestId, selectResult.WaitPlan.MaxConcurrency, cancellationToken);

        if (acquired) return new ConcurrencySlot(true, () => concurrencyStrategy.ReleaseSlotAsync(selectResult.AccountToken.Id, activeRequestId));
        if (accountRetryStrategyDomainService.DetermineConcurrencyFailureInstruction(
            selectResult.WaitPlan.ShouldWait,
            waitQueueFull: false,
            waitTimedOut: false) == FailureInstruction.SwitchAccount)
        {
            return new ConcurrencySlot(false,
                failureDescription: $"No free slots on '{selectResult.AccountToken.Name}'");
        }

        // 3. 进入等待队列
        var maxWait = selectResult.WaitPlan.MaxConcurrency + _schedulingOptions.WaitQueueBufferSize;
        if (!await concurrencyStrategy.IncrementWaitCountAsync(selectResult.AccountToken.Id, maxWait, cancellationToken))
        {
            var instruction = accountRetryStrategyDomainService.DetermineConcurrencyFailureInstruction(
                selectResult.WaitPlan.ShouldWait,
                waitQueueFull: true,
                waitTimedOut: false);
            if (instruction == FailureInstruction.SwitchAccount)
            {
                logger.LogDebug("Switching account after queue filled on {AccountName}", selectResult.AccountToken.Name);
                return new ConcurrencySlot(false,
                    failureDescription: $"Queue full for '{selectResult.AccountToken.Name}'");
            }

            throw new BusinessException(RelayErrorCodes.Unavailable, RelayText.Get("QueueFull"));
        }

        try
        {
            acquired = await concurrencyStrategy.WaitForSlotAsync(
                selectResult.AccountToken.Id,
                activeRequestId,
                selectResult.WaitPlan.MaxConcurrency,
                selectResult.WaitPlan.Timeout,
                cancellationToken);
        }
        finally
        {
            await concurrencyStrategy.DecrementWaitCountAsync(selectResult.AccountToken.Id, cancellationToken);
        }

        if (!acquired)
        {
            var instruction = accountRetryStrategyDomainService.DetermineConcurrencyFailureInstruction(
                selectResult.WaitPlan.ShouldWait,
                waitQueueFull: false,
                waitTimedOut: true);
            if (instruction == FailureInstruction.SwitchAccount)
            {
                logger.LogDebug("Switching account after slot timeout on {AccountName}", selectResult.AccountToken.Name);
                return new ConcurrencySlot(false,
                    failureDescription: $"Timed out waiting for '{selectResult.AccountToken.Name}'");
            }

            throw new BusinessException(RelayErrorCodes.Unavailable, RelayText.Get("QueueTimeout"));
        }

        return new ConcurrencySlot(true, () => concurrencyStrategy.ReleaseSlotAsync(selectResult.AccountToken.Id, activeRequestId));
    }

    private (FailureInstruction Instruction, TimeSpan RetryDelay) DetermineFailureInstruction(
        ModelErrorAnalysisResult retryPolicy,
        int currentRetryCount,
        int maxRetries,
        int accountSwitchCount)
    {
        return accountRetryStrategyDomainService.DetermineFailureInstruction(
            retryPolicy, currentRetryCount, maxRetries, accountSwitchCount);
    }

    private static int ResolveInternalExceptionStatusCode(Exception exception)
    {
        return exception switch
        {
            BusinessException { Code: RelayErrorCodes.NotFound } => 404,
            BusinessException { Code: RelayErrorCodes.Unauthenticated } => 401,
            BusinessException { Code: RelayErrorCodes.Forbidden } => 403,
            BusinessException { Code: RelayErrorCodes.Unavailable or RelayErrorCodes.ProviderOAuthConfiguration } => 503,
            BusinessException => 400,
            OperationCanceledException { InnerException: TimeoutException } => 503,
            TimeoutException => 503,
            HttpRequestException => 503,
            _ => 500
        };
    }

    /// <inheritdoc/>
    public async Task<ProxyModelsOutputDto> GetProxyModelsAsync(
        Guid apiKeyId,
        string responseFormat,
        CancellationToken cancellationToken = default)
    {
        // 1. 获取 APIKey 绑定的所有分组 ID（仅需外键，无需加载导航属性）
        var bindingQuery = await apiKeyProviderGroupBindingRepository.GetQueryableAsync(cancellationToken);
        var groupIds = await queryableAsyncExecuter.ToListAsync(
            bindingQuery.Where(b => b.ApiKeyId == apiKeyId).Select(b => b.ProviderGroupId).Distinct(),
            cancellationToken);
        if (groupIds.Count == 0)
        {
            return BuildEmptyResponse(responseFormat);
        }

        // 2. 批量获取所有分组下的活跃账号（已包含 AccountToken 导航属性）
        var relations = await relationRepository.GetCandidatesByGroupIdsAsync(
            groupIds, cancellationToken: cancellationToken);

        var accounts = relations
            .Where(r => r.AccountToken != null && r.AccountToken.IsAvailable())
            .Select(r => r.AccountToken!)
            .DistinctBy(a => a.Id)
            .ToList();

        // 3. 按请求协议过滤账号
        var filtered = FilterAccountsByFormat(accounts, responseFormat);

        // 4. 聚合模型 ID（仅读缓存，不发起上游请求）
        var modelIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var account in filtered)
        {
            var ids = await accountModelResolver.ResolveExposedModelIdsAsync(account, cancellationToken);
            foreach (var id in ids) modelIds.Add(id);
        }

        logger.LogDebug(
            "GetProxyModelsAsync: ApiKeyId={ApiKeyId}, Format={Format}, Groups={Groups}, Accounts={Accounts}, Models={Models}",
            apiKeyId, responseFormat, groupIds.Count, filtered.Count, modelIds.Count);

        // 5. 按协议格式组装响应
        return responseFormat == "anthropic"
            ? ProxyModelsResponseFactory.CreateAnthropic(modelIds)
            : ProxyModelsResponseFactory.CreateOpenAi(modelIds);
    }

    private static List<AccountToken> FilterAccountsByFormat(
        List<AccountToken> accounts, string format) => format switch
    {
        "anthropic" => accounts.Where(a => a.Provider is Provider.Claude).ToList(),
        "gemini"    => accounts.Where(a => a.Provider is Provider.Gemini).ToList(),
        _           => accounts.Where(a => a.Provider is Provider.OpenAI or Provider.OpenAICompatible or Provider.Antigravity).ToList()
    };

    private static ProxyModelsOutputDto BuildEmptyResponse(string format) =>
        format == "anthropic"
            ? ProxyModelsResponseFactory.CreateAnthropic([])
            : ProxyModelsResponseFactory.CreateOpenAi([]);
}
