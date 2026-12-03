using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using hds.accounts;
using Microsoft.AspNetCore.Builder;

namespace hds.Tests;

// Password change and host-issued reset tokens (docs/ACCOUNTS.md "Password change and reset"): the service with an
// in-memory store, and the HTTP endpoints on a real SignupHost bound to a free loopback port.
public class AccountSelfServiceTests
{
    private static byte[] Ascii(string text) => Encoding.ASCII.GetBytes(text);
    private static readonly IPAddress Remote = IPAddress.Parse("203.0.113.9");
    private static readonly DateTime Start = new(2026, 12, 2, 12, 0, 0, DateTimeKind.Utc);

    private sealed class FakeStore : IAccountSelfServiceStore
    {
        public readonly Dictionary<string, LoginAccount> Rows = new(StringComparer.OrdinalIgnoreCase);
        public readonly Dictionary<uint, (byte[] Hash, DateTime Expires)> Tokens = new();
        public int Writes;
        public bool Fail;

        public LoginAccount Add(uint id, string name, string password, int status = 0)
        {
            var row = new LoginAccount { UserId = id, Username = name, Digest = PasswordHasher.Hash(Ascii(password), 2_000), Status = status };
            Rows[name] = row;
            return row;
        }

        public LoginAccount? FindForLogin(string username)
        {
            if (Fail) throw new InvalidOperationException("db down");
            return username != null && Rows.TryGetValue(username, out var row) ? row : null;
        }

        public void UpgradeDigest(uint userId, string digest) => Rows.Values.Single(r => r.UserId == userId).Digest = digest;

        public void SetPassword(uint userId, string digest)
        {
            LoginAccount row = Rows.Values.Single(r => r.UserId == userId);
            row.Digest = digest;
            row.LegacyMd5 = null;
            Tokens.Remove(userId);
            Writes++;
        }

        public void StoreResetToken(uint userId, byte[] tokenHash, DateTime expiresUtc) => Tokens[userId] = (tokenHash, expiresUtc);

        public bool ConsumeResetToken(uint userId, byte[] tokenHash, DateTime nowUtc)
        {
            if (!Tokens.TryGetValue(userId, out var t) || !t.Hash.SequenceEqual(tokenHash) || t.Expires <= nowUtc) return false;
            Tokens.Remove(userId);
            return true;
        }
    }

    private static LoginThrottle Throttle(Func<DateTime> clock) => new(new LoginThrottleOptions(), clock);

    private static AccountSelfService Service(FakeStore store, Func<DateTime>? clock = null, LoginThrottle? throttle = null)
    {
        clock ??= () => Start;
        return new AccountSelfService(store, throttle ?? Throttle(clock), password => PasswordHasher.Hash(password, 2_000), clock);
    }

    private static bool Verifies(FakeStore store, string name, string password) =>
        PasswordHasher.Verify(Ascii(password), store.Rows[name].Digest, out _);

    // ---------- change ----------

    [Fact]
    public async Task Change_needs_the_current_password_and_writes_a_new_digest()
    {
        var store = new FakeStore();
        store.Add(7, "Neo", "old password 1");
        var service = Service(store);

        PasswordChangeResult wrong = await service.ChangePasswordAsync(
            new ChangePasswordRequest { Username = "neo", CurrentPassword = "not it at all", NewPassword = "brand new pass" }, Remote, default);
        Assert.Equal(PasswordChangeOutcome.BadCredentials, wrong.Outcome);
        Assert.Equal(0, store.Writes);

        PasswordChangeResult ok = await service.ChangePasswordAsync(
            new ChangePasswordRequest { Username = " NEO ", CurrentPassword = "old password 1", NewPassword = "brand new pass" }, Remote, default);
        Assert.Equal(PasswordChangeOutcome.Changed, ok.Outcome);
        Assert.Equal(7u, ok.UserId);
        Assert.True(Verifies(store, "Neo", "brand new pass"));
        Assert.False(Verifies(store, "Neo", "old password 1"));
    }

    [Fact]
    public async Task Change_unknown_user_looks_like_a_wrong_password()
    {
        var store = new FakeStore();
        store.Add(7, "Neo", "old password 1");
        PasswordChangeResult r = await Service(store).ChangePasswordAsync(
            new ChangePasswordRequest { Username = "Nobody", CurrentPassword = "old password 1", NewPassword = "brand new pass" }, Remote, default);
        Assert.Equal(PasswordChangeOutcome.BadCredentials, r.Outcome);
    }

