using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Leistd.Security.OneTimeCodes;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Users.Policies;
using AiRelay.Infrastructure.Persistence;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace AiRelay.IntegrationTests;

public sealed class PasswordRehashTests(ProjectWebApplicationFactory factory) : IClassFixture<ProjectWebApplicationFactory>
{
    private const string Password = "PasswordRehashTests!Pw";
    private const string RecoveryCode = "abcdefgh23456789";

    [Theory]
    [InlineData("allowed", true)]
    [InlineData("two-factor", true)]
    [InlineData("disabled", false)]
    [InlineData("locked", false)]
    [InlineData("wrong-password", false)]
    public async Task Only_an_allowed_correct_password_is_rehashed_and_the_security_version_survives(
        string state, bool expectedUpgrade)
    {
        var native = new PasswordHasher<object>(Options.Create(new PasswordHasherOptions { IterationCount = 100 }));
        var oldHash = native.HashPassword(new object(), Password);
        var username = $"rehash_{Guid.NewGuid():N}"[..30];
        var user = new User(username, $"{username}@example.test", oldHash);
        if (state == "disabled") user.Disable();
        if (state == "locked") user.Lock();
        if (state == "two-factor") user.EnableTwoFactor("unused-for-recovery", [RecoveryCodes.Hash(RecoveryCode)], 0);
        var stamp = user.SecurityStamp;

        await using (var setup = factory.Services.CreateAsyncScope())
        {
            var db = setup.ServiceProvider.GetRequiredService<AiRelayDbContext>();
            db.Users.Add(user);
            await db.SaveChangesAsync();
        }

        using var client = factory.CreateProjectClient();
        using var response = await client.PostAsJsonAsync("/api/v1/auth/session-login", new
        {
            UsernameOrEmail = username,
            Password = state == "wrong-password" ? "wrong-password" : Password
        });
        Assert.Equal(expectedUpgrade, response.IsSuccessStatusCode);

        await using (var check = factory.Services.CreateAsyncScope())
        {
            var db = check.ServiceProvider.GetRequiredService<AiRelayDbContext>();
            var stored = await db.Users.AsNoTracking().SingleAsync(item => item.Id == user.Id);
            Assert.Equal(stamp, stored.SecurityStamp);
            Assert.Equal(expectedUpgrade, stored.PasswordHash != oldHash);
            var current = check.ServiceProvider.GetRequiredService<IPasswordHasher<object>>();
            Assert.Equal(expectedUpgrade ? PasswordVerificationResult.Success : PasswordVerificationResult.SuccessRehashNeeded,
                current.VerifyHashedPassword(new object(), stored.PasswordHash!, Password));
        }

        if (state == "two-factor")
        {
            // 还要第二步：只写待完成登录的临时 Cookie，不写会话 Cookie
            Assert.Equal(PendingSignIn.SetCookies(factory, response).Count, response.Headers.GetValues("Set-Cookie").Count());
            var body = await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.True(body.GetProperty("requiresTwoFactor").GetBoolean());
            client.DefaultRequestHeaders.Add("Cookie", PendingSignIn.Read(factory, response));
            using var completion = await client.PostAsJsonAsync("/api/v1/auth/two-factor", new { RecoveryCode });
            Assert.Equal(HttpStatusCode.NoContent, completion.StatusCode);
        }
    }

    // 登录只设与新建口令相同的上限：策略允许的最长口令能登录，策略生效前设置的短口令也能登录。
    [Theory]
    [InlineData(4, true)]
    [InlineData(101, true)]
    [InlineData(PasswordPolicy.MaximumLength, true)]
    [InlineData(PasswordPolicy.MaximumLength + 1, false)]
    public async Task Login_accepts_any_stored_password_up_to_the_creation_limit(int length, bool accepted)
    {
        var password = new string('p', length);
        var username = $"len_{Guid.NewGuid():N}"[..30];
        await using (var setup = factory.Services.CreateAsyncScope())
        {
            var hasher = setup.ServiceProvider.GetRequiredService<IPasswordHasher<object>>();
            var db = setup.ServiceProvider.GetRequiredService<AiRelayDbContext>();
            db.Users.Add(new User(username, $"{username}@example.test", hasher.HashPassword(new object(), password)));
            await db.SaveChangesAsync();
        }

        using var client = factory.CreateProjectClient();
        using var response = await client.PostAsJsonAsync("/api/v1/auth/session-login", new { UsernameOrEmail = username, Password = password });
        Assert.Equal(accepted ? HttpStatusCode.OK : HttpStatusCode.BadRequest, response.StatusCode);
    }
}
