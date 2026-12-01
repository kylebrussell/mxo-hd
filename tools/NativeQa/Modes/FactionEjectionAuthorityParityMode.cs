using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class FactionEjectionAuthorityParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.EjectAuthOwnerX;
    private const int PeerX = Scenarios.EjectAuthPeerX;
    private const int LowerX = Scenarios.EjectAuthLowerX;
    private const int Y = Scenarios.EjectAuthY;
    private const int Z = Scenarios.EjectAuthZ;
    private const int LowerZ = Scenarios.EjectAuthLowerZ;
    private const uint Owner = 110;
    private const int LeaderCrewId = Scenarios.EjectAuthLeaderCrewId;
    private const int PeerCrewId = Scenarios.EjectAuthPeerCrewId;
    private const int LowerCrewId = Scenarios.EjectAuthLowerCrewId;
    private const int FactionId = Scenarios.EjectAuthFactionId;
    private const string PeerCaptain = "QAOther";
    private const string LowerCaptain = "QAFriend";

    public override string Name => "faction-ejection-authority-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"INSERT INTO factions (id,name,master_player_handle,money) VALUES ({FactionId},'{Scenarios.EjectAuthFactionName}','CSR_Tester',500);",
            $"INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({LeaderCrewId},'{Scenarios.EjectAuthLeaderCrewName}','CSR_Tester',200,1,{FactionId},1),({PeerCrewId},'{Scenarios.EjectAuthPeerCrewName}','{PeerCaptain}',100,1,{FactionId},1),({LowerCrewId},'{Scenarios.EjectAuthLowerCrewName}','{LowerCaptain}',100,1,{FactionId},5);",
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=1000,crewId={LeaderCrewId},factionId={FactionId},repZion=100 WHERE charId={Owner};",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES ({LeaderCrewId},{Owner},1,0,NOW());"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={PeerX},y={Y},z={Z},rotation=192,cash=500,crewId={PeerCrewId},factionId={FactionId},repZion=100 WHERE handle='{PeerCaptain}';",
            $"UPDATE characters SET district='sl',districtId=1,x={LowerX},y={Y},z={LowerZ},rotation=128,cash=500,crewId={LowerCrewId},factionId={FactionId},repZion=100 WHERE handle='{LowerCaptain}';",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) SELECT crewId,charId,1,0,NOW() FROM characters WHERE handle IN ('{PeerCaptain}','{LowerCaptain}');"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR captains {Scenarios.EjectAuthLeaderCrewName} (Rank 1, leading {Scenarios.EjectAuthFactionName}); {PeerCaptain} captains peer Rank 1 {Scenarios.EjectAuthPeerCrewName}; {LowerCaptain} captains Rank 5 {Scenarios.EjectAuthLowerCrewName}.",
            $"Step 1 (Peer Rank 1 cannot eject Faction Leader's crew; equal Rank 1 matches client.dll 0x620b36c9): Open People -> Organization -> Faction AND click More (leave both open: Leader 'CSR_Tester', Disband enabled, 3 rows: {Scenarios.EjectAuthLeaderCrewName} Rank 1, {Scenarios.EjectAuthPeerCrewName} Rank 1, {Scenarios.EjectAuthLowerCrewName} Rank 5). Right-click {Scenarios.EjectAuthPeerCrewName} (Rank 1) in Faction -> More and confirm no Remove/Promote/Demote menu is offered. Submit {{\"actor\":\"{PeerCaptain}\",\"action\":\"faction-eject-auth\",\"step\":\"peer-eject-leader\"}} -> confirm action reports refused (74 FactionNotAuthorized), CSR remains in {Scenarios.EjectAuthFactionName} with all 3 rows, Disband still enabled, and ZERO 'has left the faction.' chat lines.",
            $"Step 2 (Peer Rank 1 CAN still eject a lower-rank Rank 5 crew): Keep both Faction windows open. Submit {{\"actor\":\"{PeerCaptain}\",\"action\":\"faction-eject-auth\",\"step\":\"peer-eject-lower\"}} -> confirm chat prints '{Scenarios.EjectAuthLowerCrewName} has left the faction.' and Faction -> More live-removes {Scenarios.EjectAuthLowerCrewName} (2 Rank 1 rows remain: {Scenarios.EjectAuthLeaderCrewName} and {Scenarios.EjectAuthPeerCrewName}).",
            $"Step 3 (Peer Rank 1 leaves cleanly + non-orphaned Faction disbands + Relog): Submit {{\"actor\":\"{PeerCaptain}\",\"action\":\"faction-eject-auth\",\"step\":\"peer-leave-faction\"}} -> confirm '{Scenarios.EjectAuthPeerCrewName} has left the faction.' and only {Scenarios.EjectAuthLeaderCrewName} remains. Click Disband on People -> Organization -> Faction (confirm) -> confirm {Scenarios.EjectAuthFactionName} disbands cleanly (77 01) and CSR keeps {Scenarios.EjectAuthLeaderCrewName}. Relog CSR -> verify Crew shows 'CSR_Tester - C' and Faction is unaffiliated; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (PeerX, Z), (LowerX, LowerZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var peerRank1 = await HeadlessPlayer.LoginAsync(context.Address, PeerCaptain, PeerCaptain);
        context.Helpers.Add(PeerCaptain, peerRank1);
        await peerRank1.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, peerRank1);

        var lowerRank5 = await HeadlessPlayer.LoginAsync(context.Address, LowerCaptain, LowerCaptain);
        context.Helpers.Add(LowerCaptain, lowerRank5);
        await lowerRank5.EnterWorldAsync();

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveFactionEjectionAuthorityParityAsync(probe, peerRank1, lowerRank5, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "peer-eject-leader" when actor.Handle == PeerCaptain =>
                Scenarios.HelperEjectCrewRefusedAsync(actor, LeaderCrewId),
            "peer-eject-lower" when actor.Handle == PeerCaptain =>
                Scenarios.HelperEjectCrewAllowedAsync(actor, LowerCrewId),
            "peer-leave-faction" when actor.Handle == PeerCaptain =>
                Scenarios.HelperLeaveFactionAsync(actor),
            _ => throw new ArgumentException($"Unsupported faction-eject-auth step '{step}' for actor '{actor.Handle}'.")
        };
    }
}
