using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int BankAuthOwnerX = 16900;
    public const int BankAuthLeaderX = 17120;
    public const int BankAuthMateX = 17000;
    public const int BankAuthY = 495;
    public const int BankAuthZ = 6400;
    public const int BankAuthMateZ = 6560;
    public const int BankAuthLeadCrewId = 9731;
    public const int BankAuthCsrCrewId = 9732;
    public const int BankAuthFactionId = 9733;
    public const string BankAuthLeadCrewName = "QALeadCrew";
    public const string BankAuthCsrCrewName = "QACsrCrew";
    public const string BankAuthFactionName = "QABankAuthFac";

    public static async Task<object> HelperPromoteCsrCrewToRankOneAsync(HeadlessPlayer factionLeader)
    {
        byte[] promote = new byte[] { 0x80, 0x80 }
            .Concat(BitConverter.GetBytes((uint)BankAuthCsrCrewId))
            .Append((byte)1)
            .ToArray();
        factionLeader.SkipReceived();
        factionLeader.SendRpc(promote);
        await factionLeader.WaitForRpcAsync($"7f {Le((uint)BankAuthCsrCrewId)} 01");
        return new { promotedCrewId = BankAuthCsrCrewId, newRank = 1 };
    }

    public static async Task<object> HelperPlainMemberWithdrawRefusedAsync(HeadlessPlayer member)
    {
        int ledgerBefore = member.Received("79").Count;
        member.SkipReceived();
        member.SendRpc("78 02 25 00 00 00 00"); // Crew bank withdraw 37
        await member.WaitForTextAsync("Only the crew captain or first mate can withdraw from the crew bank.");

        member.SkipReceived();
        member.SendRpc("78 01 25 00 00 00 00"); // Faction bank withdraw 37
        await member.WaitForTextAsync("Only a rank 1 crew captain can withdraw from the faction bank.");
        Check.Equal(ledgerBefore, member.Received("79").Count, "Plain member receives no 79 bank ledger delta on refused withdrawals");
        return new { crewRefused = true, factionRefused = true };
    }

    public static async Task<object> HelperFirstMateWithdrawAsync(HeadlessPlayer firstMate)
    {
        firstMate.SkipReceived();
        firstMate.SendRpc("78 02 32 00 00 00 00"); // Crew bank withdraw 50 -> allowed for First Mate
        await firstMate.WaitForRpcAsync($"79 02 32 00 00 00 {Le(firstMate.CharId)} 00");

        int factionLedgerBefore = firstMate.Received("79 01").Count;
        firstMate.SkipReceived();
        firstMate.SendRpc("78 01 32 00 00 00 00"); // Faction bank withdraw 50 -> still refused (not Rank 1 captain)
        await firstMate.WaitForTextAsync("Only a rank 1 crew captain can withdraw from the faction bank.");
        Check.Equal(factionLedgerBefore, firstMate.Received("79 01").Count, "First mate still cannot withdraw from faction bank");
        return new { crewWithdraw = 50, factionRefused = true };
    }

    public static async Task ProveGroupBankAuthorityParityAsync(
        HeadlessPlayer csrCaptain, HeadlessPlayer factionLeader, HeadlessPlayer crewMember, ThrowawayDatabase db)
    {
        // 1. Rank 2 crew captain: Faction deposit (50) succeeds, Faction withdraw (100) refused server-side.
        int csrFactionLedgerBefore = csrCaptain.Received("79 01").Count;
        csrCaptain.SkipReceived();
        csrCaptain.SendRpc("78 01 64 00 00 00 00");
        await csrCaptain.WaitForTextAsync("Only a rank 1 crew captain can withdraw from the faction bank.");
        Check.Equal(csrFactionLedgerBefore, csrCaptain.Received("79 01").Count, "Rank 2 captain faction withdraw emits no 79 01");
        Check.Equal(500L, await db.LongAsync($"SELECT money FROM factions WHERE id={BankAuthFactionId}"), "Faction bank unchanged at 500");

        csrCaptain.SkipReceived();
        csrCaptain.SendRpc("78 01 32 00 00 00 01"); // Deposit 50
        await csrCaptain.WaitForRpcAsync($"79 01 32 00 00 00 {Le(csrCaptain.CharId)} 01");
        await csrCaptain.WaitForRpcAsync($"80 e4 {Le(950u)}");
        Check.Equal(550L, await db.LongAsync($"SELECT money FROM factions WHERE id={BankAuthFactionId}"), "Rank 2 captain faction deposit 500 -> 550");

        // 2. Promote CSR's crew to Rank 1 -> live 7f arrives -> Faction withdraw (100) now succeeds!
        csrCaptain.SkipReceived();
        await HelperPromoteCsrCrewToRankOneAsync(factionLeader);
        await csrCaptain.WaitForRpcAsync($"7f {Le((uint)BankAuthCsrCrewId)} 01");

        csrCaptain.SkipReceived();
        csrCaptain.SendRpc("78 01 64 00 00 00 00"); // Withdraw 100
        await csrCaptain.WaitForRpcAsync($"79 01 64 00 00 00 {Le(csrCaptain.CharId)} 00");
        await csrCaptain.WaitForRpcAsync($"80 e4 {Le(1050u)}");
        Check.Equal(450L, await db.LongAsync($"SELECT money FROM factions WHERE id={BankAuthFactionId}"), "Rank 1 captain faction withdraw 550 -> 450");

        // 3. Plain crew member (even in a Rank 1 crew) is refused on BOTH Crew and Faction bank withdrawals,
        //    but CAN deposit to Crew bank (not needed here, verified by refusal + unchanged balances).
        int csrLedgerBeforeMember = csrCaptain.Received("79").Count;
        await HelperPlainMemberWithdrawRefusedAsync(crewMember);
        Check.Equal(csrLedgerBeforeMember, csrCaptain.Received("79").Count, "CSR sees no 79 delta on refused plain-member withdrawals");
        Check.Equal(200L, await db.LongAsync($"SELECT money FROM crews WHERE id={BankAuthCsrCrewId}"), "Crew bank unchanged at 200");
        Check.Equal(450L, await db.LongAsync($"SELECT money FROM factions WHERE id={BankAuthFactionId}"), "Faction bank unchanged at 450");

        // 4. Promote plain member to First Mate (80 87) -> Crew withdraw (50) succeeds, Faction withdraw (50) still refused!
        crewMember.SkipReceived();
        csrCaptain.SkipReceived();
        csrCaptain.SendRpc(new byte[] { 0x80, 0x87 }.Concat(BitConverter.GetBytes(crewMember.CharId)).ToArray());
        await crewMember.WaitForRpcAsync($"80 87 {Le(crewMember.CharId)}");
        await csrCaptain.WaitForRpcAsync($"80 87 {Le(crewMember.CharId)}");

        csrCaptain.SkipReceived();
        await HelperFirstMateWithdrawAsync(crewMember);
        await csrCaptain.WaitForRpcAsync($"79 02 32 00 00 00 {Le(crewMember.CharId)} 00");
        Check.Equal(150L, await db.LongAsync($"SELECT money FROM crews WHERE id={BankAuthCsrCrewId}"), "First mate crew withdraw 200 -> 150");
        Check.Equal(450L, await db.LongAsync($"SELECT money FROM factions WHERE id={BankAuthFactionId}"), "Faction bank stays 450 after first mate refusal");
        Check.Equal(1050L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={csrCaptain.CharId}"), "CSR personal Info persisted at 1050");
    }

    private static async Task GroupBankAuthorityParity(ScenarioContext context)
    {
        var db = context.Database;
        await db.ExecuteAsync($"""
            INSERT INTO factions(id,name,master_player_handle,money)
            VALUES ({BankAuthFactionId},'{BankAuthFactionName}','QAFriend',500);
            INSERT INTO crews(id,crew_name,master_player_handle,money,org,faction_id,faction_rank)
            VALUES ({BankAuthLeadCrewId},'{BankAuthLeadCrewName}','QAFriend',300,1,{BankAuthFactionId},1),
                   ({BankAuthCsrCrewId},'{BankAuthCsrCrewName}','BankAuthCsr',200,1,{BankAuthFactionId},2);
            """);

        var csr = await context.AddPlayerAsync(new CharacterSeed("BankAuthCsr")
        {
            X = BankAuthOwnerX, Y = BankAuthY, Z = BankAuthZ,
            CrewId = BankAuthCsrCrewId, FactionId = BankAuthFactionId, Info = 1000
        });
        var leader = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = BankAuthLeaderX, Y = BankAuthY, Z = BankAuthZ,
            CrewId = BankAuthLeadCrewId, FactionId = BankAuthFactionId, Info = 500
        });
        var member = await context.AddPlayerAsync(new CharacterSeed("QAOther")
        {
            X = BankAuthMateX, Y = BankAuthY, Z = BankAuthMateZ,
            CrewId = BankAuthCsrCrewId, FactionId = BankAuthFactionId, Info = 500
        });
        await db.ExecuteAsync($"""
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
            VALUES ({BankAuthLeadCrewId},{leader.CharId},1,0,NOW()),
                   ({BankAuthCsrCrewId},{csr.CharId},1,0,NOW()),
                   ({BankAuthCsrCrewId},{member.CharId},0,0,NOW());
            """);

        await leader.EnterWorldAsync();
        await member.EnterWorldAsync();
        await csr.EnterWorldAsync();
        await ProveGroupBankAuthorityParityAsync(csr, leader, member, db);
    }
}
