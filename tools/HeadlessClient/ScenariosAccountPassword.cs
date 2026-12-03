using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.RegularExpressions;

namespace HeadlessClient;

/// <summary>
/// Password self-service end to end (docs/ACCOUNTS.md "Password change and reset"), with password checks on: sign up
/// over HTTP, change the password with the current one (the auth server then takes only the new one), have the host issue a
/// reset token with the real <c>dotnet hds.dll --issue-reset-token</c> command against the scenario's database, reset with
/// it, log in through auth, margin and world with the reset password, and check the token is single-use.
/// </summary>
public static partial class Scenarios
{
    public const string AccountPasswordScenario = "account-password";

    private static async Task<(HttpStatusCode Status, string Body)> PostJsonAsync(HttpClient http, string path, object body)
    {
        HttpResponseMessage r = await http.PostAsJsonAsync(path, body);
        return (r.StatusCode, await r.Content.ReadAsStringAsync());
    }

    /// <summary>Runs <c>dotnet hds.dll --issue-reset-token</c> in the server's directory against its database.</summary>
    private static async Task<(int Exit, string Output)> IssueResetTokenAsync(ServerInstance server, string username)
    {
        ProcessStartInfo start = new("dotnet")
        {
            WorkingDirectory = server.WorkingDirectory,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        start.ArgumentList.Add(server.SourceAssembly);
        start.ArgumentList.Add("--issue-reset-token");
        start.ArgumentList.Add(username);
        start.ArgumentList.Add("--ttl-hours");
        start.ArgumentList.Add("1");
        start.Environment["MXO_DB_NAME"] = server.DatabaseName;
        using Process process = Process.Start(start) ?? throw new ScenarioFailure("couldn't start the reset-token command");
        Task<string> stdout = process.StandardOutput.ReadToEndAsync();
        Task<string> stderr = process.StandardError.ReadToEndAsync();
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(60));
        await process.WaitForExitAsync(timeout.Token);
        return (process.ExitCode, await stdout + await stderr);
    }

    private static async Task AccountPassword(ScenarioContext context)
    {
        ServerAddress server = context.Server.Address;
        using HttpClient http = new() { BaseAddress = SignupUrl(context.Server), Timeout = TimeSpan.FromSeconds(30) };

        string username = "Pw" + Random.Shared.Next(100000, 999999);
        string first = ThrowawayPassword(), second = ThrowawayPassword(), third = ThrowawayPassword();
        var created = await PostJsonAsync(http, "api/signup", new { username, password = first });
        Check.Equal(HttpStatusCode.Created, created.Status, "sign-up: " + created.Body);
        uint userId = (uint)await context.Database.LongAsync($"SELECT userId FROM users WHERE username='{username}'");

        // Change: the current password is checked, the new one validated, then only the new one logs in.
        var wrong = await PostJsonAsync(http, "api/account/password", new { username, currentPassword = first + "x", newPassword = second });
        Check.Equal(HttpStatusCode.Unauthorized, wrong.Status, "change with a wrong current password: " + wrong.Body);
        var weak = await PostJsonAsync(http, "api/account/password", new { username, currentPassword = first, newPassword = "short" });
        Check.Equal(HttpStatusCode.BadRequest, weak.Status, "change to a too-short password: " + weak.Body);
        var changed = await PostJsonAsync(http, "api/account/password", new { username = username.ToLowerInvariant(), currentPassword = first, newPassword = second });
        Check.Equal(HttpStatusCode.OK, changed.Status, "change: " + changed.Body);
        Check.Equal(UsernameMismatch, await RefusedStatusAsync(server, username, first), "the old password no longer logs in");
        using (CancellationTokenSource timeout = new(TimeSpan.FromSeconds(20)))
            Check.Equal(userId, (await AuthLogin.LoginAsync(server.Host, server.AuthPort, username, second, timeout.Token)).UserId, "the new password logs in");
        Check.That(context.Server.OutputLines($"Accounts: account {userId} password changed").Count == 1, "change logged once, without secrets");

        // Reset: the host issues a token with the real command; the stored row is its hash, never the token.
        var none = await IssueResetTokenAsync(context.Server, "NoSuchUser" + userId);
        Check.Equal(2, none.Exit, "no token for an unknown account: " + none.Output);
        var issued = await IssueResetTokenAsync(context.Server, username);
        Check.Equal(0, issued.Exit, "issue a reset token: " + issued.Output);
        Match token = Regex.Match(issued.Output, @"(?<![0-9A-Z-])[0-9A-Z]{4}(-[0-9A-Z]{4}){5}(?![0-9A-Z-])");
        Check.That(token.Success, "the command printed a token: " + issued.Output);
        Check.Equal(1L, await context.Database.LongAsync($"SELECT COUNT(*) FROM account_password_resets WHERE userId={userId} AND expires_at > UTC_TIMESTAMP() AND expires_at < UTC_TIMESTAMP() + INTERVAL 61 MINUTE"), "one pending token, valid for the hour asked");
        Check.Equal(0L, await context.Database.LongAsync($"SELECT COUNT(*) FROM account_password_resets WHERE token_sha256 = '{token.Value}' OR token_sha256 = '{token.Value.Replace("-", "")}'"), "only the hash is stored");

        var badToken = await PostJsonAsync(http, "api/account/reset", new { username, token = token.Value.Replace(token.Value[0], token.Value[0] == '0' ? '1' : '0'), newPassword = third });
        Check.Equal(HttpStatusCode.Unauthorized, badToken.Status, "reset with a wrong token: " + badToken.Body);
        var reset = await PostJsonAsync(http, "api/account/reset", new { username, token = token.Value.ToLowerInvariant(), newPassword = third });
        Check.Equal(HttpStatusCode.OK, reset.Status, "reset: " + reset.Body);
        var reused = await PostJsonAsync(http, "api/account/reset", new { username, token = token.Value, newPassword = ThrowawayPassword() });
        Check.Equal(HttpStatusCode.Unauthorized, reused.Status, "the token works once: " + reused.Body);
        Check.Equal(0L, await context.Database.LongAsync($"SELECT COUNT(*) FROM account_password_resets WHERE userId={userId}"), "the used token is gone");
        Check.Equal(UsernameMismatch, await RefusedStatusAsync(server, username, second), "the pre-reset password no longer logs in");

        // The reset password goes all the way into the world.
        const uint charId = 30311; // rsivalues.charid is a signed smallint
        await AddCharacterAsync(context.Database, userId, charId, "PasswordQA");
        using (HeadlessPlayer player = await HeadlessPlayer.LoginAsync(server, username, "PasswordQA", third))
        {
            await player.EnterWorldAsync();
            Check.That(player.World.Problems.Count == 0, "world after reset: " + string.Join("; ", player.World.Problems));
            await QuitAsync(player);
        }

        string output = context.Server.FullOutput();
        Check.That(!output.Contains(first, StringComparison.Ordinal) && !output.Contains(second, StringComparison.Ordinal) &&
                   !output.Contains(third, StringComparison.Ordinal) && !output.Contains(token.Value, StringComparison.Ordinal),
            "no password or token in the server output");
        Check.That(!context.ServerProblems().Any(), "server problems: " + string.Join("; ", context.ServerProblems()));
        Console.WriteLine($"  account-password: account {userId} changed its password, reset it with a host-issued token (single use), and entered the world with it");
    }
}
