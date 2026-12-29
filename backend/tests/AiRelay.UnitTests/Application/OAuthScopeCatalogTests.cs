using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.Auth.Options;

namespace AiRelay.UnitTests.Application;

public sealed class OAuthScopeCatalogTests
{
    [Fact]
    public void The_fixed_definitions_exclude_retired_machine_scopes()
    {
        string[] retired =
        [
            "tenant-routing.read", "tenant-migration.read", "account-preferences.read",
            "system-directory.read", "administrators.read"
        ];

        Assert.DoesNotContain(OAuthScopes.Fixed(new OAuthResourceOptions()), scope => retired.Contains(scope.Name));
    }
}
