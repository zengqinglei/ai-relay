using AiRelay.Domain.Shared.ExternalServices.ModelClient.Context;
using Xunit;

namespace AiRelay.IntegrationTests.ProxyContracts;

public sealed class RequestQueryTests
{
    [Theory]
    [InlineData("?api_key=$client", "")]
    [InlineData("?%61%70%69%5f%4B%45%59=$client&API_key=&api_key", "")]
    [InlineData("?api_key=$client&tag=a+z&tag=a%20z&key=public&API_KEY=$client", "?tag=a+z&tag=a%20z&key=public")]
    [InlineData("?a=%2f%2F&api_key=$client&api+key=keep&b&x=&api_key_suffix=y", "?a=%2f%2F&api+key=keep&b&x=&api_key_suffix=y")]
    [InlineData("?name=api_key&x=a%26api_key%3Db&%2561pi_key=keep", "?name=api_key&x=a%26api_key%3Db&%2561pi_key=keep")]
    [InlineData("?api_key=$client&&api_key=$client&", "")]
    [InlineData("?alt=sse", "?alt=sse")]
    public void ModelRequestsAndUsageUrlsKeepOnlyBusinessParameters(string template, string expected)
    {
        var query = template.Replace("$client", RelayFixture.RandomValue());
        const string path = "/api/v1/chat-sessions/demo/messages";
        var request = new DownRequestContext { QueryString = query, DownRequestUrl = path + query };
        Assert.True(string.Equals(request.QueryString ?? "", expected, StringComparison.Ordinal),
            "Unexpected model request query.");
        Assert.True(request.DownRequestUrl == path + expected, "Unexpected usage URL.");
    }
}
