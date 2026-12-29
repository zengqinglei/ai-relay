using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using Leistd.Data.Querying;
using Leistd.UnitOfWork;
using Leistd.Authorization.Checking;
using Leistd.Security.Users;
using AiRelay.Domain.ProviderGroups.Repositories;
using AiRelay.Application.Shared.Paging;
using AiRelay.Application.ProviderAccounts.Dtos;
using AiRelay.Domain.ProviderAccounts.DomainServices;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.ProviderGroups.DomainServices;
using AiRelay.Domain.ProviderGroups.DomainServices.SchedulingStrategy.AccountConcurrencyStrategy;
using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.Shared.ExternalServices.ModelClient;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider;
using AiRelay.Domain.Shared.ExternalServices.ModelProvider.Dto;
using AiRelay.Domain.Shared.OAuth.Authorize;
using Leistd.Ddd.Application.AppServices;
using Leistd.Data.Paging;
using Leistd.Ddd.Domain.Repositories;
using Leistd.ExceptionHandling;
using AiRelay.Domain.Shared.Errors;
using Leistd.ObjectMapping.Abstractions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using System.Runtime.CompilerServices;

namespace AiRelay.Application.ProviderAccounts.AppServices;

/// <summary>
/// 账户令牌应用服务
/// </summary>
public class AccountTokenAppService(
    IUnitOfWorkManager unitOfWorkManager,
    IPermissionChecker permissionChecker,
    ICurrentUser currentUser,
    IProviderGroupRepository groups,
    IOperationRecorder operationRecorder,
    IRepository<AccountToken, Guid> accountTokenRepository,
    IRepository<ProviderGroupAccountRelation, Guid> relationRepository,
    AccountTokenDomainService accountTokenDomainService,
    ProviderGroupDomainService providerGroupDomainService,
    IChatModelHandlerFactory chatModelHandlerFactory,
    AccountRateLimitDomainService accountRateLimitDomainService,
    AccountModelResolverDomainService accountModelResolver,
    IModelProvider modelProvider,
    ILogger<AccountTokenAppService> logger,
    IObjectMapper objectMapper,
    IQueryableAsyncExecuter asyncExecuter,
    IServiceProvider serviceProvider,
    IOAuthSessionManager oauthSessionManager,
    IConcurrencyStrategy concurrencyStrategy) : BaseAppService(), IAccountTokenAppService
{
    public async Task<OAuthUrlOutputDto> GetOAuthUrlAsync(GetAuthUrlInputDto input, CancellationToken cancellationToken = default)
    {
        var scope = await AuthorizationScopeAsync(input.Provider, input.AccountId, cancellationToken);
        if (input.AccountId is { } id)
        {
            var account = await accountTokenRepository.GetByIdAsync(id, cancellationToken);
            if (account == null || account.Provider != input.Provider || account.AuthMethod != AuthMethod.OAuth)
                throw InvalidOAuthSession();
        }

        // 1. 获取 OAuth Provider
        var provider = serviceProvider.GetKeyedService<IOAuthProvider>(input.Provider);
        if (provider == null)
            throw new BusinessException(RelayErrorCodes.NotFound, $"OAuth unsupported for {input.Provider}");

        // 2. 生成 PKCE 参数
        var session = new OAuthSession
        {
            State = Guid.NewGuid().ToString("N"),
            CodeVerifier = GenerateCodeVerifier()
        };

        // 3. 存储会话 (关联 Verifier)
        var sessionId = await oauthSessionManager.CreateSessionAsync(scope, session, cancellationToken);

        // 4. 生成 Code Challenge
        var codeChallenge = GenerateCodeChallenge(session.CodeVerifier);

        // 5. 生成授权 URL
        var authUrl = provider.GetAuthorizationUrl(input.Provider, session.State, codeChallenge);

        return new OAuthUrlOutputDto
        {
            AuthUrl = authUrl,
            SessionId = sessionId
        };
    }

    private static string GenerateCodeVerifier()
    {
        // 简单实现: 32字节随机数的 Base64URL
        var bytes = new byte[32];
        using var rng = System.Security.Cryptography.RandomNumberGenerator.Create();
        rng.GetBytes(bytes);
        return Base64UrlEncode(bytes);
    }

    private static string GenerateCodeChallenge(string verifier)
    {
        using var sha256 = System.Security.Cryptography.SHA256.Create();
        var challengeBytes = sha256.ComputeHash(System.Text.Encoding.ASCII.GetBytes(verifier));
        return Base64UrlEncode(challengeBytes);
    }

    private static string Base64UrlEncode(byte[] bytes)
    {
        return Convert.ToBase64String(bytes)
            .Replace('+', '-')
            .Replace('/', '_')
            .TrimEnd('=');
    }

    public async IAsyncEnumerable<StreamEvent> DebugModelAsync(
        Guid id,
        ChatMessageInputDto input,
        [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        var accountToken = await accountTokenRepository.GetByIdAsync(id, cancellationToken)
            ?? throw new BusinessException(RelayErrorCodes.NotFound, $"Account not found: {id}");
        yield return new StreamEvent
        {
            Type = StreamEventType.System,
            Content = $"Testing {accountToken.Provider}-{accountToken.AuthMethod} account {accountToken.Name} ..."
        };

        await accountTokenDomainService.RefreshTokenIfNeededAsync(accountToken, cancellationToken);

        var handler = chatModelHandlerFactory.CreateHandler(
            accountToken.Provider,
            accountToken.AuthMethod,
            accountToken.AccessToken!,
            accountToken.BaseUrl,
            accountToken.ExtraProperties,
            shouldMimicOfficialClient: accountToken.AllowOfficialClientMimic,
            modelWhites: accountToken.ModelWhites,
            modelMapping: accountToken.ModelMapping);

        var downContext = handler.CreateChatDownContext(new ChatDownContextInput(
            input.ModelId,
            Guid.CreateVersion7().ToString("N"),
            [
                new ChatDownContextMessageInput(ChatDownContextMessageRole.User, input.Message)
            ]));
        var upContext = await handler.ProcessRequestContextAsync(downContext, 0, cancellationToken);

        var mappedModel = upContext.MappedModelId == downContext.ModelId
            ? input.ModelId
            : $"{input.ModelId} --> {upContext.MappedModelId}";
        yield return new StreamEvent { Type = StreamEventType.System, Content = $"Testing model {mappedModel}" };

        var proxyResponse = await handler.SendChatRequestAsync(upContext, downContext, isStreaming: true, ct: cancellationToken);

        if (!proxyResponse.IsSuccess)
        {
            yield return new StreamEvent
            {
                Type = StreamEventType.Error,
                Content = $"API error {proxyResponse.StatusCode}",
                IsComplete = true
            };
            yield break;
        }

        bool healthCheckPassed = !accountToken.IsCheckStreamHealth;

        await foreach (var evt in proxyResponse.Events!.WithCancellation(cancellationToken))
        {
            if (!healthCheckPassed)
            {
                if (evt.Type == StreamEventType.Error)
                {
                    yield return new StreamEvent
                    {
                        Type = StreamEventType.Error,
                        Content = $"Upstream stream failed",
                        IsComplete = true
                    };
                    yield break;
                }

                if (evt.HasOutput)
                {
                    healthCheckPassed = true;
                }
            }

            // 在测试模式下，过滤掉 Fast-Pass 产生的纯网络分发帧，仅推送有业务文本或状态的帧给前端
            if (evt.Content != null || evt.Type == StreamEventType.Error || evt.IsComplete || evt.Usage != null)
            {
                yield return evt;
            }
        }

        if (!healthCheckPassed)
        {
            yield return new StreamEvent
            {
                Type = StreamEventType.Error,
                Content = "Empty upstream stream",
                IsComplete = true
            };
        }
    }

    public async Task<IReadOnlyList<ModelOptionOutputDto>> GetAvailableModelsAsync(
        Provider provider,
        Guid? accountId = null,
        CancellationToken cancellationToken = default)
    {
        AccountToken? accountToken = null;
        if (accountId.HasValue)
        {
            accountToken = await accountTokenRepository.GetByIdAsync(accountId.Value, cancellationToken)
                ?? throw new BusinessException(RelayErrorCodes.NotFound, $"Account not found: {accountId}");
        }

        // 委托共享服务解析模型列表，内部封装白名单→映射→上游拉取→静态内建优先级
        if (accountToken != null)
        {
            var modelIds = await accountModelResolver.ResolveExposedModelIdsAsync(
                accountToken, cancellationToken);

            var baselineModels = modelProvider.GetAvailableModels(accountToken.Provider);
            var baselineLookup = baselineModels.ToDictionary(m => m.Value, StringComparer.OrdinalIgnoreCase);

            var result = modelIds
                .Select(id => baselineLookup.TryGetValue(id, out var baseline)
                    ? baseline
                    : new ModelOption(id, id))
                .Distinct()
                .ToList();

            return objectMapper.Map<IReadOnlyList<ModelOption>, IReadOnlyList<ModelOptionOutputDto>>(result);
        }

        // 未指定账号时直接返回静态基准模型
        var fallbackModels = modelProvider.GetAvailableModels(provider)
            .Where(m => !m.Value.Contains('*')).ToList();
        return objectMapper.Map<IReadOnlyList<ModelOption>, IReadOnlyList<ModelOptionOutputDto>>(fallbackModels);
    }

    private static IReadOnlyList<ModelOption> BuildWhitelistModelOptions(
        IReadOnlyList<string> whitelist,
        IReadOnlyList<ModelOption> baselineModels,
        IReadOnlyDictionary<string, ModelOption> baselineLookup)
    {
        var result = new List<ModelOption>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var entry in whitelist)
        {
            if (entry.Contains('*'))
            {
                foreach (var baseline in baselineModels.Where(model => IsPatternMatch(model.Value, entry)))
                {
                    if (seen.Add(baseline.Value))
                    {
                        result.Add(baseline);
                    }
                }

                continue;
            }

            if (baselineLookup.TryGetValue(entry, out var baselineModel))
            {
                if (seen.Add(baselineModel.Value))
                {
                    result.Add(baselineModel);
                }

                continue;
            }

            if (seen.Add(entry))
            {
                result.Add(new ModelOption(entry, entry));
            }
        }

        return result;
    }

    private static bool IsPatternMatch(string text, string pattern)
    {
        var parts = pattern.Split('*');
        var pos = 0;

        for (var i = 0; i < parts.Length; i++)
        {
            var part = parts[i];
            if (string.IsNullOrEmpty(part))
            {
                continue;
            }

            var idx = text.IndexOf(part, pos, StringComparison.OrdinalIgnoreCase);
            if (idx < 0)
            {
                return false;
            }

            if (i == 0 && idx != 0)
            {
                return false;
            }

            pos = idx + part.Length;
        }

        return string.IsNullOrEmpty(parts[^1]) || pos == text.Length;
    }

    public async Task<PagedResult<AccountTokenOutputDto>> GetPagedListAsync(
        GetAccountTokenPagedInputDto input,
        CancellationToken cancellationToken = default)
    {

        var accountQuery = await accountTokenRepository.GetQueryableAsync(cancellationToken);

        // 关键词搜索
        if (!string.IsNullOrWhiteSpace(input.Keyword))
            accountQuery = accountQuery.Where(a => a.Name.Contains(input.Keyword));

        // 平台筛选
        if (input.Provider.HasValue)
            accountQuery = accountQuery.Where(a => a.Provider == input.Provider.Value);

        if (input.AuthMethod.HasValue)
            accountQuery = accountQuery.Where(a => a.AuthMethod == input.AuthMethod.Value);

        // 状态筛选
        if (input.IsActive.HasValue)
            accountQuery = accountQuery.Where(a => a.IsActive == input.IsActive.Value);

        var providerGroupIds = ParseProviderGroupIds(string.Join(",", input.ProviderGroupIds));
        if (providerGroupIds.Count > 0 && await VisibleGroupIdsAsync(cancellationToken) is { } visible)
        {
            providerGroupIds.RemoveAll(id => !visible.Contains(id));
            if (providerGroupIds.Count == 0)
                return new PagedResult<AccountTokenOutputDto>(0, []);
        }
        if (providerGroupIds.Count > 0)
        {
            var relationQuery = await relationRepository.GetQueryableAsync(cancellationToken);
            var matchedAccountIds = await asyncExecuter.ToListAsync(
                relationQuery
                    .Where(r => providerGroupIds.Contains(r.ProviderGroupId))
                    .Select(r => r.AccountTokenId)
                    .Distinct(),
                cancellationToken);

            if (matchedAccountIds.Count == 0)
            {
                return new PagedResult<AccountTokenOutputDto>(0, []);
            }

            accountQuery = accountQuery.Where(a => matchedAccountIds.Contains(a.Id));
        }

        var sorting = input.Sorting ?? $"{nameof(AccountToken.CreationTime)} desc";
        accountQuery = accountQuery.OrderBySorting(sorting).ThenBy(x => x.Id);

        var totalCount = await asyncExecuter.CountAsync(accountQuery, cancellationToken);
        var accounts = await asyncExecuter.ToListAsync(
            accountQuery.Skip(input.Offset).Take(input.Limit),
            cancellationToken);

        if (accounts.Count == 0)
        {
            return new PagedResult<AccountTokenOutputDto>(totalCount, []);
        }

        var accountIds = accounts.Select(x => x.Id).ToList();
        var concurrencyCounts = await concurrencyStrategy.GetConcurrencyCountsAsync(accountIds, cancellationToken);
        var contextItems = new Dictionary<string, object>
        {
            ["ConcurrencyCounts"] = concurrencyCounts
        };

        var results = objectMapper.Map<List<AccountToken>, List<AccountTokenOutputDto>>(accounts, contextItems);
        await EnrichAccountOutputsAsync(accounts, results, cancellationToken);

        return new PagedResult<AccountTokenOutputDto>(totalCount, results);
    }

    public async Task<AccountTokenOutputDto> GetAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var account = await accountTokenRepository.GetByIdAsync(id, cancellationToken)
            ?? throw new BusinessException(RelayErrorCodes.NotFound, $"Account not found: {id}");

        // 预取并发数据 (避免 Resolver 中的 Sync-over-Async)
        var concurrencyCount = await concurrencyStrategy.GetConcurrencyCountAsync(id, cancellationToken);
        var contextItems = new Dictionary<string, object>
        {
            ["ConcurrencyCounts"] = new Dictionary<Guid, int> { [id] = concurrencyCount }
        };

        var result = objectMapper.Map<AccountToken, AccountTokenOutputDto>(account, contextItems);
        await EnrichAccountOutputsAsync([account], [result], cancellationToken);
        return result;
    }

    public async Task<AccountTokenOutputDto> CreateAsync(
        CreateAccountTokenInputDto input,
        CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Creating account: {Name} - {Provider}-{AuthMethod}", input.Name, input.Provider, input.AuthMethod);

        // 验证输入参数
        if (input.AuthMethod == AuthMethod.OAuth)
        {
            if (string.IsNullOrWhiteSpace(input.AuthCode) || string.IsNullOrWhiteSpace(input.SessionId))
            {
                throw new BusinessException(RelayErrorCodes.InvalidRequest, "OAuth requires both AuthCode and SessionId");
            }
        }
        else if (string.IsNullOrWhiteSpace(input.Credential))
        {
            throw new BusinessException(RelayErrorCodes.InvalidRequest, "An API key is required");
        }

        // 检查同名账户
        var existingAccounts = await accountTokenRepository.GetListAsync(
            a => a.Name == input.Name && a.Provider == input.Provider && a.AuthMethod == input.AuthMethod,
            cancellationToken);

        if (existingAccounts.Any())
            throw new BusinessException(RelayErrorCodes.InvalidRequest, $"Duplicate account for {input.Provider}({input.AuthMethod}): {input.Name}");

        // 判断凭证类型
        string? accessToken = null;
        string? refreshToken = null;
        long? expiresIn = null;
        Dictionary<string, string>? mergedExtraProperties = input.ExtraProperties != null
            ? new Dictionary<string, string>(input.ExtraProperties)
            : new Dictionary<string, string>();

        // OAuth 流程处理
        if (input.AuthMethod == AuthMethod.OAuth)
        {
            // 1. 获取 Session
            var scope = await AuthorizationScopeAsync(input.Provider, null, cancellationToken);
            var session = await oauthSessionManager.GetAndRemoveSessionAsync(scope, input.SessionId!, cancellationToken)
                ?? throw InvalidOAuthSession();

            // 2. 获取对应的 OAuth Provider
            var provider = serviceProvider.GetKeyedService<IOAuthProvider>(input.Provider);
            if (provider == null)
                throw new BusinessException(RelayErrorCodes.InvalidRequest, $"OAuth exchange unsupported for {input.Provider}");

            // 3. 交换 Token (使用 IOAuthProvider 统一接口)
            var tokenResponse = await provider.ExchangeCodeForTokenAsync(
                input.AuthCode!,
                codeVerifier: session.CodeVerifier,
                provider: input.Provider,
                cancellationToken: cancellationToken);

            refreshToken = tokenResponse.RefreshToken;
            accessToken = tokenResponse.AccessToken;
            // 注意: ExpiresIn 是 int? 秒数，accountToken 需要的是 long?
            expiresIn = tokenResponse.ExpiresIn;

            // 合并 OAuth Provider 返回的 ExtraProperties（如 chatgpt_account_id）
            if (tokenResponse.ExtraProperties != null)
            {
                foreach (var kvp in tokenResponse.ExtraProperties)
                {
                    mergedExtraProperties[kvp.Key] = kvp.Value;
                }
            }
        }
        else if (input.AuthMethod == AuthMethod.ApiKey)
        {
            // API Key 平台，credential 作为 AccessToken
            accessToken = input.Credential;
        }
        else
        {
            // Account 平台，credential 作为 RefreshToken
            refreshToken = input.Credential;
        }

        // 创建账户，领域服务预热 (刷新Token + 获取ProjectId)
        var accountToken = await accountTokenDomainService.CreateAndPrepareAsync(
            input.Provider,
            input.AuthMethod,
            input.Name,
            mergedExtraProperties,
            accessToken,
            refreshToken,
            expiresIn,
            input.BaseUrl,
            input.Description,
            input.MaxConcurrency,
            input.ModelWhites,
            input.ModelMapping,
            input.RateLimitScope,
            input.AllowOfficialClientMimic,
            input.IsCheckStreamHealth,
            input.Priority,
            input.Weight,
            cancellationToken);

        await SyncGroupsAsync(accountToken.Id, input.ProviderGroupIds, cancellationToken);

        await operationRecorder.RecordSucceededAsync(OperationRecordActions.AccountTokenCreated,
            OperationTarget.For(accountToken.Id), PermissionConstant.AccountTokens.Create, cancellationToken);
        logger.LogInformation("Created account: {Name}({Provider}-{AuthMethod})", accountToken.Name, accountToken.Provider, accountToken.AuthMethod);
        if (unitOfWorkManager.Current is { } unit)
            await unit.SaveChangesAsync(cancellationToken);
        return await GetAsync(accountToken.Id, cancellationToken);
    }

    public async Task<AccountTokenOutputDto> UpdateAsync(
        Guid id,
        UpdateAccountTokenInputDto input,
        CancellationToken cancellationToken = default)
    {
        var hasOAuthReauthorizeInput =
            !string.IsNullOrWhiteSpace(input.AuthCode) ||
            !string.IsNullOrWhiteSpace(input.SessionId);
        var accountToken = await accountTokenRepository.GetByIdAsync(id, cancellationToken)
            ?? throw (hasOAuthReauthorizeInput ? InvalidOAuthSession()
                : new BusinessException(RelayErrorCodes.NotFound, $"Account not found: {id}"));

        logger.LogInformation("Updating account: {Name}({Provider}-{AuthMethod})", accountToken.Name, accountToken.Provider, accountToken.AuthMethod);

        if (hasOAuthReauthorizeInput)
        {
            if (accountToken.AuthMethod != AuthMethod.OAuth)
            {
                throw InvalidOAuthSession();
            }

            if (string.IsNullOrWhiteSpace(input.AuthCode) || string.IsNullOrWhiteSpace(input.SessionId))
            {
                throw new BusinessException(RelayErrorCodes.InvalidRequest, "OAuth renewal requires AuthCode and SessionId");
            }
        }

        if (!string.IsNullOrWhiteSpace(input.Name) && !string.Equals(accountToken.Name, input.Name, StringComparison.Ordinal))
        {
            var duplicateAccounts = await accountTokenRepository.GetListAsync(
                a => a.Id != id && a.Name == input.Name && a.Provider == accountToken.Provider && a.AuthMethod == accountToken.AuthMethod,
                cancellationToken);

            if (duplicateAccounts.Any())
            {
                throw new BusinessException(RelayErrorCodes.InvalidRequest, $"Duplicate account for {accountToken.Provider}({accountToken.AuthMethod}): {input.Name}");
            }
        }

        Dictionary<string, string>? mergedExtraProperties = input.ExtraProperties != null
            ? new Dictionary<string, string>(input.ExtraProperties)
            : null;

        if (hasOAuthReauthorizeInput)
        {
            var scope = await AuthorizationScopeAsync(accountToken.Provider, id, cancellationToken);
            var session = await oauthSessionManager.GetAndRemoveSessionAsync(scope, input.SessionId!, cancellationToken)
                ?? throw InvalidOAuthSession();

            var provider = serviceProvider.GetKeyedService<IOAuthProvider>(accountToken.Provider);
            if (provider == null)
            {
                throw new BusinessException(RelayErrorCodes.InvalidRequest, $"OAuth exchange unsupported for {accountToken.Provider}");
            }

            var tokenResponse = await provider.ExchangeCodeForTokenAsync(
                input.AuthCode!,
                codeVerifier: session.CodeVerifier,
                provider: accountToken.Provider,
                cancellationToken: cancellationToken);

            accountToken.UpdateTokens(
                tokenResponse.AccessToken,
                tokenResponse.RefreshToken,
                tokenResponse.ExpiresIn);

            if (tokenResponse.ExtraProperties != null && tokenResponse.ExtraProperties.Count > 0)
            {
                mergedExtraProperties ??= new Dictionary<string, string>(accountToken.ExtraProperties);
                foreach (var kvp in tokenResponse.ExtraProperties)
                {
                    mergedExtraProperties[kvp.Key] = kvp.Value;
                }
            }
        }

        accountToken.Update(
            input.Name,
            input.BaseUrl,
            input.Description,
            input.MaxConcurrency,
            mergedExtraProperties,
            modelWhites: input.ModelWhites,
            modelMapping: input.ModelMapping,
            clearModelWhites: input.ModelWhites != null && input.ModelWhites.Count == 0,
            clearModelMapping: input.ModelMapping != null && input.ModelMapping.Count == 0,
            rateLimitScope: input.RateLimitScope,
            allowOfficialClientMimic: input.AllowOfficialClientMimic,
            isCheckStreamHealth: input.IsCheckStreamHealth,
            priority: input.Priority,
            weight: input.Weight);

        // 更新凭证
        if (!string.IsNullOrWhiteSpace(input.Credential))
        {
            if (accountToken.AuthMethod == AuthMethod.ApiKey)
            {
                // 对于API Key平台，更新Access Token（expiresIn 传 null 表示保持原值，因为 APIKEY 通常永久有效）
                accountToken.UpdateTokens(input.Credential, null, null);
            }
            else
            {
                // 对于OAuth认证，更新Refresh Token
                accountToken.UpdateRefreshToken(input.Credential);
            }
        }

        if (input.ProviderGroupIds != null)
        {
            await SyncGroupsAsync(accountToken.Id, input.ProviderGroupIds, cancellationToken);
        }

        await accountTokenRepository.UpdateAsync(accountToken, cancellationToken: cancellationToken);
        await operationRecorder.RecordSucceededAsync(OperationRecordActions.AccountTokenUpdated,
            OperationTarget.For(id), PermissionConstant.AccountTokens.Update, cancellationToken);
        logger.LogInformation("Updated account: {Name}({Provider}-{AuthMethod})", accountToken.Name, accountToken.Provider, accountToken.AuthMethod);
        if (unitOfWorkManager.Current is { } unit)
            await unit.SaveChangesAsync(cancellationToken);
        return await GetAsync(id, cancellationToken);
    }

    public async Task DeleteAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var account = await accountTokenRepository.GetByIdAsync(id, cancellationToken)
            ?? throw new BusinessException(RelayErrorCodes.NotFound, $"Account not found: {id}");

        logger.LogInformation("Deleting account: {Name}({Provider}-{AuthMethod})", account.Name, account.Provider, account.AuthMethod);
        await accountTokenRepository.DeleteAsync(account, cancellationToken: cancellationToken);
        await operationRecorder.RecordSucceededAsync(OperationRecordActions.AccountTokenDeleted,
            OperationTarget.For(id), PermissionConstant.AccountTokens.Delete, cancellationToken);
        logger.LogInformation("Deleted account: {Name}({Provider}-{AuthMethod})", account.Name, account.Provider, account.AuthMethod);
    }

    public async Task EnableAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var account = await accountTokenRepository.GetByIdAsync(id, cancellationToken)
            ?? throw new BusinessException(RelayErrorCodes.NotFound, $"Account not found: {id}");

        logger.LogInformation("Enabling account: {Name}({Provider}-{AuthMethod})", account.Name, account.Provider, account.AuthMethod);
        account.Enable();
        await accountTokenRepository.UpdateAsync(account, cancellationToken: cancellationToken);

        await operationRecorder.RecordSucceededAsync(OperationRecordActions.AccountTokenEnabled,
            OperationTarget.For(id), PermissionConstant.AccountTokens.Update, cancellationToken);
        logger.LogInformation("Enabled account: {Name}({Provider}-{AuthMethod})", account.Name, account.Provider, account.AuthMethod);
    }

    public async Task DisableAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var account = await accountTokenRepository.GetByIdAsync(id, cancellationToken)
            ?? throw new BusinessException(RelayErrorCodes.NotFound, $"Account not found: {id}");

        logger.LogInformation("Disabling account: {Name}({Provider}-{AuthMethod})", account.Name, account.Provider, account.AuthMethod);
        account.Disable();
        await accountTokenRepository.UpdateAsync(account, cancellationToken: cancellationToken);

        await operationRecorder.RecordSucceededAsync(OperationRecordActions.AccountTokenDisabled,
            OperationTarget.For(id), PermissionConstant.AccountTokens.Update, cancellationToken);
        logger.LogInformation("Disabled account: {Name}({Provider}-{AuthMethod})", account.Name, account.Provider, account.AuthMethod);
    }

    public async Task ResetStatusAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var account = await accountTokenRepository.GetByIdAsync(id, cancellationToken)
            ?? throw new BusinessException(RelayErrorCodes.NotFound, $"Account not found: {id}");

        logger.LogInformation("Resetting account: {Name}({Provider}-{AuthMethod})", account.Name, account.Provider, account.AuthMethod);
        await accountRateLimitDomainService.ClearAsync(account, cancellationToken);
        await accountTokenDomainService.ClearCacheAsync(account.Id, cancellationToken);
        await concurrencyStrategy.ClearAsync(account.Id, cancellationToken);
        await operationRecorder.RecordSucceededAsync(OperationRecordActions.AccountTokenReset,
            OperationTarget.For(id), PermissionConstant.AccountTokens.Update, cancellationToken);
        logger.LogInformation("Reset account: {Name}({Provider}-{AuthMethod})", account.Name, account.Provider, account.AuthMethod);
    }

    private async Task<OAuthSessionScope> AuthorizationScopeAsync(Provider provider, Guid? accountId, CancellationToken ct)
    {
        var permission = accountId == null ? PermissionConstant.AccountTokens.Create : PermissionConstant.AccountTokens.Update;
        if (currentUser.Id is not { } userId || !await permissionChecker.IsGrantedAsync(permission, ct))
            throw new BusinessException(RelayErrorCodes.Forbidden, "Account authorization is not permitted.");
        return new OAuthSessionScope(userId, provider, accountId);
    }

    private static BusinessException InvalidOAuthSession() =>
        new(RelayErrorCodes.InvalidRequest, "OAuth session invalid or expired");

    private async Task<HashSet<Guid>?> VisibleGroupIdsAsync(CancellationToken cancellationToken)
    {
        if (await permissionChecker.IsGrantedAsync(PermissionConstant.ProviderGroups.Default, cancellationToken))
            return null;
        var visible = await groups.GetVisibleGroupsAsync(currentUser.Id!.Value, cancellationToken);
        return visible.Select(g => g.Id).ToHashSet();
    }

    private async Task SyncGroupsAsync(Guid accountId, List<Guid>? selected, CancellationToken cancellationToken)
    {
        if (await VisibleGroupIdsAsync(cancellationToken) is { } visible)
        {
            if (selected?.Any(id => !visible.Contains(id)) == true)
                throw new BusinessException(RelayErrorCodes.NotFound, "Group not found.");

            // 无分组管理权限的编辑者不能从账号页移除自己不可见的绑定。
            var existing = await relationRepository.GetListAsync(r => r.AccountTokenId == accountId, cancellationToken);
            selected = (selected ?? []).Union(existing.Select(r => r.ProviderGroupId).Where(id => !visible.Contains(id))).ToList();
        }
        await providerGroupDomainService.SyncAccountRelationsAsync(accountId, selected, cancellationToken);
    }

    private async Task EnrichAccountOutputsAsync(
        IReadOnlyList<AccountToken> accounts,
        IList<AccountTokenOutputDto> outputs,
        CancellationToken cancellationToken)
    {
        if (accounts.Count == 0 || outputs.Count == 0)
        {
            return;
        }

        var accountIds = accounts.Select(a => a.Id).ToList();
        var relationQuery = await relationRepository.GetQueryableAsync(cancellationToken);
        var relations = await asyncExecuter.ToListAsync(
            relationQuery
                .Where(r => accountIds.Contains(r.AccountTokenId))
                .Select(r => new { r.AccountTokenId, r.ProviderGroupId, r.ProviderGroup.IsDefault, r.ProviderGroup.Name }),
            cancellationToken);

        var visible = await VisibleGroupIdsAsync(cancellationToken);
        var groupIdsByAccount = relations
            .Where(r => visible == null || visible.Contains(r.ProviderGroupId))
            .GroupBy(r => r.AccountTokenId)
            .ToDictionary(
                g => g.Key,
                g => g
                    .OrderByDescending(r => r.IsDefault)
                    .ThenBy(r => r.Name)
                    .Select(r => r.ProviderGroupId)
                    .Distinct()
                    .ToList());

        for (var i = 0; i < accounts.Count; i++)
        {
            var account = accounts[i];
            var output = outputs[i];
            output.ProviderGroupIds = groupIdsByAccount.GetValueOrDefault(account.Id, []);
            output.SupportedRouteProfiles = ResolveRouteProfiles(account);
        }
    }

    private static List<Guid> ParseProviderGroupIds(string? rawProviderGroupIds)
    {
        if (string.IsNullOrWhiteSpace(rawProviderGroupIds))
        {
            return [];
        }

        var result = new List<Guid>();
        foreach (var rawId in rawProviderGroupIds.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (!Guid.TryParse(rawId, out var groupId))
            {
                throw new BusinessException(RelayErrorCodes.InvalidRequest, $"Invalid provider group: {rawId}");
            }

            result.Add(groupId);
        }

        return result.Distinct().ToList();
    }

    private static List<RouteProfile> ResolveRouteProfiles(AccountToken account)
    {
        return RouteProfileRegistry.Profiles
            .Where(profile => profile.Value.SupportedCombinations.Any(combination =>
                combination.Provider == account.Provider && combination.AuthMethod == account.AuthMethod))
            .Select(profile => profile.Key)
            .OrderBy(profile => profile)
            .ToList();
    }
}






