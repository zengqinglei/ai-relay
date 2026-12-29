using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.OAuth.Google;
using Leistd.ExceptionHandling;
using AiRelay.Domain.Shared.Errors;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace AiRelay.Infrastructure.Shared.OAuth.Google;

/// <summary>
/// Google OAuth 配置服务实现
/// </summary>
public sealed class ProviderOAuthOptions
{
    public string GeminiSecret { get; init; } = "";
    public string AntigravitySecret { get; init; } = "";

    internal string SecretFor(Provider provider) => provider switch
    {
        Provider.Gemini => GeminiSecret,
        Provider.Antigravity => AntigravitySecret,
        _ => throw new BusinessException(RelayErrorCodes.InvalidRequest, $"Google OAuth is not supported for {provider}")
    };
}

public class GoogleAuthConfigService(IOptionsMonitor<ProviderOAuthOptions> options, ILogger<GoogleAuthConfigService> logger)
    : IGoogleAuthConfigService
{
    public GoogleAuthConfig GetConfig(Provider provider)
    {
        var secret = options.CurrentValue.SecretFor(provider);
        if (string.IsNullOrWhiteSpace(secret))
        {
            logger.LogError("Upstream OAuth unavailable. Configure ProviderOAuth:{Provider}Secret before authorizing or refreshing", provider);
            throw new BusinessException(RelayErrorCodes.ProviderOAuthConfiguration, $"Configure ProviderOAuth:{provider}Secret.");
        }

        return provider switch
        {
            Provider.Antigravity => new GoogleAuthConfig
            {
                ClientId = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com",
                ClientSecret = secret,
                RedirectUri = "http://localhost:8085/callback",
                Scopes = "https://www.googleapis.com/auth/cloud-platform " +
                         "https://www.googleapis.com/auth/userinfo.email " +
                         "https://www.googleapis.com/auth/userinfo.profile " +
                         "https://www.googleapis.com/auth/cclog " +
                         "https://www.googleapis.com/auth/experimentsandconfigs"
            },
            Provider.Gemini => new GoogleAuthConfig
            {
                ClientId = "681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com",
                ClientSecret = secret,
                RedirectUri = "https://codeassist.google.com/authcode",
                Scopes = "https://www.googleapis.com/auth/cloud-platform " +
                         "https://www.googleapis.com/auth/userinfo.email " +
                         "https://www.googleapis.com/auth/userinfo.profile"
            },
            _ => throw new BusinessException(RelayErrorCodes.InvalidRequest, $"Google OAuth is not supported for {provider}")
        };
    }
}
