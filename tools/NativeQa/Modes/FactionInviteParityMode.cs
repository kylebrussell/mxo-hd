using System.Text;
using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class FactionInviteParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, FarX = 17120;
    private const int Y = 495, CsrZ = 2300, BackZ = 2420;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";
    private const string Far = "QAFar";

    public override string Name => "faction-invite-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        CsrZ,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=0,cash=500 WHERE charId={Owner};"
        },
        new[]
        {
            Scenarios.FactionInviteParitySeedSql(Owner, "CSR_Tester", Friend, Other, Far),
            $"UPDATE characters SET x={FriendX},y={Y},z={CsrZ},rotation=192,cash=500 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={BackZ},rotation=0,cash=500 WHERE handle='{Other}';",
            $"UPDATE characters SET x={FarX},y={Y},z={BackZ},rotation=192,cash=500 WHERE handle='{Far}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR leads Zion faction '{Scenarios.FactionInviteFactionName}' (crew '{Scenarios.FactionInviteLeadCrewName}'). Nearby: {Friend} (Captain of Machine crew '{Scenarios.FactionInviteMachineCrewName}', wrong alignment), {Other} (plain member of Zion crew '{Scenarios.FactionInviteZionCrewName}'), and {Far} (Captain of Zion crew '{Scenarios.FactionInviteZionCrewName}', eligible).",
            $"Step 1 (Wrong-alignment crew captain -> 0x0d000010): Target {Friend} in world -> open Faction Window -> click Recruit. Expect stock dialog 'You cannot invite {Friend} to your faction. You may only invite captains of crews with the same alignment as your faction.' and '{Scenarios.FactionInviteMachineCrewName}' NOT added.",
            $"Step 2 (Non-captain crew member -> 0x0d000010): Target {Other} in world -> click Recruit in Faction Window. Expect stock dialog 'You cannot invite {Other} to your faction. You may only invite captains of crews with the same alignment as your faction.'",
            $"Step 3 (Eligible captain in combat -> 0x0d000013): Submit {{\"actor\":\"{Far}\",\"action\":\"faction-invite-parity\",\"step\":\"start-duel\"}} (starts duel between {Far} and {Friend}). Target {Far} -> click Recruit in Faction Window -> expect stock dialog '{Far} is in combat and can not be invited now.'. Then submit {{\"actor\":\"{Far}\",\"action\":\"faction-invite-parity\",\"step\":\"stop-duel\"}}.",
            $"Step 4 (Eligible captain out of combat -> live 7d join + observer FactionID view update): After Step 3's ~2 min stock re-invite cooldown expires on {Far}, target {Far} -> click Recruit in Faction Window -> submit {{\"actor\":\"{Far}\",\"action\":\"faction-invite-parity\",\"step\":\"far-accept-faction\"}} -> expect '{Scenarios.FactionInviteZionCrewName} has joined the faction.' and '{Scenarios.FactionInviteZionCrewName} ({Far})' live in Faction Window -> More (Rank 5). Confirm CSR's remote view of {Far} updated: {Far}/{Other} nameplates switch to same-faction color (client.dll 0x625A851E) and right-clicking {Far} in world no longer offers Recruit to Faction (0x62633C93; note Faction Window Recruit at 0x620AFEE0 stays enabled for any targeted player in stock 7.6005). 0 CRC drops."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, CsrZ), (FriendX, CsrZ), (OtherX, BackZ), (FarX, BackZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        var other = await HeadlessPlayer.LoginAsync(context.Address, Other, Other);
        context.Helpers.Add(Other, other);
        await other.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, other);

        var far = await HeadlessPlayer.LoginAsync(context.Address, Far, Far);
        context.Helpers.Add(Far, far);
        await far.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, far);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveFactionInviteParityAsync(probe, friend, other, far, context.OwnedDatabase!, resetCrewAfter: true);
        }

        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(
        HeadlessPlayer actor,
        JsonElement request,
        Dictionary<string, HeadlessPlayer> helpers)
    {
        string? step = request.GetProperty("step").GetString();
        switch (step)
        {
            case "start-duel":
                return await Scenarios.HelperStartDuelBetweenAsync(helpers[Far], helpers[Friend]);

            case "stop-duel":
                return await Scenarios.HelperStopDuelBetweenAsync(helpers[Far], helpers[Friend]);

            case "far-accept-faction":
            {
                var far = helpers[Far];
                int start = far.World.RpcSnapshot().Count;
                far.SendRpc(BuildFactionReplyRpc(0, "CSR_Tester"));
                await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 10 && r.Bytes[0] == 0x7c && BitConverter.ToUInt32(r.Bytes, 5) == Scenarios.FactionInviteFactionId),
                    "QAFar joins CSR_Tester faction", TimeSpan.FromSeconds(8));
                return new { actor = Far, joinedFaction = Scenarios.FactionInviteFactionName };
            }

            default:
                throw new ArgumentException("Use step start-duel, stop-duel, or far-accept-faction.");
        }
    }

    private static byte[] BuildFactionReplyRpc(uint status, string inviterHandle)
    {
        byte[] ascii = Encoding.ASCII.GetBytes(inviterHandle);
        var buf = new List<byte> { 0x6f, 1, 0x08, 0x00 };
        buf.AddRange(BitConverter.GetBytes(status));
        buf.AddRange(BitConverter.GetBytes((ushort)(ascii.Length + 1)));
        buf.AddRange(ascii);
        buf.Add(0);
        return buf.ToArray();
    }
}
