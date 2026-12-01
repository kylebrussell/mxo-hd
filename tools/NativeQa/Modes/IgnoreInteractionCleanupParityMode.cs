using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class IgnoreInteractionCleanupParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.IgnoreCleanOwnerX;
    private const int FriendX = Scenarios.IgnoreCleanFriendX;
    private const int Y = Scenarios.IgnoreCleanY;
    private const int Z = Scenarios.IgnoreCleanZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "ignore-interaction-cleanup-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=500,crewId=0,factionId=0,repZion=100,repMachine=100,repMero=100 WHERE charId={Owner};",
            "CREATE TABLE IF NOT EXISTS ignorelist (charId INT UNSIGNED NOT NULL, handle VARCHAR(64) NOT NULL, PRIMARY KEY (charId, handle)) ENGINE=InnoDB DEFAULT CHARSET=latin1;",
            $"DELETE FROM ignorelist WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500,crewId=0,factionId=0,repZion=100 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR and {Friend} ({FriendX},{Y},{Z}) are unaffiliated with an empty ignore list.",
            $"Step 1 (Active Trade + /ignore): Submit {{\"actor\":\"{Friend}\",\"action\":\"ignore-cleanup\",\"step\":\"open-trade\"}} -> CSR's Secure Trade window opens (81 84). Type '/ignore {Friend}' in chat -> expect CSR's Secure Trade window to close immediately ('Trade cancelled: you ignored {Friend}.' + 81 87), and {Friend} appears in the Buddy List Ignore tab (80 e1).",
            $"Step 2 (Un-ignore -> Pending Duel + Crew Invite + /ignore): Open Buddy List -> Ignore tab, right-click {Friend} -> Un-Ignore. Submit {{\"actor\":\"{Friend}\",\"action\":\"ignore-cleanup\",\"step\":\"send-duel-and-crew-invite\"}} -> CSR receives duel challenge (51) and crew invite (80 88) popups. Type '/ignore {Friend}' -> submit {{\"actor\":\"{Friend}\",\"action\":\"ignore-cleanup\",\"step\":\"verify-declined\"}} -> confirms {Friend} immediately received duel declined (53 00 01) and crew creation declined (80 85 CrewCreateDeclined).",
            $"Step 3 (Control — Un-ignore -> trade works again): Un-Ignore {Friend} from Buddy List -> Ignore tab. Submit open-trade on {Friend} -> Trade window opens cleanly again; click Cancel -> closes cleanly; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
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
            await Scenarios.ProveIgnoreInteractionCleanupParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" when actor.Handle == Friend => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" when actor.Handle == Friend => Scenarios.HelperCancelTradeAsync(actor),
            "send-duel-and-crew-invite" when actor.Handle == Friend => Scenarios.HelperSendDuelAndCrewInviteAsync(actor, "CSR_Tester"),
            "verify-declined" when actor.Handle == Friend => Scenarios.HelperVerifyIgnoredDeclinesAsync(actor),
            _ => throw new ArgumentException($"Unsupported ignore-cleanup step '{step}' for actor '{actor.Handle}'.")
        };
    }
}
