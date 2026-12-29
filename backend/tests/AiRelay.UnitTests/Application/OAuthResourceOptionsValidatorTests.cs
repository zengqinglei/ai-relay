using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.Auth.Options;

namespace AiRelay.UnitTests.Application;

public sealed class OAuthResourceOptionsValidatorTests
{
    [Fact]
    public void The_default_resource_is_valid_and_maps_the_api_scope_to_one_resource()
    {
        var options = new OAuthResourceOptions();
        Assert.True(new OAuthResourceOptionsValidator().Validate(null, options).Succeeded);
        Assert.Equal([options.Resource], OAuthScopes.Fixed(options).Single(scope => scope.Name == options.Resource).Resources);
    }

    [Fact]
    public void A_blank_resource_fails_with_the_configuration_key()
    {
        var result = new OAuthResourceOptionsValidator().Validate(null, new OAuthResourceOptions { Resource = " " });
        Assert.True(result.Failed);
        Assert.Equal(["OAuth:Resource is required."], result.Failures);
    }
}
