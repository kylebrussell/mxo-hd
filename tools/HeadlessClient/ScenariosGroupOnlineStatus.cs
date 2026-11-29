using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const byte GroupTypeFaction = 1, GroupTypeCrew = 2;
    public const uint GroupPresenceFactionId = 9260, GroupPresenceCrewAId = 9261, GroupPresenceCrewBId = 9262;
    public const string GroupPresenceFactionName = "QAPresenceFac";
    public const string GroupPresenceCrewAName = "QAPresenceCrewA";
    public const string GroupPresenceCrewBName = "QAPresenceCrewB";

    public static string GroupOnlineStatusSeedSql(string leadHandle, string crewmateHandle, string otherCaptainHandle) => $"""
        DELETE FROM crew_members WHERE crew_id IN ({GroupPresenceCrewAId},{GroupPresenceCrewBId});
        DELETE FROM crews WHERE id IN ({GroupPresenceCrewAId},{GroupPresenceCrewBId});
        DELETE FROM factions WHERE id={GroupPresenceFactionId};
        INSERT INTO factions (id,name,master_player_handle,money) VALUES
            ({GroupPresenceFactionId},'{GroupPresenceFactionName}','{leadHandle}',1500);
        INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
            ({GroupPresenceCrewAId},'{GroupPresenceCrewAName}','{leadHandle}',500,3,{GroupPresenceFactionId},1),
            ({GroupPresenceCrewBId},'{GroupPresenceCrewBName}','{otherCaptainHandle}',500,3,{GroupPresenceFactionId},2);
        UPDATE characters SET alignment=3,crewId={GroupPresenceCrewAId},factionId={GroupPresenceFactionId} WHERE handle IN ('{leadHandle}','{crewmateHandle}');
        UPDATE characters SET alignment=3,crewId={GroupPresenceCrewBId},factionId={GroupPresenceFactionId} WHERE handle='{otherCaptainHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {GroupPresenceCrewAId},charId,IF(handle='{leadHandle}',1,0),0,NOW() FROM characters WHERE handle IN ('{leadHandle}','{crewmateHandle}');
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {GroupPresenceCrewBId},charId,1,0,NOW() FROM characters WHERE handle='{otherCaptainHandle}';
        """;

    public static bool MatchesGroupOnlineRpc(byte[] rpc, byte groupType, uint memberId, bool online) =>
        rpc != null && rpc.Length == 7 &&
        rpc[0] == 0x76 && rpc[1] == groupType &&
        BitConverter.ToUInt32(rpc, 2) == memberId &&
        rpc[6] == (online ? (byte)1 : (byte)0);

    private static async Task GroupOnlineStatus(ScenarioContext context)
    {
        var leadSeed = await context.AddPlayerAsync(new CharacterSeed("GroupPresLead"));
        var mateSeed = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120 });
        var capBSeed = await context.AddPlayerAsync(new CharacterSeed("QAOther") { X = 17120, Z = 2420 });
        var outsider = await context.AddPlayerAsync(new CharacterSeed("GroupPresOut") { X = 17240 });
        await leadSeed.EnterWorldAsync();
        await mateSeed.EnterWorldAsync();
        await capBSeed.EnterWorldAsync();
        await outsider.EnterWorldAsync();
        await QuitAsync(leadSeed);
        await QuitAsync(mateSeed);
        await QuitAsync(capBSeed);

        await context.Database.ExecuteAsync(GroupOnlineStatusSeedSql(leadSeed.Handle, mateSeed.Handle, capBSeed.Handle));

        string leadUser = await context.Database.ScalarAsync($"SELECT username FROM users JOIN characters USING (userId) WHERE charId={leadSeed.CharId}");
        string mateUser = await context.Database.ScalarAsync($"SELECT username FROM users JOIN characters USING (userId) WHERE charId={mateSeed.CharId}");
        string capBUser = await context.Database.ScalarAsync($"SELECT username FROM users JOIN characters USING (userId) WHERE charId={capBSeed.CharId}");

        using var lead = await HeadlessPlayer.LoginAsync(context.Server.Address, leadUser, leadSeed.Handle);
        await lead.EnterWorldAsync();
        lead.SkipReceived();
        outsider.SkipReceived();

        // 1. Non-captain crewmate logs in -> lead receives 76 02 <mateCharId> 01, NO 76 01; outsider receives nothing.
        int leadFacBefore = lead.Received("76 01").Count;
        using var mate = await HeadlessPlayer.LoginAsync(context.Server.Address, mateUser, mateSeed.Handle);
        await mate.EnterWorldAsync();
        await lead.WaitForRpcAsync(
            rpc => MatchesGroupOnlineRpc(rpc.Bytes, GroupTypeCrew, mate.CharId, online: true),
            "Lead receives 76 02 crewmate online");
        Check.Equal(leadFacBefore, lead.Received("76 01").Count, "Non-captain crewmate login must not emit 76 01 faction notice");

        // 2. Other faction crew captain logs in -> BOTH lead and mate receive 76 01 <CrewBId> 01, NO 76 02.
        lead.SkipReceived();
        mate.SkipReceived();
        int leadCrewBefore = lead.Received("76 02").Count;
        using var capB = await HeadlessPlayer.LoginAsync(context.Server.Address, capBUser, capBSeed.Handle);
        await capB.EnterWorldAsync();
        await lead.WaitForRpcAsync(
            rpc => MatchesGroupOnlineRpc(rpc.Bytes, GroupTypeFaction, GroupPresenceCrewBId, online: true),
            "Lead receives 76 01 faction crew captain online");
        await mate.WaitForRpcAsync(
            rpc => MatchesGroupOnlineRpc(rpc.Bytes, GroupTypeFaction, GroupPresenceCrewBId, online: true),
            "Mate receives 76 01 faction crew captain online");
        Check.Equal(leadCrewBefore, lead.Received("76 02").Count, "Other crew's captain must not emit 76 02 crew notice");

        // 3. Crewmate quits -> lead receives 76 02 <mateCharId> 00, NO 76 01.
        lead.SkipReceived();
        leadFacBefore = lead.Received("76 01").Count;
        await QuitAsync(mate);
        await lead.WaitForRpcAsync(
            rpc => MatchesGroupOnlineRpc(rpc.Bytes, GroupTypeCrew, mate.CharId, online: false),
            "Lead receives 76 02 crewmate offline");
        Check.Equal(leadFacBefore, lead.Received("76 01").Count, "Non-captain crewmate quit must not emit 76 01 faction notice");

        // 4. Other faction crew captain quits -> lead receives 76 01 <CrewBId> 00, NO 76 02.
        lead.SkipReceived();
        leadCrewBefore = lead.Received("76 02").Count;
        await QuitAsync(capB);
        await lead.WaitForRpcAsync(
            rpc => MatchesGroupOnlineRpc(rpc.Bytes, GroupTypeFaction, GroupPresenceCrewBId, online: false),
            "Lead receives 76 01 faction crew captain offline");
        Check.Equal(leadCrewBefore, lead.Received("76 02").Count, "Other crew's captain quit must not emit 76 02 crew notice");

        // 5. Unaffiliated outsider never received any 76 presence notice.
        Check.Equal(0, outsider.Received("76").Count, "Outsider receives no 76 crew/faction notices");
    }
}
