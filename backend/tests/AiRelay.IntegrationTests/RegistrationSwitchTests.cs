using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AiRelay.Application.Settings.Provider;
using AiRelay.Domain.Auth.Errors;

namespace AiRelay.IntegrationTests;

/// <summary>
/// 租户可以关闭自助注册：注册与注册验证码都被拒（带码的 403），登录页读到的注册摘要随之变化。
/// 界面隐藏入口不代替这里的拒绝——先打开注册页、之后才关闭，提交照样被挡住。
/// </summary>
public sealed class RegistrationSwitchTests(ProjectWebApplicationFactory factory)
    : IClassFixture<ProjectWebApplicationFactory>
{
    [Fact]
    public async Task Closing_self_sign_up_rejects_registration_and_tells_the_sign_in_page()
    {
        using var anonymous = ProjectWebApplicationFactory.CreateProjectClient(factory);
        Assert.True(await RegistrationEnabledAsync(anonymous));

        using var admin = await factory.LoginAsync("admin", ProjectWebApplicationFactory.TestAdminPassword);
        await SetAsync(admin.Client, "false");
        try
        {
            Assert.False(await RegistrationEnabledAsync(anonymous));

            using var register = await anonymous.PostAsJsonAsync("/api/v1/auth/register", new
            {
                Username = "closed_sign_up",
                Email = "closed@example.test",
                Password = "ClosedSignUp!Pw1",
                CaptchaToken = "any",
                CaptchaCode = "any"
            });
            await AssertRejectedAsync(register);

            using var sendCode = await anonymous.PostAsJsonAsync("/api/v1/auth/send-email-code", new
            {
                Email = "closed@example.test",
                CaptchaToken = "any",
                CaptchaCode = "any"
            });
            await AssertRejectedAsync(sendCode);
        }
        finally
        {
            await SetAsync(admin.Client, null);
        }

        Assert.True(await RegistrationEnabledAsync(anonymous));
    }

    private static async Task<bool> RegistrationEnabledAsync(HttpClient client)
        => (await client.GetFromJsonAsync<JsonElement>("/api/v1/auth/security-config"))
            .GetProperty("registrationEnabled").GetBoolean();

    private static async Task AssertRejectedAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(AuthErrorCodes.RegistrationDisabled, body.RootElement.GetProperty("code").GetString());
    }

    private static async Task SetAsync(HttpClient client, string? value)
    {
        using var response = await client.PutAsJsonAsync(
            "/api/v1/settings/current-tenant",
            new { Name = SettingConstant.Registration.Enabled, Value = value });
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
    }
}
