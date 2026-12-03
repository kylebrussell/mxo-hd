using System;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace hds.accounts
{
    public sealed class ChangePasswordRequest
    {
        public string Username { get; set; }
        public string CurrentPassword { get; set; }
        public string NewPassword { get; set; }
    }

    public sealed class ResetPasswordRequest
    {
        public string Username { get; set; }
        /// <summary>The one-time token the host issued (<c>--issue-reset-token</c>), with or without dashes.</summary>
        public string Token { get; set; }
        public string NewPassword { get; set; }
    }

    public enum PasswordChangeOutcome
    {
        Changed,
        /// <summary>Wrong current password or unknown user (one answer for both, as at auth).</summary>
        BadCredentials,
        /// <summary>The login throttle has the account or address locked.</summary>
        Locked,
        /// <summary>Banned or disabled: the password was right, but the account can't be changed from outside.</summary>
        AccountUnavailable,
        InvalidPassword,
        /// <summary>Reset only: unknown user, wrong, used or expired token (one answer for all).</summary>
        InvalidToken,
        Unavailable,
    }

    public sealed class PasswordChangeResult
    {
        public PasswordChangeOutcome Outcome { get; set; }
        public uint UserId { get; set; }
        public TimeSpan RetryAfter { get; set; }
    }

    /// <summary>A reset token as the store keeps it: only the SHA-256 of the token, never the token.</summary>
    public sealed class IssuedResetToken
    {
        public uint UserId { get; set; }
        public string Username { get; set; }
        public string Token { get; set; }
        public DateTime ExpiresUtc { get; set; }
    }

    /// <summary>What password self-service needs from the users table, on top of the login lookup.</summary>
    public interface IAccountSelfServiceStore : ILoginStore
    {
        /// <summary>Writes a new digest, clears every legacy password column and drops any pending reset token.</summary>
        void SetPassword(uint userId, string digest);
        /// <summary>Stores (or replaces) the account's single pending reset token.</summary>
        void StoreResetToken(uint userId, byte[] tokenHash, DateTime expiresUtc);
        /// <summary>Deletes the account's token if it matches and hasn't expired; true when exactly that happened.</summary>
        bool ConsumeResetToken(uint userId, byte[] tokenHash, DateTime nowUtc);
    }

    /// <summary>
    /// Host-issued password reset tokens. There is no email from this server: the host runs
    /// <c>dotnet hds.dll --issue-reset-token &lt;user&gt;</c> after checking who's asking (Discord, forum, in person) and
    /// hands the token over. 120 random bits, written as six groups of four Crockford base32 characters; the store keeps
    /// only SHA-256 of the canonical form (the token is random, so a slow hash adds nothing).
    /// </summary>
    public static class ResetTokens
    {
        public const int TokenBytes = 15;
        public static readonly TimeSpan DefaultLifetime = TimeSpan.FromHours(24);
        public static readonly TimeSpan MaxLifetime = TimeSpan.FromDays(7);
        private const string Alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford: no I, L, O, U

        public static string Generate()
        {
            byte[] bytes = RandomNumberGenerator.GetBytes(TokenBytes);
            var text = new StringBuilder(29);
            int buffer = 0, bits = 0, written = 0;
            foreach (byte b in bytes)
            {
                buffer = (buffer << 8) | b;
                bits += 8;
                while (bits >= 5)
                {
                    bits -= 5;
                    if (written > 0 && written % 4 == 0) text.Append('-');
                    text.Append(Alphabet[(buffer >> bits) & 31]);
                    written++;
                }
            }
            Array.Clear(bytes, 0, bytes.Length);
            return text.ToString();
        }

        /// <summary>
        /// The canonical form: separators and spaces dropped, upper case, Crockford's look-alikes folded (I and L to 1,
        /// O to 0). Null when what's left isn't 24 base32 characters.
        /// </summary>
        public static string Normalize(string token)
        {
            if (string.IsNullOrEmpty(token) || token.Length > 64) return null;
            var text = new StringBuilder(24);
            foreach (char raw in token)
            {
                if (raw == '-' || raw == ' ') continue;
                char c = char.ToUpperInvariant(raw);
                if (c == 'I' || c == 'L') c = '1';
                else if (c == 'O') c = '0';
                if (Alphabet.IndexOf(c) < 0) return null;
                text.Append(c);
            }
            return text.Length == TokenBytes * 8 / 5 ? text.ToString() : null;
        }

        /// <summary>SHA-256 of the canonical token, or null for something that can't be a token.</summary>
        public static byte[] Hash(string token)
        {
            string canonical = Normalize(token);
            return canonical == null ? null : SHA256.HashData(Encoding.ASCII.GetBytes(canonical));
        }
    }

    /// <summary>
    /// Password change (knowing the current password) and reset (with a host-issued token), apart from HTTP so they can
    /// be tested. The current password goes through <see cref="AccountLogin"/>, so the same lockout counts guesses here
    /// and at the auth server. Plaintext passwords live only in the request object and the one hashing call.
    /// </summary>
    public sealed class AccountSelfService
    {
        private readonly IAccountSelfServiceStore store;
        private readonly AccountLogin login;
        private readonly LoginThrottle throttle;
        private readonly Func<byte[], string> hash;
        private readonly Func<DateTime> clock;

        public AccountSelfService(IAccountSelfServiceStore store, LoginThrottle throttle, Func<byte[], string> hash = null, Func<DateTime> clock = null)
        {
            this.store = store;
            this.throttle = throttle;
            login = new AccountLogin(store, throttle);
            this.hash = hash ?? PasswordHasher.Hash;
            this.clock = clock ?? (() => DateTime.UtcNow);
        }

        public async Task<PasswordChangeResult> ChangePasswordAsync(ChangePasswordRequest request, IPAddress address, CancellationToken cancel)
        {
            string username = request?.Username?.Trim();
            if (string.IsNullOrEmpty(username) || request.CurrentPassword == null || request.CurrentPassword.Length > AccountRules.PasswordMax * 4)
                return new PasswordChangeResult { Outcome = PasswordChangeOutcome.BadCredentials };
            if (!NewPasswordFits(username, request.NewPassword))
                return new PasswordChangeResult { Outcome = PasswordChangeOutcome.InvalidPassword };

            byte[] current = Encoding.ASCII.GetBytes(request.CurrentPassword);
            LoginResult checkedLogin;
            try
            {
                // PBKDF2 off the request thread; AccountLogin never throws for a store failure (it answers Unavailable).
                checkedLogin = await Task.Run(() => login.Authenticate(username, current, address, false), cancel);
            }
            finally
            {
                Array.Clear(current, 0, current.Length);
            }
            switch (checkedLogin.Outcome)
            {
                case LoginOutcome.Ok:
                    break;
                case LoginOutcome.Locked:
                    return new PasswordChangeResult { Outcome = PasswordChangeOutcome.Locked, RetryAfter = checkedLogin.RetryAfter };
                case LoginOutcome.Banned:
                case LoginOutcome.Inactive:
                    return new PasswordChangeResult { Outcome = PasswordChangeOutcome.AccountUnavailable };
                case LoginOutcome.Unavailable:
                    return new PasswordChangeResult { Outcome = PasswordChangeOutcome.Unavailable };
                default:
                    return new PasswordChangeResult { Outcome = PasswordChangeOutcome.BadCredentials };
            }
            return await WriteAsync(checkedLogin.UserId, request.NewPassword, cancel);
        }

        public async Task<PasswordChangeResult> ResetPasswordAsync(ResetPasswordRequest request, CancellationToken cancel)
        {
            string username = request?.Username?.Trim();
            if (!NewPasswordFits(username ?? "", request?.NewPassword))
                return new PasswordChangeResult { Outcome = PasswordChangeOutcome.InvalidPassword };
            byte[] tokenHash = ResetTokens.Hash(request.Token);
            if (string.IsNullOrEmpty(username) || tokenHash == null)
                return new PasswordChangeResult { Outcome = PasswordChangeOutcome.InvalidToken };
            try
            {
                LoginAccount account = store.FindForLogin(username);
                if (account == null || !store.ConsumeResetToken(account.UserId, tokenHash, clock()))
                    return new PasswordChangeResult { Outcome = PasswordChangeOutcome.InvalidToken };
                PasswordChangeResult result = await WriteAsync(account.UserId, request.NewPassword, cancel);
                // The owner proved themselves another way: a lockout from earlier guesses shouldn't keep them out.
                if (result.Outcome == PasswordChangeOutcome.Changed) throttle.RecordSuccess(username);
                return result;
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception e)
            {
                Output.WriteLine("Accounts: password reset failed (" + e.GetType().Name + ")");
                return new PasswordChangeResult { Outcome = PasswordChangeOutcome.Unavailable };
            }
        }

        /// <summary>A fresh token for the account (replacing any pending one), or null when there's no such account.</summary>
        public IssuedResetToken IssueResetToken(string username, TimeSpan? lifetime = null)
        {
            TimeSpan ttl = lifetime ?? ResetTokens.DefaultLifetime;
            if (ttl <= TimeSpan.Zero || ttl > ResetTokens.MaxLifetime) throw new ArgumentOutOfRangeException(nameof(lifetime));
            LoginAccount account = store.FindForLogin(username?.Trim());
            if (account == null) return null;
            string token = ResetTokens.Generate();
            DateTime expires = clock().Add(ttl);
            store.StoreResetToken(account.UserId, ResetTokens.Hash(token), expires);
            return new IssuedResetToken { UserId = account.UserId, Username = account.Username, Token = token, ExpiresUtc = expires };
        }

        private static bool NewPasswordFits(string username, string password) =>
            AccountRules.IsValidPassword(password) && !string.Equals(username, password, StringComparison.OrdinalIgnoreCase);

        private async Task<PasswordChangeResult> WriteAsync(uint userId, string newPassword, CancellationToken cancel)
        {
            byte[] password = AccountRules.PasswordBytes(newPassword);
            try
            {
                string digest = await Task.Run(() => hash(password), cancel);
                store.SetPassword(userId, digest);
                Output.WriteLine("Accounts: account " + userId + " password changed");
                return new PasswordChangeResult { Outcome = PasswordChangeOutcome.Changed, UserId = userId };
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception e)
            {
                Output.WriteLine("Accounts: password change for account " + userId + " failed (" + e.GetType().Name + ")");
                return new PasswordChangeResult { Outcome = PasswordChangeOutcome.Unavailable };
            }
            finally
            {
                Array.Clear(password, 0, password.Length);
            }
        }
    }
}
