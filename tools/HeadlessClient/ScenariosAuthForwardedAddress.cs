using System.Globalization;
using System.Net;

namespace HeadlessClient;

/// <summary>
/// mxo-web's proxy sends the browser's address before a login (hds ForwardedClientAddress, F0), so the auth server's
/// per-address lockout counts web logins per player instead of exempting the proxy's loopback address
/// (docs/HOSTING.md, docs/ACCOUNTS.md). Password checks on.
/// </summary>
public static partial class Scenarios
{
    public const string AuthForwardedAddressScenario = "auth-forwarded-address";

    private static async Task<uint> RefusedStatusFromAsync(ServerAddress server, string username, string password, IPAddress? forwardedFor)
    {
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(20));
        try
        {
            await AuthLogin.LoginAsync(server.Host, server.AuthPort, username, password, forwardedFor, timeout.Token);
        }
        catch (InvalidOperationException refused) when (refused.Message.Contains("refused: status ", StringComparison.Ordinal))
        {
            string hex = refused.Message[(refused.Message.LastIndexOf(' ') + 1)..];
            return uint.Parse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        }
        throw new ScenarioFailure($"{username} logged in from {forwardedFor} where it should have been refused");
    }

    private static async Task AuthForwardedAddress(ScenarioContext context)
    {
        ServerAddress server = context.Server.Address;
        IPAddress attacker = IPAddress.Parse("203.0.113.7");   // TEST-NET-3
        IPAddress player = IPAddress.Parse("198.51.100.9");    // TEST-NET-2
        const uint userId = 990311;
        string password = ThrowawayPassword();
        await AddLegacyAccountAsync(context.Database, userId, "ForwardQA", password);

        // 20 failures from one forwarded address, each on a different (unknown) name so no account locks.
        for (int i = 0; i < 20; i++)
            Check.Equal(UsernameMismatch, await RefusedStatusFromAsync(server, "NoSuchFwd" + i, "wrong", attacker), "failure " + (i + 1) + " from " + attacker);

        // That address is now locked out, even with the right password for a different, unlocked account...
        Check.Equal(LockedOut, await RefusedStatusFromAsync(server, "ForwardQA", password, attacker), "the forwarded address is locked");

        // ...while another player behind the same proxy, and the proxy's own (loopback) address, still log in.
        using (CancellationTokenSource timeout = new(TimeSpan.FromSeconds(20)))
        {
            AuthTicket other = await AuthLogin.LoginAsync(server.Host, server.AuthPort, "ForwardQA", password, player, timeout.Token);
            Check.Equal(userId, other.UserId, "another forwarded address logs in");
        }
        using (CancellationTokenSource timeout = new(TimeSpan.FromSeconds(20)))
        {
            AuthTicket direct = await AuthLogin.LoginAsync(server.Host, server.AuthPort, "ForwardQA", password, timeout.Token);
            Check.Equal(userId, direct.UserId, "loopback without a forwarded address logs in");
        }
        Check.That(context.Server.OutputLines("Forwarded address").Count == 0, "no forwarded frame was refused: " +
            string.Join("; ", context.Server.OutputLines("Forwarded address")));
    }
}
