using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class GroupInviteLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.GroupInviteLifeOwnerX;
    private const int FriendX = Scenarios.GroupInviteLifeFriendX;
    private const int PeerX = Scenarios.GroupInviteLifePeerX;
    private const int Y = Scenarios.GroupInviteLifeY;
    private const int Z = Scenarios.GroupInviteLifeZ;
    private const int PeerZ = Scenarios.GroupInviteLifePeerZ;
    private const uint Owner = 110;
    private const int OwnerCrewId = Scenarios.GroupInviteLifeOwnerCrewId;
    private const int PeerCrewId = Scenarios.GroupInviteLifePeerCrewId;
    private const int FactionId = Scenarios.GroupInviteLifeFactionId;
    private const string Friend = "QAFriend";
    private const string PeerCaptain = "QAOther";

    public override string Name => "group-invite-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"INSERT INTO factions (id,name,master_player_handle,money) VALUES ({FactionId},'{Scenarios.GroupInviteLifeFactionName}','CSR_Tester',0);",
            $"INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({OwnerCrewId},'{Scenarios.GroupInviteLifeOwnerCrewName}','CSR_Tester',0,1,{FactionId},1);",
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=500,crewId={OwnerCrewId},factionId={FactionId},repZion=100,repMachine=100,repMero=100 WHERE charId={Owner};",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES ({OwnerCrewId},{Owner},1,0,NOW());"
        },
        new[]
        {
            $"INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({PeerCrewId},'{Scenarios.GroupInviteLifePeerCrewName}','{PeerCaptain}',0,1,0,0);",
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500,crewId=0,factionId=0,repZion=100 WHERE handle='{Friend}';",
            $"UPDATE characters SET district='sl',districtId=1,x={PeerX},y={Y},z={PeerZ},rotation=128,cash=500,crewId={PeerCrewId},factionId=0,repZion=100 WHERE handle='{PeerCaptain}';",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) SELECT crewId,charId,1,0,NOW() FROM characters WHERE handle='{PeerCaptain}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR captains {Scenarios.GroupInviteLifeOwnerCrewName} and leads {Scenarios.GroupInviteLifeFactionName}; {Friend} ({FriendX},{Y},{Z}) is unaffiliated; {PeerCaptain} ({PeerX},{Y},{PeerZ}) captains unaffiliated {Scenarios.GroupInviteLifePeerCrewName}.",
            $"Step 1 (active trade blocks Crew Invite 6e 02, then cancel -> succeeds): Submit {{\"actor\":\"{Friend}\",\"action\":\"group-invite-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). /target {Friend}, open People -> Crew -> click Recruit -> refused immediately with neutral 6f 02 status 0x0d00001f ('Previous invitation request in progress.', does not blame {Friend}) + chat 'You cannot invite players to a crew while trading.', zero 80 88 invite on {Friend}. Click Cancel on Trade window (or submit cancel-trade), click Recruit on {Friend} again (after client cooldown if applicable) -> submit {{\"actor\":\"{Friend}\",\"action\":\"group-invite-lifecycle\",\"step\":\"accept-crew\"}} -> {Friend} joins {Scenarios.GroupInviteLifeOwnerCrewName} cleanly (Crew window shows CSR_Tester - C and {Friend}).",
            $"Step 2 (active trade blocks Faction Invite 6e 01, then cancel -> succeeds): Submit open-trade on {Friend}. /target {PeerCaptain}, open People -> Organization -> Faction -> click Recruit -> refused immediately with neutral 6f 01 status 0x0d00000c ('A previous faction request is in progress, please wait.', does not blame {PeerCaptain}) + chat 'You cannot invite players to a faction while trading.', zero 6e 01 invite on {PeerCaptain}. Cancel Trade -> click Recruit on {PeerCaptain} again -> submit {{\"actor\":\"{PeerCaptain}\",\"action\":\"group-invite-lifecycle\",\"step\":\"accept-faction\"}} -> {Scenarios.GroupInviteLifePeerCrewName} joins {Scenarios.GroupInviteLifeFactionName} cleanly; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z), (PeerX, PeerZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        var peer = await HeadlessPlayer.LoginAsync(context.Address, PeerCaptain, PeerCaptain);
        context.Helpers.Add(PeerCaptain, peer);
        await peer.EnterWorldAsync();

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveGroupInviteLifecycleParityAsync(probe, friend, peer, db);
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
            "accept-crew" when actor.Handle == Friend => Scenarios.HelperAcceptCrewFoundingNamedAsync(actor, "CSR_Tester", Scenarios.GroupInviteLifeOwnerCrewName),
            "accept-faction" when actor.Handle == PeerCaptain => Scenarios.HelperAcceptFactionInviteAsync(actor, "CSR_Tester"),
            _ => throw new ArgumentException($"Unsupported group-invite-lifecycle step '{step}' for actor '{actor.Handle}'.")
        };
    }
}
