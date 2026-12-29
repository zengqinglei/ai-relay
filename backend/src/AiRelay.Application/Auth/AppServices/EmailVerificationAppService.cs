using AiRelay.Domain.Auth.Errors;
using AiRelay.Application.Auth.Captcha;
using AiRelay.Application.Auth.EmailVerification;
using AiRelay.Application.Auth.Dtos;
using AiRelay.Application.Auth.Policies;
using AiRelay.Domain.Users.DomainServices;
using AiRelay.Domain.Users.Errors;
using AiRelay.Domain.Users.Policies;
using Leistd.Ddd.Application.AppServices;
using Leistd.ExceptionHandling;

namespace AiRelay.Application.Auth.AppServices;

public class EmailVerificationAppService(
    IUserRegistrationPolicyProvider registrationPolicy,
    ICaptchaVerifier captchaVerifier,
    EmailChallengeStore emailChallengeStore,
    UserDomainService userDomainService) : BaseAppService, IEmailVerificationAppService
{
    public async Task<EmailVerificationChallengeOutputDto> SendEmailCodeAsync(
        SendEmailCodeInputDto input,
        CancellationToken cancellationToken = default)
    {
        // 功能关闭时明确拒绝。不拒绝的话请求会一路走到摘要计算，
        // 在"密钥未配置"处失败——那个错误对调用方毫无意义，
        // 因为它真正的问题是这个功能压根没开
        var policy = await registrationPolicy.GetAsync(cancellationToken);
        if (!policy.Enabled)
        {
            throw new BusinessException(AuthErrorCodes.RegistrationDisabled, "Self sign-up is not open.");
        }

        if (!policy.EnableEmailVerification)
        {
            throw new BusinessException(AuthErrorCodes.EmailVerificationDisabled, "Email verification is not enabled.");
        }

        var isValidCaptcha = await captchaVerifier.VerifyAsync(
            input.CaptchaToken,
            input.CaptchaCode,
            cancellationToken);
        if (!isValidCaptcha)
        {
            throw new BusinessException(AuthErrorCodes.CaptchaInvalid, "The image captcha is incorrect or has expired.");
        }

        // 与建号、改邮箱同一判定：看得见软删除行、按唯一索引的原样比较。
        // 这里先放行、建号时再撞上，用户就白收了一封验证码。
        var email = EmailPolicy.Normalize(input.Email);
        if (!await userDomainService.IsEmailAvailableAsync(email, cancellationToken))
        {
            throw new BusinessException(UserErrorCodes.EmailTaken, "Email is already in use.")
                .WithData("Email", email);
        }

        return await emailChallengeStore.IssueRegistrationAsync(email, policy, cancellationToken);
    }
}