    [Theory]
    [InlineData("short")]
    [InlineData("Trinity123")] // equals the username, case-insensitively
    [InlineData("café au lait!!")] // not ASCII: the launcher couldn't send it
    [InlineData(null)]
    public async Task Change_validates_the_new_password_before_touching_the_account(string? newPassword)
    {
        var store = new FakeStore();
        store.Add(8, "trinity123", "old password 1");
        var service = Service(store);
        PasswordChangeResult r = await service.ChangePasswordAsync(
            new ChangePasswordRequest { Username = "trinity123", CurrentPassword = "wrong one here", NewPassword = newPassword }, Remote, default);
        Assert.Equal(PasswordChangeOutcome.InvalidPassword, r.Outcome);
        Assert.Equal(0, store.Writes);
    }

    [Fact]
    public async Task Change_counts_wrong_guesses_against_the_shared_login_lockout()
    {
        DateTime now = Start;
        var store = new FakeStore();
        store.Add(9, "Morpheus", "right password");
        var throttle = Throttle(() => now);
        var service = Service(store, () => now, throttle);
        for (int i = 0; i < 5; i++)
            Assert.Equal(PasswordChangeOutcome.BadCredentials, (await service.ChangePasswordAsync(
                new ChangePasswordRequest { Username = "Morpheus", CurrentPassword = "guess number " + i, NewPassword = "brand new pass" }, Remote, default)).Outcome);
        PasswordChangeResult locked = await service.ChangePasswordAsync(
            new ChangePasswordRequest { Username = "Morpheus", CurrentPassword = "right password", NewPassword = "brand new pass" }, Remote, default);
        Assert.Equal(PasswordChangeOutcome.Locked, locked.Outcome);
        Assert.Equal(TimeSpan.FromSeconds(30), locked.RetryAfter);
        // the same throttle the auth server consults: a login is locked too
        Assert.Equal(LoginOutcome.Locked, new AccountLogin(store, throttle).Authenticate("Morpheus", Ascii("right password"), Remote, false).Outcome);
        Assert.Equal(0, store.Writes);
    }

    [Fact]
    public async Task Change_refuses_banned_accounts_after_the_password()
    {
        var store = new FakeStore();
        store.Add(10, "Banned", "right password", status: AccountLogin.StatusBanned);
        var service = Service(store);
        Assert.Equal(PasswordChangeOutcome.BadCredentials, (await service.ChangePasswordAsync(
            new ChangePasswordRequest { Username = "Banned", CurrentPassword = "a wrong guess", NewPassword = "brand new pass" }, Remote, default)).Outcome);
        Assert.Equal(PasswordChangeOutcome.AccountUnavailable, (await service.ChangePasswordAsync(
            new ChangePasswordRequest { Username = "Banned", CurrentPassword = "right password", NewPassword = "brand new pass" }, Remote, default)).Outcome);
        Assert.Equal(0, store.Writes);
    }

    [Fact]
    public async Task Change_store_failure_is_generic()
    {
        var store = new FakeStore { Fail = true };
        PasswordChangeResult r = await Service(store).ChangePasswordAsync(
            new ChangePasswordRequest { Username = "Neo", CurrentPassword = "old password 1", NewPassword = "brand new pass" }, Remote, default);
        Assert.Equal(PasswordChangeOutcome.Unavailable, r.Outcome);
    }

    // ---------- reset tokens ----------

    [Fact]
    public void Tokens_are_random_grouped_and_normalize()
    {
        string a = ResetTokens.Generate(), b = ResetTokens.Generate();
        Assert.NotEqual(a, b);
        Assert.Matches("^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$", a);
        Assert.Equal(a.Replace("-", ""), ResetTokens.Normalize(a.ToLowerInvariant().Replace("-", " ")));
        // Crockford look-alikes fold: O -> 0, I/L -> 1
        Assert.Equal("01" + new string('1', 22), ResetTokens.Normalize("OI" + new string('l', 22)));
        Assert.Null(ResetTokens.Normalize("too-short"));
        Assert.Null(ResetTokens.Normalize(a + "X"));
        Assert.Null(ResetTokens.Normalize(a.Replace(a[0], 'U')));
        Assert.Null(ResetTokens.Normalize(null!));
        Assert.Equal(32, ResetTokens.Hash(a)!.Length);
        Assert.Equal(ResetTokens.Hash(a), ResetTokens.Hash(a.ToLowerInvariant()));
    }

