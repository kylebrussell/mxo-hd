using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class CrewFirstMateSyncParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.FmSyncOwnerX;
    private const int FriendX = Scenarios.FmSyncFriendX;
    private const int OtherX = Scenarios.FmSyncOtherX;
    private const int Y = Scenarios.FmSyncY;
    private const int Z = Scenarios.FmSyncZ;
    private const int OtherZ = Scenarios.FmSyncOtherZ;
    private const uint Owner = 110;
    private const int CrewId = Scenarios.FmSyncCrewId;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";

    public override string Name => "crew-first-mate-sync-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({CrewId},'{Scenarios.FmSyncCrewName}','CSR_Tester',200,1,0,0);",
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=1000,crewId={CrewId},factionId=0,repZion=100 WHERE charId={Owner};",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES ({CrewId},{Owner},1,0,NOW());"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500,crewId={CrewId},factionId=0,repZion=100 WHERE handle='{Friend}';",
            $"UPDATE characters SET district='sl',districtId=1,x={OtherX},y={Y},z={OtherZ},rotation=128,cash=500,crewId={CrewId},factionId=0,repZion=100 WHERE handle='{Other}';",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) SELECT crewId,charId,0,IF(handle='{Friend}',1,0),NOW() FROM characters WHERE handle IN ('{Friend}','{Other}');"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR captains {Scenarios.FmSyncCrewName} (200 Info bank) with {Friend} as First Mate and {Other} as plain member.",
            $"Step 1 (Make Captain on First Mate clears First Mate live via 80 87 0 before 75 02): Open People -> Crew (confirm 'CSR_Tester - C', '{Friend} - FM', '{Other}'). Right-click {Friend} -> Make Captain (confirm). Confirm live Crew window shows '{Friend} - C', 'CSR_Tester', '{Other}', chat prints '{Friend} is now the captain of your crew.' with ZERO extra First Mate lines, and Withdraw is disabled. Close and reopen People -> Crew: confirm {Friend} is '{Friend} - C' (NOT '{Friend} - FM - C').",
            $"Step 2 (Captain Leave Crew promoting First Mate back to CSR clears First Mate live): Keep People -> Crew open. Submit {{\"actor\":\"{Friend}\",\"action\":\"crew-first-mate-sync\",\"step\":\"appoint-csr-fm-and-leave\"}}. Confirm chat prints 'You are now the First Mate of your crew.', '{Friend} has left the crew.', and 'You are now the captain of your crew.' with ZERO extra clear-FM lines; live Crew window shows 'CSR_Tester - C' and '{Other}'. Close and reopen People -> Crew: confirm CSR is 'CSR_Tester - C' (NOT 'CSR_Tester - FM - C').",
            $"Step 3 (Remove First Mate clears stale firstMateCharId before re-invite): Right-click {Other} -> Make First Mate (confirm '{Other} - FM'), then right-click {Other} -> Remove (confirm '{Other} has left the crew.'). Target {Other} standing nearby at ({OtherX},{Y},{OtherZ}), click Invite in Crew, and submit {{\"actor\":\"{Other}\",\"action\":\"crew-first-mate-sync\",\"step\":\"accept-crew-invite\"}}. Confirm {Other} rejoins as plain '{Other}' (NOT '{Other} - FM') and right-clicking {Other} offers 'Make First Mate' (NOT 'Remove First Mate').",
            $"Step 4 (First Mate Leave Crew + Relog persistence): Right-click {Other} -> Make First Mate (confirm '{Other} - FM'), then submit {{\"actor\":\"{Other}\",\"action\":\"crew-first-mate-sync\",\"step\":\"leave-crew\"}}. Confirm '{Other} has left the crew.' with zero extra FM chat. Relog CSR -> verify {Scenarios.FmSyncCrewName} has only 'CSR_Tester - C'; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z), (OtherX, OtherZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        var other = await HeadlessPlayer.LoginAsync(context.Address, Other, Other);
        context.Helpers.Add(Other, other);
        await other.EnterWorldAsync();

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveCrewFirstMateSyncParityAsync(probe, friend, other, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "appoint-csr-fm-and-leave" when actor.Handle == Friend =>
                Scenarios.HelperAppointFirstMateAndLeaveAsync(actor, Owner),
            "accept-crew-invite" when actor.Handle == Other =>
                Scenarios.HelperAcceptCrewInviteAsync(actor, "CSR_Tester"),
            "leave-crew" when actor.Handle == Other =>
                Scenarios.HelperLeaveCrewAsync(actor),
            _ => throw new ArgumentException($"Unsupported crew-first-mate-sync step '{step}' for actor '{actor.Handle}'.")
        };
    }
}
