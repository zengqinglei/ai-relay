using AiRelay.Domain.Auth.Errors;
using AiRelay.Domain.Users.Errors;
using Leistd.ExceptionHandling.Options;

namespace AiRelay.Api.Hosting.ExceptionMappings;

internal static class AuthExceptionMappings
{
    public static void Configure(GlobalExceptionOptions options)
    {
        ApiExceptionMappings.Map(options, StatusCodes.Status401Unauthorized,
            AuthErrorCodes.InvalidCredentials,
            AuthErrorCodes.TwoFactorChallengeExpired,
            AuthErrorCodes.UserDisabled,
            AuthErrorCodes.UserLockedOut,
            AuthErrorCodes.UserTemporarilyLockedOut);
        ApiExceptionMappings.Map(options, StatusCodes.Status403Forbidden,
            AuthErrorCodes.RecentVerificationRequired,
            AuthErrorCodes.RegistrationDisabled,
            AuthErrorCodes.TwoFactorSetupRequired,
            AuthErrorCodes.TwoFactorRequiredByPolicy);
        options.MapCode(AuthErrorCodes.PasskeyNotFound, StatusCodes.Status404NotFound);
        ApiExceptionMappings.Map(options, StatusCodes.Status409Conflict,
            AuthErrorCodes.CannotRevokeCurrentSession,
            AuthErrorCodes.EmailAlreadyVerified,
            AuthErrorCodes.PasskeyAlreadyRegistered,
            AuthErrorCodes.TwoFactorAlreadyEnabled,
            AuthErrorCodes.TwoFactorNotEnabled);
        options.MapCode(AuthErrorCodes.EmailVerificationUnavailable, StatusCodes.Status503ServiceUnavailable);
        options.MapCode(AuthErrorCodes.EmailCodeSendTooFrequent, StatusCodes.Status429TooManyRequests);
        ApiExceptionMappings.Map(options, StatusCodes.Status409Conflict,
            ExternalAuthErrorCodes.AccountExistsSignInToLink,
            ExternalAuthErrorCodes.AlreadyLinked,
            ExternalAuthErrorCodes.EmailOwnedByDeletedAccount,
            ExternalAuthErrorCodes.LastSignInMethod,
            ExternalAuthErrorCodes.ProviderAlreadyLinked,
            ExternalAuthErrorCodes.UsernameAllocationFailed,
            SecurityErrorCodes.PasswordAlreadySet);
        options.MapCode(ExternalAuthErrorCodes.RegistrationDisabled, StatusCodes.Status403Forbidden);
        options.MapCode(ExternalAuthErrorCodes.ProviderNotConfigured, StatusCodes.Status503ServiceUnavailable);
    }
}
