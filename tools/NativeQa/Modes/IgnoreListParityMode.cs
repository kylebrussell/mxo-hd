using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class IgnoreListParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "ignore-list-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};",
            $"CREATE TABLE IF NOT EXISTS ignorelist (charId INT UNSIGNED NOT NULL, handle VARCHAR(64) NOT NULL, PRIMARY KEY (charId, handle)) ENGINE=InnoDB DEFAULT CHARSET=latin1;",
            $"DELETE FROM ignorelist WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing {Friend} ({FriendX},{Y},{Z}). No movement or dev commands needed.",
            $"Type /ignore qafriend (lowercase). Expect 80 e0 -> 80 e1 success with canonical '{Friend}' in the Ignore tab. Type /ignore CSR_Tester -> expect refusal (0x0e000041) and CSR_Tester is NOT added.",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"ignore-parity\",\"step\":\"probe-blocked\"}} -> confirm tell, duel, trade, and crew-create from {Friend} are all refused with ZERO popups on CSR.",
            $"Open Buddy List -> Ignore tab, right-click '{Friend}', and choose Un-Ignore -> expect 80 e2 -> 80 e3 success with canonical '{Friend}' and '{Friend}' removed cleanly from the Ignore tab. Then submit {{\"actor\":\"{Friend}\",\"action\":\"ignore-parity\",\"step\":\"probe-unblocked\"}} and confirm CSR receives 'Allowed unignored tell'."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await friend.WaitForViewNamedAsync(probe.Handle);
            await Scenarios.ProveIgnoreListParityAsync(probe, friend, context.OwnedDatabase!);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request, ThrowawayDatabase db)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for ignore-parity actions.");
        string? step = request.GetProperty("step").GetString();
        bool expectBlocked = step switch
        {
            "probe-blocked" => true,
            "probe-unblocked" => false,
            _ => throw new ArgumentException("Use step probe-blocked or probe-unblocked.")
        };
        return Scenarios.ProbeIgnoredInteractionsAsync(actor, "CSR_Tester", db, expectBlocked);
    }
}
