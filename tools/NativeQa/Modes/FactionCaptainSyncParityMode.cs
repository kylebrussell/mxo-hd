using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class FactionCaptainSyncParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.CapSyncOwnerX;
    private const int MateX = Scenarios.CapSyncMateX;
    private const int PeerX = Scenarios.CapSyncPeerX;
    private const int Y = Scenarios.CapSyncY;
    private const int Z = Scenarios.CapSyncZ;
    private const int PeerZ = Scenarios.CapSyncPeerZ;
    private const uint Owner = 110;
    private const int OwnerCrewId = Scenarios.CapSyncOwnerCrewId;
    private const int PeerCrewId = Scenarios.CapSyncPeerCrewId;
    private const int FactionId = Scenarios.CapSyncFactionId;
    private const string Mate = "QAFriend";
    private const string PeerCaptain = "QAOther";

    public override string Name => "faction-captain-sync-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"INSERT INTO factions (id,name,master_player_handle,money) VALUES ({FactionId},'{Scenarios.CapSyncFactionName}','CSR_Tester',500);",
            $"INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({OwnerCrewId},'{Scenarios.CapSyncOwnerCrewName}','CSR_Tester',200,1,{FactionId},1),({PeerCrewId},'{Scenarios.CapSyncPeerCrewName}','{PeerCaptain}',100,1,{FactionId},5);",
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=1000,crewId={OwnerCrewId},factionId={FactionId},repZion=100 WHERE charId={Owner};",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES ({OwnerCrewId},{Owner},1,0,NOW());"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={MateX},y={Y},z={Z},rotation=192,cash=500,crewId={OwnerCrewId},factionId={FactionId},repZion=100 WHERE handle='{Mate}';",
            $"UPDATE characters SET district='sl',districtId=1,x={PeerX},y={Y},z={PeerZ},rotation=128,cash=500,crewId={PeerCrewId},factionId={FactionId},repZion=100 WHERE handle='{PeerCaptain}';",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) SELECT crewId,charId,IF(handle='{PeerCaptain}',1,0),IF(handle='{Mate}',1,0),NOW() FROM characters WHERE handle IN ('{Mate}','{PeerCaptain}');"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR captains {Scenarios.CapSyncOwnerCrewName} (Rank 1, leading {Scenarios.CapSyncFactionName}) with {Mate} as First Mate; {PeerCaptain} captains {Scenarios.CapSyncPeerCrewName} (Rank 5).",
            $"Step 1 (Make Captain live-syncs own crew's Faction windows via 7e): Open People -> Organization -> Faction AND click More (leave both open: Leader 'CSR_Tester', 'As a rank one captain... withdraw', 2 rows: {Scenarios.CapSyncOwnerCrewName} / CSR_Tester and {Scenarios.CapSyncPeerCrewName} / {PeerCaptain}). Open People -> Crew, right-click {Mate} -> Make Captain (confirm). Confirm WITHOUT relogging that Faction window live-updates Leader to '{Mate}', welcome text switches to 'As a crew member, you may deposit funds in the faction bank, but not withdraw.' with Withdraw disabled, Faction -> More updates {Scenarios.CapSyncOwnerCrewName}'s captain to '{Mate}' (still 2 rows, zero duplicates), and chat prints ZERO 'has joined the faction.' lines.",
            $"Step 2 (Captain Leave Crew returns leadership via 7e without 7c spam/duplicates): Keep both Faction windows open. Submit {{\"actor\":\"{Mate}\",\"action\":\"faction-captain-sync\",\"step\":\"leave-crew\"}}. Confirm chat prints '{Mate} has left the crew.' and 'You are now the captain of your crew.' with ZERO 'has joined the faction.' lines; Faction window live-updates Leader back to 'CSR_Tester' and re-enables Withdraw ('As a rank one captain...'); Faction -> More shows {Scenarios.CapSyncOwnerCrewName} back under 'CSR_Tester' with exactly 2 rows (zero duplicates).",
            $"Step 3 (Relog persistence): Relog CSR -> verify {Scenarios.CapSyncOwnerCrewName} has only 'CSR_Tester - C' and {Scenarios.CapSyncFactionName} shows Leader 'CSR_Tester' with 2 rows ({Scenarios.CapSyncOwnerCrewName} Rank 1, {Scenarios.CapSyncPeerCrewName} Rank 5); 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (MateX, Z), (PeerX, PeerZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var mate = await HeadlessPlayer.LoginAsync(context.Address, Mate, Mate);
        context.Helpers.Add(Mate, mate);
        await mate.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, mate);

        var peer = await HeadlessPlayer.LoginAsync(context.Address, PeerCaptain, PeerCaptain);
        context.Helpers.Add(PeerCaptain, peer);
        await peer.EnterWorldAsync();

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveFactionCaptainSyncParityAsync(probe, mate, peer, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "leave-crew" when actor.Handle == Mate => Scenarios.HelperLeaveCrewAsync(actor),
            _ => throw new ArgumentException($"Unsupported faction-captain-sync step '{step}' for actor '{actor.Handle}'.")
        };
    }
}
