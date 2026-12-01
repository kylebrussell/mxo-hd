using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int FactionJoinNoticeOwnerX = 16900;
    public const int FactionJoinNoticeFriendX = 17120;
    public const int FactionJoinNoticePeerX = 17000;
    public const int FactionJoinNoticeY = 495;
    public const int FactionJoinNoticeZ = 6400;
    public const int FactionJoinNoticePeerZ = 6560;
    public const int FactionJoinNoticeOwnerCrewId = 9711;
    public const int FactionJoinNoticeExistingCrewId = 9712;
    public const int FactionJoinNoticeNewCrewId = 9713;
    public const int FactionJoinNoticeFactionId = 9714;
    public const string FactionJoinNoticeOwnerCrewName = "QACsrCrew";
    public const string FactionJoinNoticeExistingCrewName = "QAThirdCrew";
    public const string FactionJoinNoticeNewCrewName = "QAPeerCrew";
    public const string FactionJoinNoticeFactionName = "QACsrFaction";

    private static string ReadFixedAsciiZ(byte[] bytes, int offset, int maxLen)
    {
        int end = offset;
        while (end < offset + maxLen && end < bytes.Length && bytes[end] != 0) end++;
        return Encoding.ASCII.GetString(bytes, offset, end - offset);
    }

    public static async Task ProveFactionJoinNoticeParityAsync(
        HeadlessPlayer leader, HeadlessPlayer existingMemberCaptain, HeadlessPlayer newcomerCaptain, ThrowawayDatabase db)
    {
        // 1. Inviting a captain whose crew is ALREADY in the faction returns 6f 01 FactionCurrentMember (0x0d00000d)
        //    and sends neither 7c nor 7d to any faction member.
        int leader7cBefore = leader.Received("7c").Count;
        int leader7dBefore = leader.Received("7d").Count;
        int existing6eBefore = existingMemberCaptain.Received("6e 01").Count;
        leader.SkipReceived();
        existingMemberCaptain.SkipReceived();
        leader.SendRpc(GroupInvite(1, existingMemberCaptain.Handle, FactionJoinNoticeFactionName));
        await leader.WaitForRpcAsync("6f 01 08 00 0d 00 00 0d");
        Check.Equal(leader7cBefore, leader.Received("7c").Count, "Already-in-faction recruit sends no 7c");
        Check.Equal(leader7dBefore, leader.Received("7d").Count, "Already-in-faction recruit sends no 7d");
        Check.Equal(existing6eBefore, existingMemberCaptain.Received("6e 01").Count, "Already-in-faction recruit sends no 6e 01 invite");

        // 2. Recruiting an unaffiliated crew sends 7c mode 1+2 to the newcomer crew and ONLY incremental 7d (82 bytes)
        //    for the newcomer crew to existing faction members (never re-sending 7c mode 2, which would re-print
        //    "<existing crew> has joined the faction." and duplicate rows in ViewFaction).
        int leader7cBeforeJoin = leader.Received("7c").Count;
        int existing7cBeforeJoin = existingMemberCaptain.Received("7c").Count;
        leader.SkipReceived();
        existingMemberCaptain.SkipReceived();
        newcomerCaptain.SkipReceived();

        leader.SendRpc(GroupInvite(1, newcomerCaptain.Handle, FactionJoinNoticeFactionName));
        await HelperAcceptFactionInviteAsync(newcomerCaptain, leader.Handle);

        // Newcomer receives full 7c mode 1 + mode 2 with all 3 crews.
        await newcomerCaptain.WaitForRpcAsync($"7c {Le(newcomerCaptain.CharId)} {Le((uint)FactionJoinNoticeFactionId)} 01");
        var newcomerMode2 = await newcomerCaptain.WaitForRpcAsync($"7c {Le(newcomerCaptain.CharId)} {Le((uint)FactionJoinNoticeFactionId)} 02");
        ushort mode2Len = BitConverter.ToUInt16(newcomerMode2.Bytes, 15);
        Check.Equal((ushort)(3 * 81), mode2Len, "Newcomer receives all 3 crews in 7c mode 2");

        // Existing faction members (leader + existingMemberCaptain) receive incremental 7d for QAPeerCrew ONLY, zero new 7c.
        foreach (var (existing, before7c) in new[] { (leader, leader7cBeforeJoin), (existingMemberCaptain, existing7cBeforeJoin) })
        {
            var added = await existing.WaitForRpcAsync($"7d {Le((uint)FactionJoinNoticeNewCrewId)}");
            Check.Equal(82, added.Bytes.Length, $"{existing.Handle} receives 82-byte 7d crew-added packet");
            Check.Equal(FactionJoinNoticeNewCrewName, ReadFixedAsciiZ(added.Bytes, 5, 39),
                $"{existing.Handle} 7d carries newcomer crew name");
            Check.Equal(newcomerCaptain.CharId, BitConverter.ToUInt32(added.Bytes, 44),
                $"{existing.Handle} 7d carries newcomer captain charId");
            Check.Equal(newcomerCaptain.Handle, ReadFixedAsciiZ(added.Bytes, 48, 32),
                $"{existing.Handle} 7d carries newcomer captain handle");
            Check.Equal((byte)1, added.Bytes[80], $"{existing.Handle} 7d marks newcomer captain online");
            Check.Equal((byte)5, added.Bytes[81], $"{existing.Handle} 7d sets newcomer rank 5");
            Check.Equal(before7c, existing.Received("7c").Count,
                $"{existing.Handle} does not receive redundant 7c mode 1/2 on another crew joining");
        }

        Check.Equal((long)FactionJoinNoticeFactionId,
            await db.LongAsync($"SELECT faction_id FROM crews WHERE id={FactionJoinNoticeNewCrewId}"),
            "Newcomer crew persisted in faction");
    }

    private static async Task FactionJoinNoticeParity(ScenarioContext context)
    {
        var db = context.Database;
        await db.ExecuteAsync($"""
            INSERT INTO factions(id,name,master_player_handle,money)
            VALUES ({FactionJoinNoticeFactionId},'{FactionJoinNoticeFactionName}','FacNoticeCsr',0);
            INSERT INTO crews(id,crew_name,master_player_handle,money,org,faction_id,faction_rank)
            VALUES ({FactionJoinNoticeOwnerCrewId},'{FactionJoinNoticeOwnerCrewName}','FacNoticeCsr',0,1,{FactionJoinNoticeFactionId},1),
                   ({FactionJoinNoticeExistingCrewId},'{FactionJoinNoticeExistingCrewName}','QAFriend',0,1,{FactionJoinNoticeFactionId},5),
                   ({FactionJoinNoticeNewCrewId},'{FactionJoinNoticeNewCrewName}','QAOther',0,1,0,0);
            """);

        var leader = await context.AddPlayerAsync(new CharacterSeed("FacNoticeCsr")
        {
            X = FactionJoinNoticeOwnerX, Y = FactionJoinNoticeY, Z = FactionJoinNoticeZ,
            CrewId = FactionJoinNoticeOwnerCrewId, FactionId = FactionJoinNoticeFactionId, Info = 500
        });
        var existingMember = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = FactionJoinNoticeFriendX, Y = FactionJoinNoticeY, Z = FactionJoinNoticeZ,
            CrewId = FactionJoinNoticeExistingCrewId, FactionId = FactionJoinNoticeFactionId, Info = 500
        });
        var newcomer = await context.AddPlayerAsync(new CharacterSeed("QAOther")
        {
            X = FactionJoinNoticePeerX, Y = FactionJoinNoticeY, Z = FactionJoinNoticePeerZ,
            CrewId = FactionJoinNoticeNewCrewId, Info = 500
        });
        await db.ExecuteAsync($"""
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
            VALUES ({FactionJoinNoticeOwnerCrewId},{leader.CharId},1,0,NOW()),
                   ({FactionJoinNoticeExistingCrewId},{existingMember.CharId},1,0,NOW()),
                   ({FactionJoinNoticeNewCrewId},{newcomer.CharId},1,0,NOW());
            UPDATE characters SET repZion=100 WHERE charId IN ({leader.CharId},{existingMember.CharId},{newcomer.CharId});
            """);

        await existingMember.EnterWorldAsync();
        await newcomer.EnterWorldAsync();
        await leader.EnterWorldAsync();
        await ProveFactionJoinNoticeParityAsync(leader, existingMember, newcomer, db);
    }
}
