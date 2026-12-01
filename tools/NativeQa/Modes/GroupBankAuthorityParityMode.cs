using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class GroupBankAuthorityParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.BankAuthOwnerX;
    private const int LeaderX = Scenarios.BankAuthLeaderX;
    private const int MateX = Scenarios.BankAuthMateX;
    private const int Y = Scenarios.BankAuthY;
    private const int Z = Scenarios.BankAuthZ;
    private const int MateZ = Scenarios.BankAuthMateZ;
    private const uint Owner = 110;
    private const int LeadCrewId = Scenarios.BankAuthLeadCrewId;
    private const int CsrCrewId = Scenarios.BankAuthCsrCrewId;
    private const int FactionId = Scenarios.BankAuthFactionId;
    private const string FactionLeader = "QAFriend";
    private const string CrewMember = "QAOther";

    public override string Name => "group-bank-authority-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"INSERT INTO factions (id,name,master_player_handle,money) VALUES ({FactionId},'{Scenarios.BankAuthFactionName}','{FactionLeader}',500);",
            $"INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({LeadCrewId},'{Scenarios.BankAuthLeadCrewName}','{FactionLeader}',300,1,{FactionId},1),({CsrCrewId},'{Scenarios.BankAuthCsrCrewName}','CSR_Tester',200,1,{FactionId},2);",
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=1000,crewId={CsrCrewId},factionId={FactionId},repZion=100 WHERE charId={Owner};",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES ({CsrCrewId},{Owner},1,0,NOW());"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={LeaderX},y={Y},z={Z},rotation=192,cash=500,crewId={LeadCrewId},factionId={FactionId},repZion=100 WHERE handle='{FactionLeader}';",
            $"UPDATE characters SET district='sl',districtId=1,x={MateX},y={Y},z={MateZ},rotation=128,cash=500,crewId={CsrCrewId},factionId={FactionId},repZion=100 WHERE handle='{CrewMember}';",
            $"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) SELECT crewId,charId,IF(handle='{FactionLeader}',1,0),0,NOW() FROM characters WHERE handle IN ('{FactionLeader}','{CrewMember}');"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR captains {Scenarios.BankAuthCsrCrewName} (Rank 2 in {Scenarios.BankAuthFactionName}, Crew Bank 200, Info 1000); {FactionLeader} captains Rank 1 {Scenarios.BankAuthLeadCrewName} (Faction Bank 500); {CrewMember} is a plain member of {Scenarios.BankAuthCsrCrewName}.",
            $"Step 1 (Faction Bank — Rank 2 deposit only -> live Rank 1 promotion enables withdraw): Open People -> Organization -> Faction. Confirm text says 'As a captain of rank 2... deposit funds in the faction bank.' with Withdraw disabled. Click Deposit -> 50 -> Faction Bank 500 -> 550, Info 1000 -> 950. Submit {{\"actor\":\"{FactionLeader}\",\"action\":\"group-bank-authority\",\"step\":\"promote-csr-crew\"}} -> chat says 'Faction member {Scenarios.BankAuthCsrCrewName} is now Rank 1.', Faction window live-updates to 'As a rank one captain... deposit and withdraw funds from the faction bank.' and enables Withdraw. Click Withdraw -> 100 -> Faction Bank 550 -> 450, Info 950 -> 1050.",
            $"Step 2 (Crew Bank — Plain member refused -> Make First Mate unlocks Crew Bank withdraw only): Submit {{\"actor\":\"{CrewMember}\",\"action\":\"group-bank-authority\",\"step\":\"plain-member-withdraw-refused\"}} -> confirms both Crew and Faction withdraw attempts are refused server-side (banks stay 200 Crew / 450 Faction). Open People -> Crew, right-click {CrewMember} -> Make First Mate ({CrewMember} - FM). Submit {{\"actor\":\"{CrewMember}\",\"action\":\"group-bank-authority\",\"step\":\"first-mate-withdraw\"}} -> {CrewMember} withdraws 50 from Crew Bank (CSR's Crew window updates 200 -> 150 live via 79 02) while Faction Bank withdraw is still refused (stays 450).",
            $"Step 3 (Relog persistence): Relog CSR -> verify Crew Bank 150, Faction Bank 450, personal Info 1050; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (LeaderX, Z), (MateX, MateZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var leader = await HeadlessPlayer.LoginAsync(context.Address, FactionLeader, FactionLeader);
        context.Helpers.Add(FactionLeader, leader);
        await leader.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, leader);

        var member = await HeadlessPlayer.LoginAsync(context.Address, CrewMember, CrewMember);
        context.Helpers.Add(CrewMember, member);
        await member.EnterWorldAsync();

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveGroupBankAuthorityParityAsync(probe, leader, member, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "promote-csr-crew" when actor.Handle == FactionLeader => Scenarios.HelperPromoteCsrCrewToRankOneAsync(actor),
            "plain-member-withdraw-refused" when actor.Handle == CrewMember => Scenarios.HelperPlainMemberWithdrawRefusedAsync(actor),
            "first-mate-withdraw" when actor.Handle == CrewMember => Scenarios.HelperFirstMateWithdrawAsync(actor),
            _ => throw new ArgumentException($"Unsupported group-bank-authority step '{step}' for actor '{actor.Handle}'.")
        };
    }
}
