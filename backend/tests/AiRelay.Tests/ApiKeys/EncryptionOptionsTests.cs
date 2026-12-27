using System.Security.Cryptography;
using AiRelay.Domain.Shared.Security.Aes.Options;
using Xunit;

namespace AiRelay.Tests.ApiKeys;

public class EncryptionOptionsTests
{
    [Fact]
    public void UsesDefaultKey_MissingConfiguration_DetectsFallback()
    {
        Assert.True(new EncryptionOptions().UsesDefaultKey(null));
    }

    [Fact]
    public void UsesDefaultKey_BaseKeyInAnotherEncoding_IsRecognized()
    {
        var bytes = RandomNumberGenerator.GetBytes(32);
        var settings = new EncryptionOptions { Key = Convert.ToHexString(bytes) };
        Assert.True(settings.UsesDefaultKey(Convert.ToBase64String(bytes)));
    }

    [Fact]
    public void UsesDefaultKey_DeploymentOverride_IsIndependentOfPreviousKey()
    {
        var original = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
        var settings = new EncryptionOptions
        {
            Key = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
            PreviousKey = original
        };
        Assert.False(settings.UsesDefaultKey(original));
    }
}
