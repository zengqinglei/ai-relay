using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Infrastructure.Persistence;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace AiRelay.Infrastructure.Shared.OAuth.Google;

/// <summary>启动时只检查厂商和授权方式，不读取凭据，也不阻塞其他厂商。</summary>
public sealed class ProviderOAuthStartupCheck(
    IDbContextProvider<AiRelayDbContext> contexts,
    IOptionsMonitor<ProviderOAuthOptions> settings,
    ILogger<ProviderOAuthStartupCheck> logger)
{
    public async Task CheckAsync(CancellationToken cancellationToken)
    {
        var db = await contexts.GetDbContextAsync(cancellationToken);
        var providers = await db.AccountTokens.AsNoTracking()
            .Where(a => !a.IsDeleted && a.AuthMethod == AuthMethod.OAuth &&
                (a.Provider == Provider.Gemini || a.Provider == Provider.Antigravity))
            .Select(a => a.Provider).Distinct().ToListAsync(cancellationToken);
        foreach (var provider in providers)
        {
            if (string.IsNullOrWhiteSpace(settings.CurrentValue.SecretFor(provider)))
                logger.LogWarning("Existing {Provider} OAuth accounts require ProviderOAuth:{ProviderName}Secret. Authorization and token refresh are unavailable until configured", provider, provider);
        }
    }
}
