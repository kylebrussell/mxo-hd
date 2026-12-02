using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint FactionRankFactionId = 9361;
    public const uint FactionRankLeadCrewId = 9362;
    public const uint FactionRankCoLeadCrewId = 9363;
    public const uint FactionRankCrewCId = 9364;
    public const uint FactionRankCrewDId = 9365;
    public const uint FactionRankCrewEId = 9366;
    public const uint FactionRankOfflineCharId = 6366;
    private const uint FactionPromoterNotHigherStatus = 0x0d000014u;
    private const uint FactionIllegalRanksStatus = 0x0d000015u;

    public const string FactionRankFactionName = "QARankFaction";
    public const string FactionRankLeadCrewName = "QALeadCrew";
    public const string FactionRankCoLeadCrewName = "QACoLead";
    public const string FactionRankCrewCName = "QACrewC";
    public const string FactionRankCrewDName = "QACrewD";
    public const string FactionRankCrewEName = "QACrewE";
    public const string FactionRankOfflineCaptainHandle = "QACaptainE";

    public static string FactionRankParitySeedSql(uint csrCharId, string csrHandle, string friendHandle, string otherHandle, string farHandle) => $"""
        DELETE FROM crew_members WHERE crew_id IN ({FactionRankLeadCrewId},{FactionRankCoLeadCrewId},{FactionRankCrewCId},{FactionRankCrewDId},{FactionRankCrewEId});
        DELETE FROM crews WHERE id IN ({FactionRankLeadCrewId},{FactionRankCoLeadCrewId},{FactionRankCrewCId},{FactionRankCrewDId},{FactionRankCrewEId});
        DELETE FROM characters WHERE charId={FactionRankOfflineCharId};
        DELETE FROM factions WHERE id={FactionRankFactionId};
        INSERT INTO factions (id,name,master_player_handle,money) VALUES ({FactionRankFactionId},'{FactionRankFactionName}','{csrHandle}',0);
        INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
            ({FactionRankLeadCrewId},'{FactionRankLeadCrewName}','{csrHandle}',0,1,{FactionRankFactionId},1),
            ({FactionRankCoLeadCrewId},'{FactionRankCoLeadCrewName}','{farHandle}',0,1,{FactionRankFactionId},1),
            ({FactionRankCrewCId},'{FactionRankCrewCName}','{otherHandle}',0,1,{FactionRankFactionId},2),
            ({FactionRankCrewDId},'{FactionRankCrewDName}','{friendHandle}',0,1,{FactionRankFactionId},2),
            ({FactionRankCrewEId},'{FactionRankCrewEName}','{FactionRankOfflineCaptainHandle}',0,1,{FactionRankFactionId},2);
        INSERT INTO characters (charId,userId,worldId,status,handle,alignment,crewId,factionId,is_online,created)
            VALUES ({FactionRankOfflineCharId},0,1,0,'{FactionRankOfflineCaptainHandle}',1,{FactionRankCrewEId},{FactionRankFactionId},0,NOW());
        UPDATE characters SET alignment=1,crewId={FactionRankLeadCrewId},factionId={FactionRankFactionId} WHERE charId={csrCharId};
        UPDATE characters SET alignment=1,crewId={FactionRankCoLeadCrewId},factionId={FactionRankFactionId} WHERE handle='{farHandle}';
        UPDATE characters SET alignment=1,crewId={FactionRankCrewCId},factionId={FactionRankFactionId} WHERE handle='{otherHandle}';
        UPDATE characters SET alignment=1,crewId={FactionRankCrewDId},factionId={FactionRankFactionId} WHERE handle='{friendHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES
            ({FactionRankLeadCrewId},{csrCharId},1,0,NOW()),
            ({FactionRankCrewEId},{FactionRankOfflineCharId},1,0,NOW());
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {FactionRankCoLeadCrewId},charId,1,0,NOW() FROM characters WHERE handle='{farHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {FactionRankCrewCId},charId,1,0,NOW() FROM characters WHERE handle='{otherHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {FactionRankCrewDId},charId,1,0,NOW() FROM characters WHERE handle='{friendHandle}';
        """;

    public static string BuildFactionRankChangeRpc(uint targetCrewId, bool promote) =>
        $"80 80 {Le(targetCrewId)} {(promote ? "01" : "00")}";

    private static Task WaitForFactionRankFailedAsync(
        HeadlessPlayer actor, int fromIndex, uint targetCrewId, bool promote, uint expectedStatus, string label)
    {
        byte flag = promote ? (byte)1 : (byte)0;
        return actor.WaitUntilAsync(() => actor.World.RpcSnapshot().Skip(fromIndex)
            .Any(r => r.Bytes.Length >= 11
                && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x81
                && BitConverter.ToUInt32(r.Bytes, 2) == targetCrewId
                && r.Bytes[6] == flag
                && BitConverter.ToUInt32(r.Bytes, 7) == expectedStatus),
            label, TimeSpan.FromSeconds(8));
    }

    private static Task WaitForFactionRankChangedAsync(
        HeadlessPlayer member, int fromIndex, uint targetCrewId, byte newRank, string label)
    {
        return member.WaitUntilAsync(() => member.World.RpcSnapshot().Skip(fromIndex)
            .Any(r => r.Bytes.Length >= 6
                && r.Bytes[0] == 0x7f
                && BitConverter.ToUInt32(r.Bytes, 1) == targetCrewId
                && r.Bytes[5] == newRank),
            label, TimeSpan.FromSeconds(8));
    }

    private static int CountRankChangedSince(HeadlessPlayer member, int fromIndex, uint targetCrewId) =>
        member.World.RpcSnapshot().Skip(fromIndex)
            .Count(r => r.Bytes.Length >= 6 && r.Bytes[0] == 0x7f && BitConverter.ToUInt32(r.Bytes, 1) == targetCrewId);

    public static async Task<object> HelperDemoteCrewDAsync(HeadlessPlayer coLead)
    {
        int start = coLead.World.RpcSnapshot().Count;
        coLead.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewDId, promote: false));
        await WaitForFactionRankChangedAsync(coLead, start, FactionRankCrewDId, 3, "QACoLead demotes QACrewD to Rank 3");
        return new { actor = coLead.Handle, crew = FactionRankCrewDName, newRank = 3 };
    }

    public static async Task ProveFactionRankParityAsync(
        HeadlessPlayer csr, HeadlessPlayer friend, HeadlessPlayer other, HeadlessPlayer far, ThrowawayDatabase db, bool resetAfter = false)
    {
        HeadlessPlayer[] onlineMembers = { csr, friend, other, far };

        // Start: { Rank 1: 2 (QALeadCrew, QACoLead), Rank 2: 3 (QACrewC, QACrewD, QACrewE) }.
        // 1. Legal demote when counts[2] = 3 > 2^(2-1) = 2: QAFar demotes QACrewD from Rank 2 -> Rank 3.
        int[] marks = onlineMembers.Select(p => p.World.RpcSnapshot().Count).ToArray();
        far.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewDId, promote: false));
        for (int i = 0; i < onlineMembers.Length; i++)
        {
            await WaitForFactionRankChangedAsync(onlineMembers[i], marks[i], FactionRankCrewDId, 3,
                $"{onlineMembers[i].Handle} sees QACrewD demoted to Rank 3");
        }
        Check.Equal(3L, await db.LongAsync($"SELECT faction_rank FROM crews WHERE id={FactionRankCrewDId}"),
            "QACrewD persisted at Rank 3 ({1:2, 2:2, 3:1})");

        // Now { Rank 1: 2, Rank 2: 2, Rank 3: 1 }, lowestRank = 3.
        // 2. Illegal promote (counts[2] = 2 <= 2 and rank 2 != lowestRank 3): CSR promoting QACrewC must fail 80 81 0x0d000015.
        int csrMark = csr.World.RpcSnapshot().Count;
        int otherMark = other.World.RpcSnapshot().Count;
        csr.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewCId, promote: true));
        await WaitForFactionRankFailedAsync(csr, csrMark, FactionRankCrewCId, promote: true, FactionIllegalRanksStatus,
            "CSR illegal promote of QACrewC refused with 80 81 0x0d000015");
        Check.Equal(0, CountRankChangedSince(csr, csrMark, FactionRankCrewCId), "No 7f sent to CSR on illegal promote");
        Check.Equal(0, CountRankChangedSince(other, otherMark, FactionRankCrewCId), "No 7f sent to QACrewC on illegal promote");
        Check.Equal(2L, await db.LongAsync($"SELECT faction_rank FROM crews WHERE id={FactionRankCrewCId}"),
            "QACrewC remains Rank 2 after illegal promote");

        // 3. Illegal demote (counts[2] = 2 <= 2): CSR demoting QACrewC must fail 80 81 0x0d000015.
        csrMark = csr.World.RpcSnapshot().Count;
        otherMark = other.World.RpcSnapshot().Count;
        csr.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewCId, promote: false));
        await WaitForFactionRankFailedAsync(csr, csrMark, FactionRankCrewCId, promote: false, FactionIllegalRanksStatus,
            "CSR illegal demote of QACrewC refused with 80 81 0x0d000015");
        Check.Equal(0, CountRankChangedSince(csr, csrMark, FactionRankCrewCId), "No 7f sent to CSR on illegal demote");
        Check.Equal(0, CountRankChangedSince(other, otherMark, FactionRankCrewCId), "No 7f sent to QACrewC on illegal demote");
        Check.Equal(2L, await db.LongAsync($"SELECT faction_rank FROM crews WHERE id={FactionRankCrewCId}"),
            "QACrewC remains Rank 2 after illegal demote");

        // 4. Illegal demote at Rank 3 (counts[3] = 1 <= 2^(3-1) = 4): CSR demoting QACrewD must fail 80 81 0x0d000015.
        csrMark = csr.World.RpcSnapshot().Count;
        int friendMark = friend.World.RpcSnapshot().Count;
        csr.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewDId, promote: false));
        await WaitForFactionRankFailedAsync(csr, csrMark, FactionRankCrewDId, promote: false, FactionIllegalRanksStatus,
            "CSR illegal demote of Rank-3 QACrewD refused with 80 81 0x0d000015");
        Check.Equal(0, CountRankChangedSince(csr, csrMark, FactionRankCrewDId), "No 7f sent to CSR on illegal Rank-3 demote");
        Check.Equal(0, CountRankChangedSince(friend, friendMark, FactionRankCrewDId), "No 7f sent to QACrewD on illegal Rank-3 demote");
        Check.Equal(3L, await db.LongAsync($"SELECT faction_rank FROM crews WHERE id={FactionRankCrewDId}"),
            "QACrewD remains Rank 3 after illegal demote");

        // 5. Peer rank refusal: QAOther (Rank 2) trying to promote peer QACrewE (Rank 2) must fail 80 81 0x0d000014.
        otherMark = other.World.RpcSnapshot().Count;
        other.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewEId, promote: true));
        await WaitForFactionRankFailedAsync(other, otherMark, FactionRankCrewEId, promote: true, FactionPromoterNotHigherStatus,
            "Rank-2 captain promoting peer Rank-2 crew refused with 80 81 0x0d000014");
        Check.Equal(2L, await db.LongAsync($"SELECT faction_rank FROM crews WHERE id={FactionRankCrewEId}"),
            "QACrewE remains Rank 2 after peer promote attempt");

        // 6. Legal lowest-rank promote by Rank-2 captain: QAOther (Rank 2 < Rank 3) promotes QACrewD (Rank 3 == lowestRank) -> Rank 2.
        marks = onlineMembers.Select(p => p.World.RpcSnapshot().Count).ToArray();
        other.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewDId, promote: true));
        for (int i = 0; i < onlineMembers.Length; i++)
        {
            await WaitForFactionRankChangedAsync(onlineMembers[i], marks[i], FactionRankCrewDId, 2,
                $"{onlineMembers[i].Handle} sees QACrewD promoted back to Rank 2");
        }
        Check.Equal(2L, await db.LongAsync($"SELECT faction_rank FROM crews WHERE id={FactionRankCrewDId}"),
            "QACrewD back at Rank 2 ({1:2, 2:3})");

        // 7. Legal promote above threshold (counts[2] = 3 > 2): CSR promotes QACrewC from Rank 2 -> Rank 1.
        marks = onlineMembers.Select(p => p.World.RpcSnapshot().Count).ToArray();
        csr.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewCId, promote: true));
        for (int i = 0; i < onlineMembers.Length; i++)
        {
            await WaitForFactionRankChangedAsync(onlineMembers[i], marks[i], FactionRankCrewCId, 1,
                $"{onlineMembers[i].Handle} sees QACrewC promoted to Rank 1");
        }
        Check.Equal(1L, await db.LongAsync($"SELECT faction_rank FROM crews WHERE id={FactionRankCrewCId}"),
            "QACrewC promoted to Rank 1 ({1:3, 2:2})");

        // 8. Asymmetric lowestRank rule at { Rank 1: 3, Rank 2: 2 } (lowestRank = 2, counts[2] = 2 <= 2):
        //    Demote has NO lowestRank exemption (0x620B2160) -> 0x0d000015; Promote DOES allow r == lowestRank (0x620B212E) -> Rank 1.
        csrMark = csr.World.RpcSnapshot().Count;
        csr.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewDId, promote: false));
        await WaitForFactionRankFailedAsync(csr, csrMark, FactionRankCrewDId, promote: false, FactionIllegalRanksStatus,
            "Demote at lowestRank=2 with counts[2]=2 refused with 80 81 0x0d000015");
        Check.Equal(2L, await db.LongAsync($"SELECT faction_rank FROM crews WHERE id={FactionRankCrewDId}"),
            "QACrewD remains Rank 2 after illegal lowest-rank demote");

        marks = onlineMembers.Select(p => p.World.RpcSnapshot().Count).ToArray();
        csr.SendRpc(BuildFactionRankChangeRpc(FactionRankCrewDId, promote: true));
        for (int i = 0; i < onlineMembers.Length; i++)
        {
            await WaitForFactionRankChangedAsync(onlineMembers[i], marks[i], FactionRankCrewDId, 1,
                $"{onlineMembers[i].Handle} sees lowest-rank QACrewD promoted to Rank 1");
        }
        Check.Equal(1L, await db.LongAsync($"SELECT faction_rank FROM crews WHERE id={FactionRankCrewDId}"),
            "QACrewD promoted from lowestRank=2 to Rank 1 ({1:4, 2:1})");

        if (resetAfter)
        {
            await db.ExecuteAsync($"""
                UPDATE crews SET faction_rank=1 WHERE id IN ({FactionRankLeadCrewId},{FactionRankCoLeadCrewId});
                UPDATE crews SET faction_rank=2 WHERE id IN ({FactionRankCrewCId},{FactionRankCrewDId},{FactionRankCrewEId});
                """);
        }
    }

    private static async Task FactionRankParity(ScenarioContext context)
    {
        await context.Database.ExecuteAsync($"""
            DELETE FROM crew_members WHERE crew_id IN ({FactionRankLeadCrewId},{FactionRankCoLeadCrewId},{FactionRankCrewCId},{FactionRankCrewDId},{FactionRankCrewEId});
            DELETE FROM crews WHERE id IN ({FactionRankLeadCrewId},{FactionRankCoLeadCrewId},{FactionRankCrewCId},{FactionRankCrewDId},{FactionRankCrewEId});
            DELETE FROM characters WHERE charId={FactionRankOfflineCharId};
            DELETE FROM factions WHERE id={FactionRankFactionId};
            INSERT INTO factions (id,name,master_player_handle,money) VALUES ({FactionRankFactionId},'{FactionRankFactionName}','CSR_Tester',0);
            INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
                ({FactionRankLeadCrewId},'{FactionRankLeadCrewName}','CSR_Tester',0,1,{FactionRankFactionId},1),
                ({FactionRankCoLeadCrewId},'{FactionRankCoLeadCrewName}','QAFar',0,1,{FactionRankFactionId},1),
                ({FactionRankCrewCId},'{FactionRankCrewCName}','QAOther',0,1,{FactionRankFactionId},2),
                ({FactionRankCrewDId},'{FactionRankCrewDName}','QAFriend',0,1,{FactionRankFactionId},2),
                ({FactionRankCrewEId},'{FactionRankCrewEName}','{FactionRankOfflineCaptainHandle}',0,1,{FactionRankFactionId},2);
            INSERT INTO characters (charId,userId,worldId,status,handle,alignment,crewId,factionId,is_online,created)
                VALUES ({FactionRankOfflineCharId},0,1,0,'{FactionRankOfflineCaptainHandle}',1,{FactionRankCrewEId},{FactionRankFactionId},0,NOW());
            INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
                VALUES ({FactionRankCrewEId},{FactionRankOfflineCharId},1,0,NOW());
            """);

        HeadlessPlayer[] players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("CSR_Tester") { X = 17000, Y = 495, Z = 2300, Level = 20, Organization = 1, CrewId = (int)FactionRankLeadCrewId, FactionId = (int)FactionRankFactionId },
            new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Level = 20, Organization = 1, CrewId = (int)FactionRankCrewDId, FactionId = (int)FactionRankFactionId },
            new CharacterSeed("QAOther") { X = 17000, Y = 495, Z = 2420, Level = 20, Organization = 1, CrewId = (int)FactionRankCrewCId, FactionId = (int)FactionRankFactionId },
            new CharacterSeed("QAFar") { X = 17120, Y = 495, Z = 2420, Level = 20, Organization = 1, CrewId = (int)FactionRankCoLeadCrewId, FactionId = (int)FactionRankFactionId });

        await context.Database.ExecuteAsync($"""
            INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES
                ({FactionRankLeadCrewId},{players[0].CharId},1,0,NOW()),
                ({FactionRankCrewDId},{players[1].CharId},1,0,NOW()),
                ({FactionRankCrewCId},{players[2].CharId},1,0,NOW()),
                ({FactionRankCoLeadCrewId},{players[3].CharId},1,0,NOW());
            """);

        HeadlessPlayer csr = players[0], friend = players[1], other = players[2], far = players[3];
        await ProveFactionRankParityAsync(csr, friend, other, far, context.Database);
    }
}
