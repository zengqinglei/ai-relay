using AiRelay.Application.OpenApplications.Errors;
using Leistd.ExceptionHandling.Options;

namespace AiRelay.Api.Hosting.ExceptionMappings;

internal static class OpenApplicationExceptionMappings
{
    public static void Configure(GlobalExceptionOptions options)
    {
        options.MapCode(OpenAppErrorCodes.ServiceClientManagedSeparately, StatusCodes.Status403Forbidden);
        ApiExceptionMappings.Map(options, StatusCodes.Status404NotFound,
            OpenAppErrorCodes.NotFound,
            ServiceClientErrorCodes.NotFound,
            ServiceApiErrorCodes.NotFound);
        ApiExceptionMappings.Map(options, StatusCodes.Status409Conflict,
            OpenAppErrorCodes.ClientIdTaken,
            OpenAppErrorCodes.SecretResetConfidentialOnly,
            ServiceClientErrorCodes.ClientIdTaken,
            ServiceClientErrorCodes.OwnsServiceApi,
            ServiceApiErrorCodes.NameTaken,
            ServiceApiErrorCodes.AudienceTaken,
            ServiceAccessErrorCodes.AudienceImmutable);
    }
}
