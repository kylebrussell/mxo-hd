using System;
using Microsoft.AspNetCore.Builder;
using hds.shared;

namespace hds.accounts
{
    /// <summary>hds entry points for accounts: the sign-up API at startup and the one-off rekey command.</summary>
    public static class AccountCommands
    {
        private static WebApplication signup;

        public static void StartSignupIfEnabled()
        {
            SignupSettings settings = SignupSettings.FromEnvironment();
            if (!settings.Enabled) return;
            var store = AccountStore.FromConfig();
            var service = new SignupService(store, SignupHost.BotCheckFor(settings));
            var accounts = new AccountSelfService(store, LoginThrottle.Shared);
            signup = SignupHost.StartAsync(settings, service, accounts).GetAwaiter().GetResult();
            Console.CancelKeyPress += (sender, e) =>
            {
                try
                {
                    signup?.StopAsync().GetAwaiter().GetResult();
                }
                catch (Exception)
                {
                    // shutting down anyway
                }
            };
        }

        /// <summary>
        /// <c>dotnet hds.dll --issue-reset-token &lt;username&gt; [--ttl-hours N]</c>: prints a one-time password reset token
        /// for the account (replacing any earlier one), valid 24 h by default and at most 7 days. The player enters it on the
        /// web front door's "Reset password" form (POST /api/account/reset). Nothing is emailed or logged; only the token's
        /// SHA-256 is stored. Exit code 2 when there's no such account.
        /// </summary>
        public static int IssueResetToken(string[] args)
        {
            int at = Array.IndexOf(args, "--issue-reset-token");
            string username = at >= 0 && at + 1 < args.Length ? args[at + 1] : null;
            if (string.IsNullOrWhiteSpace(username) || username.StartsWith("--", StringComparison.Ordinal))
            {
                Console.Error.WriteLine("Usage: dotnet hds.dll --issue-reset-token <username> [--ttl-hours N]");
                return 1;
            }
            TimeSpan? ttl = null;
            int ttlAt = Array.IndexOf(args, "--ttl-hours");
            if (ttlAt >= 0)
            {
                if (ttlAt + 1 >= args.Length || !double.TryParse(args[ttlAt + 1], System.Globalization.NumberStyles.Float,
                        System.Globalization.CultureInfo.InvariantCulture, out double hours) || hours <= 0 ||
                    TimeSpan.FromHours(hours) > ResetTokens.MaxLifetime)
                {
                    Console.Error.WriteLine("--ttl-hours takes a number of hours, more than 0 and at most " + ResetTokens.MaxLifetime.TotalHours + ".");
                    return 1;
                }
                ttl = TimeSpan.FromHours(hours);
            }
            try
            {
                Store.config = new ServerConfig("Config.xml");
                Store.config.LoadDbParams();
                var store = AccountStore.FromConfig();
                store.EnsureSchema();
                IssuedResetToken issued = new AccountSelfService(store, LoginThrottle.Shared).IssueResetToken(username, ttl);
                if (issued == null)
                {
                    Console.Error.WriteLine("No such account.");
                    return 2;
                }
                Console.WriteLine($"Reset token for {issued.Username} (account {issued.UserId}), valid until {issued.ExpiresUtc:yyyy-MM-dd HH:mm} UTC, one use:");
                Console.WriteLine(issued.Token);
                Console.WriteLine("Give it to the player privately. It replaces any earlier token for this account.");
                return 0;
            }
            catch (Exception e)
            {
                Console.Error.WriteLine("Issuing a reset token failed: " + e.GetType().Name + ": " + e.Message);
                return 1;
            }
        }

        /// <summary>
        /// <c>dotnet hds.dll --rekey-accounts [--all]</c>: gives every account whose RSA key is shared with another
        /// account (every row in the stock SQL dump shares one), the published seed key, or an invalid one its own fresh
        /// key. --all rekeys every account.
        /// Safe to run on a live server: a client already past auth keeps working with the key in its ticket, and the
        /// next login hands out the new one. Prints counts only, never keys.
        /// </summary>
        public static int RekeyAccounts(bool all)
        {
            try
            {
                Store.config = new ServerConfig("Config.xml");
                Store.config.LoadDbParams();
                var store = AccountStore.FromConfig();
                store.EnsureSchema();
                AccountStore.RekeyResult result = store.RekeySharedAccounts(all);
                Console.WriteLine($"Rekey: {result.Accounts} accounts, {result.Shared} had a shared key, {result.Published} the published seed key, {result.Invalid} an invalid one; {result.Rekeyed} given a fresh key.");
                return 0;
            }
            catch (Exception e)
            {
                Console.Error.WriteLine("Rekey failed: " + e.GetType().Name + ": " + e.Message);
                return 1;
            }
        }
    }
}
