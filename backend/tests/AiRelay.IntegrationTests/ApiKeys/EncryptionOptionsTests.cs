using System.Security.Cryptography;
using AiRelay.Domain.Shared.Security.Aes.Options;

namespace AiRelay.IntegrationTests.ApiKeys;

public class EncryptionOptionsTests
{
    [Fact]
    public void IsKeyFormatValid_DetectsInvalidSettingsWithoutThrowing()
    {
        var bytes = RandomNumberGenerator.GetBytes(32);
        var settings = new EncryptionOptions();
        Assert.False(settings.IsKeyFormatValid());
        Assert.Throws<InvalidOperationException>(() => settings.GetKeyBytes());
        settings.Key = Convert.ToBase64String(bytes);
        Assert.True(settings.IsKeyFormatValid());
        settings.Key = Convert.ToHexString(bytes);
        Assert.True(settings.IsKeyFormatValid());
        settings.Key = Convert.ToBase64String(RandomNumberGenerator.GetBytes(31));
        Assert.False(settings.IsKeyFormatValid());
        settings.Key = Convert.ToHexString(bytes)[..^1] + "!";
        Assert.False(settings.IsKeyFormatValid());
    }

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
