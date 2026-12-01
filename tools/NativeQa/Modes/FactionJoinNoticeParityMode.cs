using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class FactionJoinNoticeParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.FactionJoinNoticeOwnerX;
    private const int FriendX = Scenarios.FactionJoinNoticeFriendX;
    private const int PeerX = Scenarios.FactionJoinNoticePeerX;
    private const int Y = Scenarios.FactionJoinNoticeY;
    private const int Z = Scenarios.FactionJoinNoticeZ;
    private const int PeerZ = Scenarios.FactionJoinNoticePeerZ;
    private const uint Owner = 110;
    private const int OwnerCrewId = Scenarios.FactionJoinNoticeOwnerCrewId;
    private const int ExistingCrewId = Scenarios.FactionJoinNoticeExistingCrewId;
    private const int NewCrewId = Scenarios.FactionJoinNoticeNewCrewId;
    private const int FactionId = Scenarios.FactionJoinNoticeFactionId;
    private const string ExistingCaptain = "QAFriend";
    private const string NewcomerCaptain = "QAOther";

    public override string Name => "faction-join-notice-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"INSERT INTO factions (id,name,master_player_handle,money) VALUES ({FactionId},'{Scenarios.FactionJoinNoticeFactionName}','CSR_Tester',0);",
            $"INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({OwnerCrewId},'{Scenarios.FactionJoinNoticeOwnerCrewName}','CSR_Tester',0,1,{FactionId},1);",
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=500,crewId={OwnerCrewId},factionId={FactionId},repZion=100,repMachine=100,repMero=100 WHERE charId={Owner};",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES ({OwnerCrewId},{Owner},1,0,NOW());"
        },
        new[]
        {
            $"INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({ExistingCrewId},'{Scenarios.FactionJoinNoticeExistingCrewName}','{ExistingCaptain}',0,1,{FactionId},5),({NewCrewId},'{Scenarios.FactionJoinNoticeNewCrewName}','{NewcomerCaptain}',0,1,0,0);",
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500,crewId={ExistingCrewId},factionId={FactionId},repZion=100 WHERE handle='{ExistingCaptain}';",
            $"UPDATE characters SET district='sl',districtId=1,x={PeerX},y={Y},z={PeerZ},rotation=128,cash=500,crewId={NewCrewId},factionId=0,repZion=100 WHERE handle='{NewcomerCaptain}';",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) SELECT crewId,charId,1,0,NOW() FROM characters WHERE handle IN ('{ExistingCaptain}','{NewcomerCaptain}');"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR captains {Scenarios.FactionJoinNoticeOwnerCrewName} (rank 1) leading {Scenarios.FactionJoinNoticeFactionName}; {ExistingCaptain} ({FriendX},{Y},{Z}) captains {Scenarios.FactionJoinNoticeExistingCrewName} (already in {Scenarios.FactionJoinNoticeFactionName}, rank 5); {NewcomerCaptain} ({PeerX},{Y},{PeerZ}) captains unaffiliated {Scenarios.FactionJoinNoticeNewCrewName}.",
            $"Step 1 (Recruit crew already in faction -> refused, zero join broadcast): Open People -> Organization -> Faction -> More (leave the Faction Members window open showing 2 rows: {Scenarios.FactionJoinNoticeOwnerCrewName} and {Scenarios.FactionJoinNoticeExistingCrewName}). /target {ExistingCaptain} and click Recruit -> confirm stock modal reads '{ExistingCaptain} is already a member of a faction.' with NO 'has joined the faction.' chat line and roster still 2 rows.",
            $"Step 2 (Recruit unaffiliated crew -> incremental 7d, no re-broadcast or duplicate rows): Keep Faction -> More open. /target {NewcomerCaptain}, click Recruit -> submit {{\"actor\":\"{NewcomerCaptain}\",\"action\":\"faction-join-notice\",\"step\":\"accept-faction\"}}. Confirm chat prints ONLY '{Scenarios.FactionJoinNoticeNewCrewName} has joined the faction.' (NO '{Scenarios.FactionJoinNoticeOwnerCrewName} has joined the faction.' and NO '{Scenarios.FactionJoinNoticeExistingCrewName} has joined the faction.'), and the already-open Faction Members window now shows exactly 3 rows ({Scenarios.FactionJoinNoticeOwnerCrewName} rank 1, {Scenarios.FactionJoinNoticeExistingCrewName} rank 5, {Scenarios.FactionJoinNoticeNewCrewName} rank 5 — zero duplicates).",
            $"Step 3 (Relog persistence): Relog CSR and open Faction -> More -> verify all 3 crews persist cleanly; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z), (PeerX, PeerZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var existing = await HeadlessPlayer.LoginAsync(context.Address, ExistingCaptain, ExistingCaptain);
        context.Helpers.Add(ExistingCaptain, existing);
        await existing.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, existing);

        var newcomer = await HeadlessPlayer.LoginAsync(context.Address, NewcomerCaptain, NewcomerCaptain);
        context.Helpers.Add(NewcomerCaptain, newcomer);
        await newcomer.EnterWorldAsync();

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveFactionJoinNoticeParityAsync(probe, existing, newcomer, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "accept-faction" when actor.Handle == NewcomerCaptain => Scenarios.HelperAcceptFactionInviteAsync(actor, "CSR_Tester"),
            _ => throw new ArgumentException($"Unsupported faction-join-notice step '{step}' for actor '{actor.Handle}'.")
        };
    }
}