    [Fact]
    public async Task Reset_with_an_issued_token_sets_the_password_once()
    {
        var store = new FakeStore();
        store.Add(11, "Trinity", "forgotten password");
        var service = Service(store);
        IssuedResetToken issued = service.IssueResetToken("trinity")!;
        Assert.Equal(11u, issued.UserId);
        Assert.Equal(Start + ResetTokens.DefaultLifetime, issued.ExpiresUtc);
        Assert.False(store.Tokens[11].Hash.SequenceEqual(Ascii(issued.Token.Replace("-", ""))), "only the hash is stored");

        PasswordChangeResult ok = await service.ResetPasswordAsync(new ResetPasswordRequest { Username = "Trinity", Token = issued.Token.ToLowerInvariant(), NewPassword = "remembered now" }, default);
        Assert.Equal(PasswordChangeOutcome.Changed, ok.Outcome);
        Assert.True(Verifies(store, "Trinity", "remembered now"));

        PasswordChangeResult again = await service.ResetPasswordAsync(new ResetPasswordRequest { Username = "Trinity", Token = issued.Token, NewPassword = "a third password" }, default);
        Assert.Equal(PasswordChangeOutcome.InvalidToken, again.Outcome);
        Assert.True(Verifies(store, "Trinity", "remembered now"));
    }

    [Fact]
    public async Task Reset_refuses_wrong_expired_replaced_and_foreign_tokens_alike()
    {
        DateTime now = Start;
        var store = new FakeStore();
        store.Add(12, "Switch", "password one!");
        store.Add(13, "Apoc", "password two!");
        var service = Service(store, () => now);
        IssuedResetToken first = service.IssueResetToken("Switch", TimeSpan.FromHours(1))!;
        IssuedResetToken apoc = service.IssueResetToken("Apoc")!;

        async Task<PasswordChangeOutcome> Try(string user, string token) =>
            (await service.ResetPasswordAsync(new ResetPasswordRequest { Username = user, Token = token, NewPassword = "brand new pass" }, default)).Outcome;

        Assert.Equal(PasswordChangeOutcome.InvalidToken, await Try("Switch", ResetTokens.Generate()));
        Assert.Equal(PasswordChangeOutcome.InvalidToken, await Try("Switch", apoc.Token)); // another account's token
        Assert.Equal(PasswordChangeOutcome.InvalidToken, await Try("Nobody", first.Token));
        Assert.Equal(PasswordChangeOutcome.InvalidToken, await Try("Switch", "not a token"));
        IssuedResetToken second = service.IssueResetToken("Switch", TimeSpan.FromHours(1))!;
        Assert.Equal(PasswordChangeOutcome.InvalidToken, await Try("Switch", first.Token)); // replaced
        now = now.AddHours(1).AddSeconds(1);
        Assert.Equal(PasswordChangeOutcome.InvalidToken, await Try("Switch", second.Token)); // expired
        Assert.Equal(0, store.Writes);
        Assert.True(Verifies(store, "Switch", "password one!"));
        Assert.Equal(PasswordChangeOutcome.InvalidPassword,
            (await service.ResetPasswordAsync(new ResetPasswordRequest { Username = "Apoc", Token = apoc.Token, NewPassword = "short" }, default)).Outcome);
        Assert.True(store.Tokens.ContainsKey(13), "a refused new password doesn't burn the token");
    }

    [Fact]
    public async Task Reset_clears_a_lockout_and_a_change_drops_pending_tokens()
    {
        DateTime now = Start;
        var store = new FakeStore();
        store.Add(14, "Tank", "first password");
        var throttle = Throttle(() => now);
        var service = Service(store, () => now, throttle);
        var login = new AccountLogin(store, throttle);
        for (int i = 0; i < 5; i++) login.Authenticate("Tank", Ascii("guess " + i), Remote, false);
        Assert.Equal(LoginOutcome.Locked, login.Authenticate("Tank", Ascii("first password"), Remote, false).Outcome);

        IssuedResetToken token = service.IssueResetToken("Tank")!;
        Assert.Equal(PasswordChangeOutcome.Changed, (await service.ResetPasswordAsync(new ResetPasswordRequest { Username = "Tank", Token = token.Token, NewPassword = "second password" }, default)).Outcome);
        Assert.Equal(LoginOutcome.Ok, login.Authenticate("Tank", Ascii("second password"), Remote, false).Outcome);

        IssuedResetToken stale = service.IssueResetToken("Tank")!;
        Assert.Equal(PasswordChangeOutcome.Changed, (await service.ChangePasswordAsync(
            new ChangePasswordRequest { Username = "Tank", CurrentPassword = "second password", NewPassword = "third password" }, Remote, default)).Outcome);
        Assert.Equal(PasswordChangeOutcome.InvalidToken, (await service.ResetPasswordAsync(new ResetPasswordRequest { Username = "Tank", Token = stale.Token, NewPassword = "fourth password" }, default)).Outcome);
    }

