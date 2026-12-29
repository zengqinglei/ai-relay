using System.Security.Claims;
using AiRelay.Infrastructure;
using Leistd.Security.Claims;
using Leistd.Security.Users;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Microsoft.Extensions.Options;

namespace AiRelay.IntegrationTests.ApiKeys;

internal static class ApiKeyPostgres
{
    public const string PortVariable = "AIRELAY_TEST_POSTGRES_PORT";

    public static ServiceProvider CreateProvider(string databaseName, string? key = null, string? previousKey = null,
        Action<IServiceCollection>? configure = null, bool includeFallbackKey = false)
    {
        var database = new NpgsqlConnectionStringBuilder
        {
            Host = "127.0.0.1",
            Port = int.Parse(Environment.GetEnvironmentVariable(PortVariable)!),
            Database = databaseName,
            Username = "postgres",
            Pooling = false
        };
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<Microsoft.AspNetCore.DataProtection.IDataProtectionProvider>(
            new Microsoft.AspNetCore.DataProtection.EphemeralDataProtectionProvider());
        services.AddSingleton<ICurrentUser>(new CurrentUser(new AnonymousPrincipalAccessor(), Options.Create(new ClaimTypeOptions())));
        var configuration = new ConfigurationManager
        {
            ["ConnectionStrings:Default"] = database.ConnectionString,
            ["Encryption:Key"] = key,
            ["Encryption:PreviousKey"] = previousKey,
            ["Encryption:IncludeFallbackKey"] = includeFallbackKey.ToString()
        };
        services.AddSingleton<IConfiguration>(configuration);
        services.AddInfrastructureServices(configuration);
        configure?.Invoke(services);
        return services.BuildServiceProvider();
    }

    private sealed class AnonymousPrincipalAccessor : CurrentPrincipalAccessor
    {
        protected override ClaimsPrincipal? GetClaimsPrincipal() => null;
    }
}

internal sealed class PostgresFactAttribute : FactAttribute
{
    public PostgresFactAttribute()
    {
        if (Environment.GetEnvironmentVariable(ApiKeyPostgres.PortVariable) == null &&
            Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true")
            Skip = $"Set {ApiKeyPostgres.PortVariable} to run against a local PostgreSQL test database.";
    }
}
