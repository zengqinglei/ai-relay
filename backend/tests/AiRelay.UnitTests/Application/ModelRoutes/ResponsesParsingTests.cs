using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Processor.OpenAi;
using Xunit;

namespace AiRelay.UnitTests.Application.ModelRoutes;

public sealed class ResponsesParsingTests
{
    [Fact]
    public async Task CompleteResponse_RecognizesOutputTextForModelHealth()
    {
        var evt = new StreamEvent
        {
            Content = """
                {"object":"response","status":"completed","error":null,"output":[
                  {"type":"reasoning","summary":[]},
                  {"type":"message","role":"assistant","content":[
                    {"type":"output_text","text":"Blue"},{"type":"output_text","text":"."}]}]}
                """
        };

        await new OpenAiParseSseResponseProcessor().ProcessAsync(evt, CancellationToken.None);

        Assert.Equal(StreamEventType.Content, evt.Type);
        Assert.True(evt.IsComplete);
        Assert.True(evt.HasOutput);
        Assert.Equal("Blue.", evt.Content);
    }

    [Fact]
    public async Task CompleteResponse_RecognizesToolOutputForModelHealth()
    {
        var evt = new StreamEvent
        {
            Content = """
                {"object":"response","status":"completed","output":[
                  {"type":"function_call","name":"pick_color","arguments":"{}"}]}
                """
        };

        await new OpenAiParseSseResponseProcessor().ProcessAsync(evt, CancellationToken.None);

        Assert.True(evt.HasOutput);
        Assert.True(evt.IsComplete);
    }
}