    [Fact]
    public void Issue_refuses_unknown_accounts_and_silly_lifetimes()
    {
        var store = new FakeStore();
        store.Add(15, "Dozer", "a password here");
        var service = Service(store);
        Assert.Null(service.IssueResetToken("Nobody"));
        Assert.Throws<ArgumentOutOfRangeException>(() => service.IssueResetToken("Dozer", TimeSpan.Zero));
        Assert.Throws<ArgumentOutOfRangeException>(() => service.IssueResetToken("Dozer", TimeSpan.FromDays(8)));
        Assert.Empty(store.Tokens);
    }

    // ---------- HTTP ----------

    private sealed class EmptySignupStore : ISignupStore
    {
        public bool UsernameTaken(string username) => false;
        public uint Create(NewAccount account) => 1;
    }

    private static async Task<(WebApplication App, HttpClient Http)> StartHost(FakeStore store, int accountLimit = 20)
    {
        var settings = new SignupSettings { Enabled = true, Url = "http://127.0.0.1:0", AccountPerIpLimit = accountLimit };
        var signup = new SignupService(new EmptySignupStore(), new NoBotCheck(), password => PasswordHasher.Hash(password, 2_000));
        WebApplication app = await SignupHost.StartAsync(settings, signup, Service(store));
        return (app, new HttpClient { BaseAddress = new Uri(app.Urls.First().TrimEnd('/') + "/") });
    }

    private static async Task<(HttpStatusCode Status, string? Error)> Post(HttpClient http, string path, object body)
    {
        HttpResponseMessage r = await http.PostAsJsonAsync(path, body);
        using JsonDocument doc = JsonDocument.Parse(await r.Content.ReadAsStringAsync());
        return (r.StatusCode, doc.RootElement.TryGetProperty("error", out JsonElement e) ? e.GetString() : null);
    }

    [Fact]
    public async Task Http_password_change_and_reset()
    {
        var store = new FakeStore();
        store.Add(21, "Niobe", "logos captain!");
        var (app, http) = await StartHost(store);
        try
        {
            Assert.Equal((HttpStatusCode.Unauthorized, "bad_credentials"), await Post(http, "api/account/password",
                new { username = "Niobe", currentPassword = "wrong guess!!", newPassword = "a new password" }));
            Assert.Equal((HttpStatusCode.BadRequest, "invalid_password"), await Post(http, "api/account/password",
                new { username = "Niobe", currentPassword = "logos captain!", newPassword = "short" }));
            Assert.Equal((HttpStatusCode.OK, (string?)null), await Post(http, "api/account/password",
                new { username = "Niobe", currentPassword = "logos captain!", newPassword = "a new password" }));
            Assert.True(Verifies(store, "Niobe", "a new password"));

            Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await http.PostAsync("api/account/password", new StringContent("username=Niobe"))).StatusCode);
            Assert.Equal(HttpStatusCode.BadRequest, (await http.PostAsync("api/account/reset", new StringContent("{", Encoding.UTF8, "application/json"))).StatusCode);

            Assert.Equal((HttpStatusCode.Unauthorized, "invalid_token"), await Post(http, "api/account/reset",
                new { username = "Niobe", token = ResetTokens.Generate(), newPassword = "reset password" }));
            string token = Service(store).IssueResetToken("Niobe")!.Token;
            Assert.Equal((HttpStatusCode.OK, (string?)null), await Post(http, "api/account/reset",
                new { username = "Niobe", token, newPassword = "reset password" }));
            Assert.True(Verifies(store, "Niobe", "reset password"));
            Assert.Equal((HttpStatusCode.Unauthorized, "invalid_token"), await Post(http, "api/account/reset",
                new { username = "Niobe", token, newPassword = "reset again!!" }));
        }
        finally
        {
            http.Dispose();
            await app.StopAsync();
        }
    }

    [Fact]
    public async Task Http_account_endpoints_have_their_own_per_address_limit()
    {
        var store = new FakeStore();
        store.Add(22, "Ghost", "a real password");
        var (app, http) = await StartHost(store, accountLimit: 3);
        try
        {
            for (int i = 0; i < 3; i++)
                Assert.Equal(HttpStatusCode.Unauthorized, (await Post(http, "api/account/reset", new { username = "Ghost", token = ResetTokens.Generate(), newPassword = "whatever pass" })).Status);
            Assert.Equal((HttpStatusCode.TooManyRequests, "rate_limited"), await Post(http, "api/account/password",
                new { username = "Ghost", currentPassword = "a real password", newPassword = "whatever pass" }));
            // sign-up has its own bucket
            Assert.Equal(HttpStatusCode.Created, (await http.PostAsJsonAsync("api/signup", new { username = "Sparks", password = "a fine password" })).StatusCode);
        }
        finally
        {
            http.Dispose();
            await app.StopAsync();
        }
    }
}
