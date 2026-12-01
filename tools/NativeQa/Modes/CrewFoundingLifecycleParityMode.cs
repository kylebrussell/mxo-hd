using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class CrewFoundingLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.CrewFoundingLifeOwnerX;
    private const int FriendX = Scenarios.CrewFoundingLifeFriendX;
    private const int PeerX = Scenarios.CrewFoundingLifePeerX;
    private const int Y = Scenarios.CrewFoundingLifeY;
    private const int Z = Scenarios.CrewFoundingLifeZ;
    private const int PeerZ = Scenarios.CrewFoundingLifePeerZ;
    private const uint Owner = 110;
    private const int PeerCrewId = Scenarios.CrewFoundingLifePeerCrewId;
    private const string Friend = "QAFriend";
    private const string PeerCaptain = "QAOther";

    public override string Name => "crew-founding-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=500,crewId=0,factionId=0,repZion=100,repMachine=100,repMero=100 WHERE charId={Owner};"
        },
        new[]
        {
            $"INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({PeerCrewId},'QAPeerCrew','{PeerCaptain}',0,1,0,0);",
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500,crewId=0,factionId=0,repZion=100 WHERE handle='{Friend}';",
            $"UPDATE characters SET district='sl',districtId=1,x={PeerX},y={Y},z={PeerZ},rotation=128,cash=500,crewId={PeerCrewId},factionId=0,repZion=100 WHERE handle='{PeerCaptain}';",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) SELECT crewId,charId,1,0,NOW() FROM characters WHERE handle='{PeerCaptain}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR and {Friend} ({FriendX},{Y},{Z}) are unaffiliated (repZion=100); {PeerCaptain} ({PeerX},{Y},{PeerZ}) captains unaffiliated QAPeerCrew.",
            $"Step 1 (active trade blocks Crew Founding 80 84): Submit {{\"actor\":\"{Friend}\",\"action\":\"crew-founding-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open People -> Crew -> Modify {Scenarios.CrewFoundingLifeCrewName}, tick Zion, /target {Friend}, click Recruit -> refused immediately with neutral 80 85 status 0x0d00001f ('Crew could not be created.  Previous crew creation or invitation request in progress.', no 'error = ERROR') + chat 'You cannot create a crew while trading.', zero 80 88 invite on {Friend}, Recruit stays active.",
            $"Step 2 (cancel trade -> Crew Founding succeeds): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"crew-founding-lifecycle\",\"step\":\"cancel-trade\"}}). Click Recruit with {Scenarios.CrewFoundingLifeCrewName} / Zion / {Friend} -> submit {{\"actor\":\"{Friend}\",\"action\":\"crew-founding-lifecycle\",\"step\":\"accept-crew\"}} -> 80 85 status 0 + {Scenarios.CrewFoundingLifeCrewName} roster with CSR as Captain and {Friend} as member.",
            $"Step 3 (active trade blocks Faction Founding 7a, then cancel -> succeeds): Submit open-trade on {Friend}. /target {PeerCaptain}, open People -> Organization -> Faction -> Modify {Scenarios.CrewFoundingLifeFactionName}, click Recruit -> refused immediately (7b error + 'You cannot create a faction while trading.'), zero 6e 01 invite on {PeerCaptain}, Modify/Recruit stay active. Cancel Trade -> click Recruit ({Scenarios.CrewFoundingLifeFactionName}) again -> 7c Faction Info for CSR + 6e 01 to {PeerCaptain}; submit {{\"actor\":\"{PeerCaptain}\",\"action\":\"crew-founding-lifecycle\",\"step\":\"accept-faction\"}} -> {Scenarios.CrewFoundingLifeFactionName} founded cleanly with both crews; 0 CRC."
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
            await Scenarios.ProveCrewFoundingLifecycleParityAsync(probe, friend, peer, db);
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
            "accept-crew" when actor.Handle == Friend => Scenarios.HelperAcceptCrewFoundingNamedAsync(actor, "CSR_Tester", Scenarios.CrewFoundingLifeCrewName),
            "accept-faction" when actor.Handle == PeerCaptain => Scenarios.HelperAcceptFactionInviteAsync(actor, "CSR_Tester"),
            _ => throw new ArgumentException($"Unsupported crew-founding-lifecycle step '{step}' for actor '{actor.Handle}'.")
        };
    }
}
