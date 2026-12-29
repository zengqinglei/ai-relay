namespace AiRelay.Application.ModelRoutes.Handlers;

public enum RouteTerminalErrorKind
{
    UpstreamNormalized,
    InternalException
}

public sealed record RouteTerminalError(
    RouteTerminalErrorKind Kind,
    int StatusCode,
    string? ErrorBody = null,
    Exception? Exception = null)
{
    public string? ContentType { get; init; }
    public bool PreserveBody { get; init; }

    public static RouteTerminalError UpstreamNormalized(int statusCode, string? errorBody, string? contentType = null) =>
        new(RouteTerminalErrorKind.UpstreamNormalized, statusCode, errorBody) { ContentType = contentType };

    public static RouteTerminalError InternalException(Exception exception, int statusCode, string? errorBody = null) =>
        new(RouteTerminalErrorKind.InternalException, statusCode, errorBody, exception);
}
