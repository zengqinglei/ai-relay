using AiRelay.Application.ApiKeys.Dtos;
using AiRelay.Application.ApiKeys.Options;
using AiRelay.Domain.ApiKeys.DomainServices;
using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ApiKeys.Repositories;
using AiRelay.Domain.ProviderGroups.DomainServices;
using AiRelay.Domain.ProviderGroups.Repositories;
using AiRelay.Domain.Shared.Security.Aes;
using AiRelay.Domain.Users.Constants;
using AiRelay.Domain.Users.Repositories;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Users.Specifications;
using Leistd.Ddd.Application.AppServices;
using Leistd.Data.Paging;
using Leistd.Ddd.Domain.Repositories;
using Leistd.ExceptionHandling;
using AiRelay.Domain.Shared.Errors;
using Leistd.Lock.Abstractions;
using Leistd.ObjectMapping.Abstractions;
using Leistd.Security.Users;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace AiRelay.Application.ApiKeys.AppServices;

public class ApiKeyAppService(
    ApiKeyDomainService apiKeyDomainService,
    IApiKeyRepository apiKeyRepository,
    IProviderGroupRepository providerGroupRepository,
    ProviderGroupDomainService providerGroupDomainService,
    IRepository<User, Guid> userRepository,
    ILogger<ApiKeyAppService> logger,
    IObjectMapper objectMapper,
    IAesEncryptionProvider aesEncryptionProvider,
    IOptions<DefaultProviderModelsOptions> defaultProviderModelsOptions,
    IDistributedLock distributedLock,
    ICurrentUser currentUser,
    IUserRepository userRoles) : BaseAppService, IApiKeyAppService
{
    public async Task<ApiKeyOutputDto> CreateAsync(CreateApiKeyInputDto input, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Creating API key {Name}...", input.Name);

        var bindings = input.Bindings?.Select(b => (b.Priority, b.ProviderGroupId)).ToList()
                       ?? [];
        await EnsureBindingsAccessibleAsync(bindings.Select(x => x.ProviderGroupId).ToList(), cancellationToken);

        var apiKey = await apiKeyDomainService.CreateWithKeyAsync(
            currentUser.Id!.Value,
            input.Name,
            input.Description,
            input.CustomSecret,
            input.ExpiresAt,
            bindings,
            cancellationToken);

        var contextItems = new Dictionary<string, object>();

        var result = objectMapper.Map<ApiKey, ApiKeyOutputDto>(apiKey, contextItems);
        result.Secret = DecryptSecret(apiKey.EncryptedSecret);
        await FillOwnerInfoAsync([result], cancellationToken);

        logger.LogInformation("Created API key (ID: {Id})", apiKey.Id);
        return result;
    }

    public async Task<ApiKeyOutputDto> UpdateAsync(Guid id, UpdateApiKeyInputDto input, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Updating API key {Id}...", id);

        var apiKey = await RequireAccessibleApiKeyAsync(await apiKeyRepository.GetWithDetailsAsync(id, cancellationToken), id, cancellationToken);
        var bindings = input.Bindings?.Select(b => (b.Priority, b.ProviderGroupId)).ToList();
        await EnsureBindingsAccessibleAsync(bindings?.Select(x => x.ProviderGroupId).ToList() ?? [], cancellationToken);

        await apiKeyDomainService.UpdateAsync(
            apiKey,
            input.Name,
            input.Description,
            input.ExpiresAt,
            bindings!,
            cancellationToken);

        logger.LogInformation("Updated API key (ID: {Id})", id);
        return await GetAsync(id, cancellationToken);
    }

    public async Task DeleteAsync(Guid id, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Deleting API key {Id}...", id);

        await RequireAccessibleApiKeyAsync(await apiKeyRepository.GetByIdAsync(id, cancellationToken), id, cancellationToken);
        await apiKeyDomainService.DeleteAsync(id, cancellationToken);
        logger.LogInformation("Deleted API key (ID: {Id})", id);
    }

    public async Task EnableAsync(Guid id, DateTime? newExpiresAt = null, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Enabling API key {Id}...", id);

        await RequireAccessibleApiKeyAsync(await apiKeyRepository.GetByIdAsync(id, cancellationToken), id, cancellationToken);
        await apiKeyDomainService.EnableAsync(id, newExpiresAt, cancellationToken);
        logger.LogInformation("Enabled API key (ID: {Id})", id);
    }

    public async Task DisableAsync(Guid id, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Disabling API key {Id}...", id);

        await RequireAccessibleApiKeyAsync(await apiKeyRepository.GetByIdAsync(id, cancellationToken), id, cancellationToken);
        await apiKeyDomainService.DisableAsync(id, cancellationToken);
        logger.LogInformation("Disabled API key (ID: {Id})", id);
    }

    public async Task<ApiKeyOutputDto> GetAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var apiKey = await RequireAccessibleApiKeyAsync(await apiKeyRepository.GetWithDetailsAsync(id, cancellationToken), id, cancellationToken);
        var contextItems = new Dictionary<string, object>();

        var result = objectMapper.Map<ApiKey, ApiKeyOutputDto>(apiKey, contextItems);
        result.Secret = DecryptSecret(apiKey.EncryptedSecret);
        await FillOwnerInfoAsync([result], cancellationToken);
        return result;
    }

    public async Task<PagedResult<ApiKeyOutputDto>> GetPagedListAsync(GetApiKeyPagedInputDto input, CancellationToken cancellationToken = default)
    {
        var (totalCount, apiKeys) = await apiKeyRepository.GetPagedListAsync(
            input.Keyword,
            input.IsActive,
            input.Offset,
            input.Limit,
            input.Sorting,
            await ResolveScopedUserIdAsync(input.OnlyCurrentUser, cancellationToken),
            cancellationToken);

        if (apiKeys.Count == 0)
        {
            return new PagedResult<ApiKeyOutputDto>(totalCount, []);
        }

        var results = objectMapper.Map<List<ApiKey>, List<ApiKeyOutputDto>>(apiKeys);
        for (var i = 0; i < apiKeys.Count; i++)
        {
            results[i].Secret = DecryptSecret(apiKeys[i].EncryptedSecret);
        }

        await FillOwnerInfoAsync(results, cancellationToken);
        return new PagedResult<ApiKeyOutputDto>(totalCount, results);
    }

    public async Task<DefaultProviderModelsOutputDto> GetDefaultProviderModelsAsync(string baseUrl, CancellationToken cancellationToken = default)
    {
        var apiKey = await EnsureDefaultApiKeyAsync(cancellationToken);
        var options = defaultProviderModelsOptions.Value;

        return new DefaultProviderModelsOutputDto
        {
            ApiKey = new DefaultApiKeyOutputDto
            {
                Name = apiKey.Name,
                Secret = DecryptSecret(apiKey.EncryptedSecret)
            },
            Endpoints = BuildDefaultProviderModelEndpoints(options, $"{baseUrl.TrimEnd('/')}/v1")
        };
    }

    public async Task<ApiKeyValidationResult> ValidateAsync(string plainKey, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(plainKey))
        {
            return ApiKeyValidationResult.Failure("An API key is required");
        }

        var apiKey = await apiKeyDomainService.ValidateKeyAsync(plainKey, cancellationToken);
        if (apiKey == null)
        {
            return ApiKeyValidationResult.Failure("Invalid, disabled or expired API key");
        }

        return ApiKeyValidationResult.Success(apiKey);
    }

    private async Task<ApiKey> EnsureDefaultApiKeyAsync(CancellationToken cancellationToken)
    {
        const string defaultApiKeyName = "default";
        var userId = currentUser.Id!.Value;
        var existingApiKey = await apiKeyRepository.GetFirstAsync(
            x => x.UserId == userId && x.Name == defaultApiKeyName,
            cancellationToken: cancellationToken);
        if (existingApiKey != null)
        {
            return existingApiKey;
        }

        await using var handle = await distributedLock.LockAsync($"api-key:default:{userId}", cancellationToken);

        existingApiKey = await apiKeyRepository.GetFirstAsync(
            x => x.UserId == userId && x.Name == defaultApiKeyName,
            cancellationToken: cancellationToken);
        if (existingApiKey != null)
        {
            return existingApiKey;
        }

        await providerGroupDomainService.EnsureDefaultProviderGroupAsync(cancellationToken);

        var defaultGroup = await providerGroupRepository.GetFirstAsync(x => x.IsDefault, cancellationToken: cancellationToken);
        if (defaultGroup == null)
        {
            throw new BusinessException(RelayErrorCodes.InvalidRequest, "Default provider group not found");
        }

        return await apiKeyDomainService.CreateWithKeyAsync(
            userId,
            defaultApiKeyName,
            "Default API key",
            null,
            null,
            [(1, defaultGroup.Id)],
            cancellationToken);
    }

    private static IReadOnlyList<DefaultProviderModelEndpointOutputDto> BuildDefaultProviderModelEndpoints(
        DefaultProviderModelsOptions options,
        string baseUrl)
    {
        return
        [
            new DefaultProviderModelEndpointOutputDto
            {
                Id = $"{options.ProviderIdPrefix}-completions",
                Protocol = "openai-completions",
                BaseUrl = baseUrl,
                Models = options.Models
            }
        ];
    }

    private string DecryptSecret(string encryptedSecret)
    {
        try
        {
            return string.IsNullOrEmpty(encryptedSecret) ? string.Empty : aesEncryptionProvider.Decrypt(encryptedSecret);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Failed to decrypt API key");
            return "***DECRYPT_ERROR***";
        }
    }

    private async Task<ApiKey> RequireAccessibleApiKeyAsync(ApiKey? apiKey, Guid id, CancellationToken cancellationToken)
    {
        if (apiKey == null)
        {
            throw new BusinessException(RelayErrorCodes.Unauthenticated, $"API key not found: {id}");
        }

        if (apiKey.UserId != currentUser.Id!.Value && !await IsAdminAsync(cancellationToken))
        {
            throw new BusinessException(RelayErrorCodes.Unauthenticated, $"API key not found: {id}");
        }

        return apiKey;
    }

    private async Task<Guid?> ResolveScopedUserIdAsync(bool? onlyCurrentUser, CancellationToken cancellationToken)
    {
        return UserScopeSpecifications.ResolveScopedUserId(currentUser.Id!.Value, await IsAdminAsync(cancellationToken), onlyCurrentUser);
    }

    private async Task<bool> IsAdminAsync(CancellationToken cancellationToken)
    {
        if (UserScopeSpecifications.IsAdmin(currentUser))
        {
            return true;
        }

        var user = await userRepository.GetByIdAsync(currentUser.Id!.Value, cancellationToken);
        if (user?.IsSuperAdmin == true)
        {
            return true;
        }

        var roles = await userRoles.GetRoleNamesAsync(currentUser.Id!.Value, cancellationToken);
        return roles.Contains(AdminConstant.RoleName, StringComparer.OrdinalIgnoreCase);
    }

    private async Task FillOwnerInfoAsync(List<ApiKeyOutputDto> items, CancellationToken cancellationToken)
    {
        if (items.Count == 0)
        {
            return;
        }

        var userIds = items.Select(x => x.UserId).Distinct().ToList();
        var users = await userRepository.GetListAsync(x => userIds.Contains(x.Id), cancellationToken);
        var userLookup = users.ToDictionary(x => x.Id);

        foreach (var item in items)
        {
            if (!userLookup.TryGetValue(item.UserId, out var user))
            {
                continue;
            }

            item.Username = user.Username;
            item.Email = user.Email;
        }
    }

    private async Task EnsureBindingsAccessibleAsync(IReadOnlyCollection<Guid> providerGroupIds, CancellationToken cancellationToken)
    {
        if (providerGroupIds.Count == 0)
        {
            return;
        }

        var visibleGroupIds = (await providerGroupRepository.GetVisibleGroupsAsync(currentUser.Id!.Value, cancellationToken))
            .Select(x => x.Id)
            .ToHashSet();
        var invalidIds = providerGroupIds.Where(x => !visibleGroupIds.Contains(x)).Distinct().ToList();
        if (invalidIds.Count > 0)
        {
            throw new BusinessException(RelayErrorCodes.Unauthenticated, $"Group access denied: {string.Join(", ", invalidIds)}");
        }
    }
}
