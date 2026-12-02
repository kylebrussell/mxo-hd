using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint CrewLifecycleFactionId = 9371;
    public const uint CrewLifecycleCrewId = 9372;
    public const uint CrewLifecycleLeadCrewId = 9373;
    public const string CrewLifecycleFactionName = "QALifeFaction";
    public const string CrewLifecycleCrewName = "QALifeCrew";
    public const string CrewLifecycleLeadCrewName = "QAFacLead";
    private const string ClearCrewAndFactionViewPattern = "02 80 80 c0 00 00 00 00 80 02 00 00 00 00";

    public static string CrewLifecycleNoticesSeedSql(
        uint csrCharId, string csrHandle, string friendHandle, string otherHandle, string farHandle) => $"""
        DELETE FROM crew_members WHERE crew_id IN ({CrewLifecycleCrewId},{CrewLifecycleLeadCrewId});
        DELETE FROM crews WHERE id IN ({CrewLifecycleCrewId},{CrewLifecycleLeadCrewId});
        DELETE FROM factions WHERE id={CrewLifecycleFactionId};
        INSERT INTO factions (id,name,master_player_handle,money)
            VALUES ({CrewLifecycleFactionId},'{CrewLifecycleFactionName}','{farHandle}',500);
        INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
            ({CrewLifecycleLeadCrewId},'{CrewLifecycleLeadCrewName}','{farHandle}',100,1,{CrewLifecycleFactionId},1),
            ({CrewLifecycleCrewId},'{CrewLifecycleCrewName}','{friendHandle}',200,1,{CrewLifecycleFactionId},5);
        UPDATE characters SET alignment=1,repZion=100,repMachine=0,repMero=0,crewId={CrewLifecycleCrewId},factionId={CrewLifecycleFactionId} WHERE charId={csrCharId};
        UPDATE characters SET alignment=1,repZion=100,repMachine=0,repMero=0,crewId={CrewLifecycleCrewId},factionId={CrewLifecycleFactionId} WHERE handle='{friendHandle}';
        UPDATE characters SET alignment=1,repZion=100,repMachine=0,repMero=0,crewId={CrewLifecycleCrewId},factionId={CrewLifecycleFactionId} WHERE handle='{otherHandle}';
        UPDATE characters SET alignment=1,repZion=100,repMachine=0,repMero=0,crewId={CrewLifecycleLeadCrewId},factionId={CrewLifecycleFactionId} WHERE handle='{farHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES
            ({CrewLifecycleCrewId},{csrCharId},0,0,NOW());
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {CrewLifecycleCrewId},charId,1,0,NOW() FROM characters WHERE handle='{friendHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {CrewLifecycleCrewId},charId,0,0,NOW() FROM characters WHERE handle='{otherHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {CrewLifecycleLeadCrewId},charId,1,0,NOW() FROM characters WHERE handle='{farHandle}';
        """;

    public static async Task<object> HelperFriendRemoveCsrAsync(HeadlessPlayer friend, uint csrCharId)
    {
        int mark = friend.World.RpcSnapshot().Count;
        friend.SendRpc($"72 02 {Le(csrCharId)}");
        await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(mark)
            .Any(r => r.Bytes.Length >= 6 && r.Bytes[0] == 0x72 && r.Bytes[1] == 2 && BitConverter.ToUInt32(r.Bytes, 2) == csrCharId),
            "QAFriend receives 72 02 confirmation after removing CSR_Tester", TimeSpan.FromSeconds(8));
        return new { removedCharId = csrCharId };
    }

    public static Task<object> HelperFriendInviteCsrAsync(HeadlessPlayer friend, string csrHandle)
    {
        friend.SendRpc(GroupInvite(Crew, csrHandle, CrewLifecycleCrewName));
        return Task.FromResult<object>(new { invited = csrHandle, crew = CrewLifecycleCrewName });
    }

    public static async Task<object> HelperPromoteCsrAndOtherLeaveAsync(
        HeadlessPlayer friend, HeadlessPlayer other, uint csrCharId)
    {
        int friendMark = friend.World.RpcSnapshot().Count;
        int otherMark = other.World.RpcSnapshot().Count;
        friend.SendRpc($"75 02 {Le(csrCharId)}");
        await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(friendMark)
            .Any(r => r.Bytes.Length >= 6 && r.Bytes[0] == 0x75 && r.Bytes[1] == 2 && BitConverter.ToUInt32(r.Bytes, 2) == csrCharId),
            "QAFriend receives 75 02 after making CSR_Tester captain", TimeSpan.FromSeconds(8));
        await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(otherMark)
            .Any(r => r.Bytes.Length >= 6 && r.Bytes[0] == 0x75 && r.Bytes[1] == 2 && BitConverter.ToUInt32(r.Bytes, 2) == csrCharId),
            "QAOther receives 75 02 after CSR_Tester becomes captain", TimeSpan.FromSeconds(8));

        int leaveMark = friend.World.RpcSnapshot().Count;
        other.SendRpc("71 02");
        await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(leaveMark)
            .Any(r => r.Bytes.Length >= 6 && r.Bytes[0] == 0x72 && r.Bytes[1] == 2 && BitConverter.ToUInt32(r.Bytes, 2) == other.CharId),
            "QAFriend receives 72 02 when QAOther leaves crew", TimeSpan.FromSeconds(8));
        return new { newCaptainCharId = csrCharId, leftCharId = other.CharId };
    }

    public static async Task<object> HelperAcceptCrewLifecycleInviteAsync(HeadlessPlayer invitee, string inviterHandle)
    {
        int mark = invitee.World.RpcSnapshot().Count;
        invitee.SendRpc(InviteAnswer(Crew, 0, inviterHandle));
        await invitee.WaitUntilAsync(() => invitee.World.RpcSnapshot().Skip(mark)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x86),
            $"{invitee.Handle} receives 80 86 crew info after accepting {inviterHandle}'s invite", TimeSpan.FromSeconds(8));
        return new { accepted = invitee.Handle, inviter = inviterHandle };
    }

    private static bool HasRpcSince(HeadlessPlayer player, int fromIndex, string pattern)
    {
        BytePattern parsed = BytePattern.Parse(pattern);
        return player.World.RpcSnapshot().Skip(fromIndex).Any(r => parsed.Occurs(r.Bytes));
    }

    private static int CountRpcSince(HeadlessPlayer player, int fromIndex, string pattern)
    {
        BytePattern parsed = BytePattern.Parse(pattern);
        return player.World.RpcSnapshot().Skip(fromIndex).Count(r => parsed.Occurs(r.Bytes));
    }

    private static Task WaitForFreshRpcAsync(HeadlessPlayer player, int fromIndex, string pattern, string label) =>
        player.WaitUntilAsync(() => HasRpcSince(player, fromIndex, pattern), label, TimeSpan.FromSeconds(8));

    public static async Task ProveCrewLifecycleNoticesParityAsync(
        HeadlessPlayer csr,
        HeadlessPlayer friend,
        HeadlessPlayer other,
        HeadlessPlayer far,
        ThrowawayDatabase db)
    {
        var csrViewOnFriend = await friend.WaitForViewNamedAsync(csr.Handle);
        var csrViewOnOther = await other.WaitForViewNamedAsync(csr.Handle);
        var csrViewOnFar = await far.WaitForViewNamedAsync(csr.Handle);
        var friendViewOnCsr = await csr.WaitForViewNamedAsync(friend.Handle);
        var friendViewOnFar = await far.WaitForViewNamedAsync(friend.Handle);
        var otherViewOnCsr = await csr.WaitForViewNamedAsync(other.Handle);
        var otherViewOnFriend = await friend.WaitForViewNamedAsync(other.Handle);
        var otherViewOnFar = await far.WaitForViewNamedAsync(other.Handle);

        // 1. Captain QAFriend removes CSR_Tester (72 02 <CSR>):
        //    - CSR_Tester gets 77 02 (clean CrewManager::Clear, NO bogus "You have been booted from your team.") and ZERO 72 02 <CSR>.
        //    - Remaining crewmates (QAFriend, QAOther) get 72 02 <CSR> AND observer view clears FactionID=0, CrewID=0.
        //    - Outside faction-peer observer (QAFar) gets observer view clear (FactionID=0, CrewID=0) and ZERO 72 02 / 77 02.
        int csrRpc = csr.World.RpcSnapshot().Count;
        int friendRpc = friend.World.RpcSnapshot().Count;
        int otherRpc = other.World.RpcSnapshot().Count;
        int farRpc = far.World.RpcSnapshot().Count;
        int friendView = friend.World.ViewSnapshot().Count;
        int otherView = other.World.ViewSnapshot().Count;
        int farView = far.World.ViewSnapshot().Count;

        friend.SendRpc($"72 02 {Le(csr.CharId)}");

        await WaitForFreshRpcAsync(csr, csrRpc, "77 02",
            "Removed crew member CSR_Tester receives 77 02 clean crew-clear instead of 72 02");
        await WaitForFreshRpcAsync(friend, friendRpc, $"72 02 {Le(csr.CharId)}",
            "Captain QAFriend receives 72 02 <CSR>");
        await WaitForFreshRpcAsync(other, otherRpc, $"72 02 {Le(csr.CharId)}",
            "Remaining crewmate QAOther receives 72 02 <CSR>");
        await WaitForFreshViewUpdateAsync(friend, friendView, csrViewOnFriend.ViewId, ClearCrewAndFactionViewPattern,
            "QAFriend view of CSR_Tester clears FactionID and CrewID on remove");
        await WaitForFreshViewUpdateAsync(other, otherView, csrViewOnOther.ViewId, ClearCrewAndFactionViewPattern,
            "QAOther view of CSR_Tester clears FactionID and CrewID on remove");
        await WaitForFreshViewUpdateAsync(far, farView, csrViewOnFar.ViewId, ClearCrewAndFactionViewPattern,
            "QAFar view of CSR_Tester clears FactionID and CrewID on remove");
        await Task.Delay(150);
        Check.Equal(0, CountRpcSince(csr, csrRpc, $"72 02 {Le(csr.CharId)}"),
            "Removed crew member CSR_Tester must NOT receive 72 02 <self> (which prints 'You have been booted from your team.')");
        Check.Equal(0, CountRpcSince(far, farRpc, $"72 02 {Le(csr.CharId)}") + CountRpcSince(far, farRpc, "77 02"),
            "Outside observer QAFar receives only view update, no crew removal/disband RPC");
        Check.Equal(0L, await db.LongAsync($"SELECT crewId FROM characters WHERE charId={csr.CharId}"),
            "CSR_Tester crewId cleared in DB");
        Check.Equal(0L, await db.LongAsync($"SELECT factionId FROM characters WHERE charId={csr.CharId}"),
            "CSR_Tester factionId cleared in DB");

        // 2. QAFriend invites CSR_Tester back -> CSR accepts -> observers get live FactionID + CrewID update;
        //    QAFriend promotes CSR to Captain (75 02 + 7e) -> QAOther leaves crew (71 02) -> observers clear QAOther's FactionID + CrewID.
        string setCrewAndFactionPattern = $"02 80 80 c0 {Le(CrewLifecycleFactionId)} 80 02 {Le(CrewLifecycleCrewId)}";
        csrRpc = csr.World.RpcSnapshot().Count;
        friendView = friend.World.ViewSnapshot().Count;
        otherView = other.World.ViewSnapshot().Count;
        farView = far.World.ViewSnapshot().Count;

        friend.SendRpc(GroupInvite(Crew, csr.Handle, CrewLifecycleCrewName));
        await WaitForFreshRpcAsync(csr, csrRpc, "80 88 07 00", "CSR_Tester receives 80 88 crew re-invite");
        csr.SendRpc(InviteAnswer(Crew, 0, friend.Handle));
        await WaitForFreshRpcAsync(csr, csrRpc, "80 86", "CSR_Tester receives 80 86 crew info on re-join");
        await WaitForFreshViewUpdateAsync(friend, friendView, csrViewOnFriend.ViewId, setCrewAndFactionPattern,
            "QAFriend view of CSR_Tester restores FactionID and CrewID on re-join");
        await WaitForFreshViewUpdateAsync(other, otherView, csrViewOnOther.ViewId, setCrewAndFactionPattern,
            "QAOther view of CSR_Tester restores FactionID and CrewID on re-join");
        await WaitForFreshViewUpdateAsync(far, farView, csrViewOnFar.ViewId, setCrewAndFactionPattern,
            "QAFar view of CSR_Tester restores FactionID and CrewID on re-join");

        csrRpc = csr.World.RpcSnapshot().Count;
        farRpc = far.World.RpcSnapshot().Count;
        int csrView = csr.World.ViewSnapshot().Count;
        friendView = friend.World.ViewSnapshot().Count;
        farView = far.World.ViewSnapshot().Count;
        otherRpc = other.World.RpcSnapshot().Count;

        await HelperPromoteCsrAndOtherLeaveAsync(friend, other, csr.CharId);
        await WaitForFreshRpcAsync(csr, csrRpc, $"75 02 {Le(csr.CharId)}", "CSR_Tester receives 75 02 captain promotion");
        await WaitForFreshRpcAsync(far, farRpc, $"7e {Le(CrewLifecycleCrewId)} {Le(csr.CharId)}",
            "Faction leader QAFar receives 7e captain update");
        await WaitForFreshRpcAsync(csr, csrRpc, $"72 02 {Le(other.CharId)}",
            "Captain CSR_Tester receives 72 02 when QAOther leaves crew");
        await WaitForFreshViewUpdateAsync(csr, csrView, otherViewOnCsr.ViewId, ClearCrewAndFactionViewPattern,
            "CSR_Tester view of QAOther clears FactionID and CrewID on crew leave");
        await WaitForFreshViewUpdateAsync(friend, friendView, otherViewOnFriend.ViewId, ClearCrewAndFactionViewPattern,
            "QAFriend view of QAOther clears FactionID and CrewID on crew leave");
        await WaitForFreshViewUpdateAsync(far, farView, otherViewOnFar.ViewId, ClearCrewAndFactionViewPattern,
            "QAFar view of QAOther clears FactionID and CrewID on crew leave");
        Check.Equal(0, CountRpcSince(other, otherRpc, $"72 02 {Le(other.CharId)}"),
            "Self-leaver QAOther does not receive 72 02 <self>");

        // 3. Captain CSR_Tester removes QAFriend (72 02 <QAFriend>):
        //    - QAFriend gets 77 02 (and ZERO 72 02 <QAFriend>).
        //    - CSR_Tester gets 72 02 <QAFriend> AND observer view clears QAFriend's FactionID=0, CrewID=0.
        //    - QAFar gets observer view clear for QAFriend.
        csrRpc = csr.World.RpcSnapshot().Count;
        friendRpc = friend.World.RpcSnapshot().Count;
        csrView = csr.World.ViewSnapshot().Count;
        farView = far.World.ViewSnapshot().Count;

        csr.SendRpc($"72 02 {Le(friend.CharId)}");
        await WaitForFreshRpcAsync(friend, friendRpc, "77 02",
            "Removed member QAFriend receives 77 02 clean crew-clear");
        await WaitForFreshRpcAsync(csr, csrRpc, $"72 02 {Le(friend.CharId)}",
            "Captain CSR_Tester receives 72 02 <QAFriend>");
        await WaitForFreshViewUpdateAsync(csr, csrView, friendViewOnCsr.ViewId, ClearCrewAndFactionViewPattern,
            "CSR_Tester view of QAFriend clears FactionID and CrewID on remove");
        await WaitForFreshViewUpdateAsync(far, farView, friendViewOnFar.ViewId, ClearCrewAndFactionViewPattern,
            "QAFar view of QAFriend clears FactionID and CrewID on remove");
        await Task.Delay(150);
        Check.Equal(0, CountRpcSince(friend, friendRpc, $"72 02 {Le(friend.CharId)}"),
            "Removed member QAFriend must NOT receive 72 02 <self>");

        // 4a. Refused crew disband on faction-leading crew (QAFar sends 77 02) must release roster input lock (72 02 00 00 00 00).
        farRpc = far.World.RpcSnapshot().Count;
        far.SendRpc("77 02");
        await WaitForFreshRpcAsync(far, farRpc, "72 02 00 00 00 00",
            "Refused crew disband sends 72 02 00 00 00 00 to release client.dll 0x62019fc0 input lock");
        await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(farRpc)
            .Any(r => Encoding.ASCII.GetString(r.Bytes).Contains("Disband the faction before disbanding its leading crew.", StringComparison.Ordinal)),
            "Refused leading-crew disband sends refusal chat", TimeSpan.FromSeconds(8));

        // 4b. CSR_Tester re-recruits QAFriend -> QAFriend accepts -> CSR_Tester disbands QALifeCrew (77 02):
        //     - CSR_Tester & QAFriend receive 77 02 and observer views clearing each other's FactionID=0, CrewID=0.
        //     - QAFar receives observer views clearing BOTH CSR_Tester & QAFriend plus 73 <QALifeCrew> (and zero 77 02).
        friendRpc = friend.World.RpcSnapshot().Count;
        csrView = csr.World.ViewSnapshot().Count;
        farView = far.World.ViewSnapshot().Count;
        csr.SendRpc(GroupInvite(Crew, friend.Handle, CrewLifecycleCrewName));
        await WaitForFreshRpcAsync(friend, friendRpc, "80 88 07 00", "QAFriend receives 80 88 crew re-invite");
        await HelperAcceptCrewLifecycleInviteAsync(friend, csr.Handle);
        await WaitForFreshViewUpdateAsync(csr, csrView, friendViewOnCsr.ViewId, setCrewAndFactionPattern,
            "CSR_Tester view of QAFriend restores FactionID and CrewID on re-recruit");
        await WaitForFreshViewUpdateAsync(far, farView, friendViewOnFar.ViewId, setCrewAndFactionPattern,
            "QAFar view of QAFriend restores FactionID and CrewID on re-recruit");

        csrRpc = csr.World.RpcSnapshot().Count;
        friendRpc = friend.World.RpcSnapshot().Count;
        farRpc = far.World.RpcSnapshot().Count;
        csrView = csr.World.ViewSnapshot().Count;
        friendView = friend.World.ViewSnapshot().Count;
        farView = far.World.ViewSnapshot().Count;

        csr.SendRpc("77 02");
        await WaitForFreshRpcAsync(csr, csrRpc, "77 02", "Captain CSR_Tester receives 77 02 on crew disband");
        await WaitForFreshRpcAsync(friend, friendRpc, "77 02", "Crewmate QAFriend receives 77 02 on crew disband");
        await WaitForFreshRpcAsync(far, farRpc, $"73 {Le(CrewLifecycleCrewId)}",
            "Faction leader QAFar receives 73 <QALifeCrew> on crew disband");
        await WaitForFreshViewUpdateAsync(csr, csrView, friendViewOnCsr.ViewId, ClearCrewAndFactionViewPattern,
            "CSR_Tester view of QAFriend clears FactionID and CrewID on crew disband");
        await WaitForFreshViewUpdateAsync(friend, friendView, csrViewOnFriend.ViewId, ClearCrewAndFactionViewPattern,
            "QAFriend view of CSR_Tester clears FactionID and CrewID on crew disband");
        await WaitForFreshViewUpdateAsync(far, farView, csrViewOnFar.ViewId, ClearCrewAndFactionViewPattern,
            "QAFar view of CSR_Tester clears FactionID and CrewID on crew disband");
        await WaitForFreshViewUpdateAsync(far, farView, friendViewOnFar.ViewId, ClearCrewAndFactionViewPattern,
            "QAFar view of QAFriend clears FactionID and CrewID on crew disband");
        Check.Equal(0, CountRpcSince(far, farRpc, "77 02"),
            "Peer faction leader QAFar does not receive 77 02 when a Rank-5 crew disbands");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM crews WHERE id={CrewLifecycleCrewId} AND deleted_at IS NOT NULL AND faction_id=0"),
            "QALifeCrew archived in DB");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM crew_members WHERE crew_id={CrewLifecycleCrewId}"),
            "QALifeCrew members cleared in DB");
        Check.Equal(3L, await db.LongAsync($"SELECT COUNT(*) FROM characters WHERE charId IN ({csr.CharId},{friend.CharId},{other.CharId}) AND crewId=0 AND factionId=0"),
            "All three QALifeCrew members unaffiliated in DB");
        Check.Equal((long)CrewLifecycleFactionId, await db.LongAsync($"SELECT factionId FROM characters WHERE charId={far.CharId}"),
            "QAFar retains QALifeFaction");
    }

    private static async Task CrewLifecycleNoticesParity(ScenarioContext context)
    {
        await context.Database.ExecuteAsync($"""
            DELETE FROM crew_members WHERE crew_id IN ({CrewLifecycleCrewId},{CrewLifecycleLeadCrewId});
            DELETE FROM crews WHERE id IN ({CrewLifecycleCrewId},{CrewLifecycleLeadCrewId});
            DELETE FROM factions WHERE id={CrewLifecycleFactionId};
            INSERT INTO factions (id,name,master_player_handle,money)
                VALUES ({CrewLifecycleFactionId},'{CrewLifecycleFactionName}','QAFar',500);
            INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
                ({CrewLifecycleLeadCrewId},'{CrewLifecycleLeadCrewName}','QAFar',100,1,{CrewLifecycleFactionId},1),
                ({CrewLifecycleCrewId},'{CrewLifecycleCrewName}','QAFriend',200,1,{CrewLifecycleFactionId},5);
            """);

        HeadlessPlayer csr = await context.AddPlayerAsync(
            new CharacterSeed("CSR_Tester") { X = 17000, Y = 495, Z = 2300, Level = 20, Organization = 1, ZionReputation = 100, CrewId = (int)CrewLifecycleCrewId, FactionId = (int)CrewLifecycleFactionId });
        HeadlessPlayer friend = await context.AddPlayerAsync(
            new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Level = 20, Organization = 1, ZionReputation = 100, CrewId = (int)CrewLifecycleCrewId, FactionId = (int)CrewLifecycleFactionId });
        HeadlessPlayer other = await context.AddPlayerAsync(
            new CharacterSeed("QAOther") { X = 17000, Y = 495, Z = 2420, Level = 20, Organization = 1, ZionReputation = 100, CrewId = (int)CrewLifecycleCrewId, FactionId = (int)CrewLifecycleFactionId });
        HeadlessPlayer far = await context.AddPlayerAsync(
            new CharacterSeed("QAFar") { X = 17120, Y = 495, Z = 2420, Level = 20, Organization = 1, ZionReputation = 100, CrewId = (int)CrewLifecycleLeadCrewId, FactionId = (int)CrewLifecycleFactionId });

        await context.Database.ExecuteAsync($"""
            INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES
                ({CrewLifecycleCrewId},{csr.CharId},0,0,NOW()),
                ({CrewLifecycleCrewId},{friend.CharId},1,0,NOW()),
                ({CrewLifecycleCrewId},{other.CharId},0,0,NOW()),
                ({CrewLifecycleLeadCrewId},{far.CharId},1,0,NOW());
            """);

        await csr.EnterWorldAsync();
        await friend.EnterWorldAsync();
        await other.EnterWorldAsync();
        await far.EnterWorldAsync();

        await ProveCrewLifecycleNoticesParityAsync(csr, friend, other, far, context.Database);
    }
}
