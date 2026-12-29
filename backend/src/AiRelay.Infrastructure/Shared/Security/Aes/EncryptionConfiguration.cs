using AiRelay.Domain.Shared.Security.Aes.Options;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.DependencyInjection;

namespace AiRelay.Infrastructure.Shared.Security.Aes;

/// <summary>两个环境变量单独设置时均可用。升级时同时设置表示新旧密钥。</summary>
public static class EncryptionConfiguration
{
    public static OptionsBuilder<EncryptionOptions> AddRelayEncryption(
        this IServiceCollection services, IConfiguration configuration, bool upgrading = false)
    {
        return services.AddOptions<EncryptionOptions>()
            .Bind(configuration.GetSection(EncryptionOptions.SectionName))
            .PostConfigure(settings =>
            {
                var legacy = configuration["ENCRYPTION_KEY"];
                if (string.IsNullOrWhiteSpace(settings.Key))
                    settings.Key = legacy;
                else if (upgrading && !string.IsNullOrWhiteSpace(legacy) &&
                         string.IsNullOrWhiteSpace(settings.PreviousKey) && !settings.UsesDefaultKey(legacy))
                    settings.PreviousKey = legacy;
            });
    }
}
