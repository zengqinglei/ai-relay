using AiRelay.Domain.UsageRecords;

namespace AiRelay.UnitTests.Domain.UsageRecords;

public sealed class UsageRedactionTests
{
    [Fact]
    public void Logged_headers_remove_credentials_case_insensitively_and_keep_business_headers()
    {
        const string headers = "X-Api-Key: example\nx-GOOG-api-key: example\nAuthorization: example\nProxy-Authorization: example\nCookie: example\nAccept: application/json";
        Assert.Equal("Accept: application/json", UsageRedaction.Headers(headers));
    }

    [Fact]
    public void Nested_json_and_stream_previews_are_scrubbed_before_display()
    {
        var json = UsageRedaction.Body("""{"messages":[{"text":"Bearer private","api_key":"private"}],"input_tokens":12}""");
        Assert.DoesNotContain("private", json);
        Assert.Contains("input_tokens", json);
        Assert.DoesNotContain("private", UsageRedaction.Body("data: {\"refresh_token\":\"private\"}\n\n"));
    }
}
