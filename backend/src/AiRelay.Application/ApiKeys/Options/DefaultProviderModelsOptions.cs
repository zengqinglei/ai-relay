namespace AiRelay.Application.ApiKeys.Options;

public class DefaultProviderModelsOptions
{
    public const string SectionName = "DefaultProviderModels";

    public string ProviderIdPrefix { get; set; } = "ai-relay";

    public string[] Models { get; set; } = [];
}
