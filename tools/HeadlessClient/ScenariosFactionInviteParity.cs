using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint FactionInviteFactionId = 9351;
    public const uint FactionInviteLeadCrewId = 9352;
    public const uint FactionInviteMachineCrewId = 9353;
    public const uint FactionInviteZionCrewId = 9354;
    public const string FactionInviteFactionName = "QARecruitFaction";
    public const string FactionInviteLeadCrewName = "QALeadCrew";
    public const string FactionInviteMachineCrewName = "QAMachineCrew";
    public const string FactionInviteZionCrewName = "QAZionCrew";

    public static string FactionInviteParitySeedSql(uint csrCharId, string csrHandle, string friendHandle, string otherHandle, string farHandle) => $"""
        DELETE FROM crew_members WHERE crew_id IN ({FactionInviteLeadCrewId},{FactionInviteMachineCrewId},{FactionInviteZionCrewId});
        DELETE FROM crews WHERE id IN ({FactionInviteLeadCrewId},{FactionInviteMachineCrewId},{FactionInviteZionCrewId});
        DELETE FROM factions WHERE id={FactionInviteFactionId};
        INSERT INTO factions (id,name,master_player_handle,money) VALUES ({FactionInviteFactionId},'{FactionInviteFactionName}','{csrHandle}',0);
        INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
            ({FactionInviteLeadCrewId},'{FactionInviteLeadCrewName}','{csrHandle}',0,1,{FactionInviteFactionId},1),
            ({FactionInviteMachineCrewId},'{FactionInviteMachineCrewName}','{friendHandle}',0,2,0,5),
            ({FactionInviteZionCrewId},'{FactionInviteZionCrewName}','{farHandle}',0,1,0,5);
        UPDATE characters SET alignment=1,crewId={FactionInviteLeadCrewId},factionId={FactionInviteFactionId} WHERE charId={csrCharId};
        UPDATE characters SET alignment=2,crewId={FactionInviteMachineCrewId},factionId=0 WHERE handle='{friendHandle}';
        UPDATE characters SET alignment=1,crewId={FactionInviteZionCrewId},factionId=0 WHERE handle='{otherHandle}';
        UPDATE characters SET alignment=1,crewId={FactionInviteZionCrewId},factionId=0 WHERE handle='{farHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES ({FactionInviteLeadCrewId},{csrCharId},1,0,NOW());
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {FactionInviteMachineCrewId},charId,1,0,NOW() FROM characters WHERE handle='{friendHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {FactionInviteZionCrewId},charId,0,0,NOW() FROM characters WHERE handle='{otherHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {FactionInviteZionCrewId},charId,1,0,NOW() FROM characters WHERE handle='{farHandle}';
        """;

    private static byte[] BuildFactionInviteRpc(string inviteeHandle) =>
        new byte[] { 0x6e }.Concat(SocialRequests.BuildGroupInvite(1, inviteeHandle, FactionInviteFactionName)).ToArray();

    private static byte[] BuildFactionReplyRpc(uint status, string inviterHandle)
    {
        byte[] ascii = Encoding.ASCII.GetBytes(inviterHandle);
        var buf = new List<byte> { 0x6f, 1, 0x08, 0x00 };
        buf.AddRange(BitConverter.GetBytes(status));
        buf.AddRange(BitConverter.GetBytes((ushort)(ascii.Length + 1)));
        buf.AddRange(ascii);
        buf.Add(0);
        return buf.ToArray();
    }

    public static async Task<object> HelperStartDuelBetweenAsync(HeadlessPlayer challenger, HeadlessPlayer opponent)
    {
        uint oppView = await RemoteHandleOfAsync(challenger, opponent.Handle);
        uint chalView = await RemoteHandleOfAsync(opponent, challenger.Handle);
        int oppStart = opponent.World.RpcSnapshot().Count;
        int chalStart = challenger.World.RpcSnapshot().Count;
        challenger.SendRpc($"50 {Le(oppView)}");
        await opponent.WaitUntilAsync(() => opponent.World.RpcSnapshot().Skip(oppStart)
            .Any(r => r.Bytes.Length >= 5 && r.Bytes[0] == 0x51 && BitConverter.ToUInt32(r.Bytes, 1) == chalView),
            $"{opponent.Handle} receives duel challenge from {challenger.Handle}", TimeSpan.FromSeconds(8));
        opponent.SendRpc(BuildDuelResponseRpc(chalView, accepts: true));
        await challenger.WaitUntilAsync(() => challenger.World.RpcSnapshot().Skip(chalStart)
            .Any(r => r.Bytes.Length >= 5 && r.Bytes[0] == 0x55 && BitConverter.ToUInt32(r.Bytes, 1) == oppView),
            $"{challenger.Handle} duel starts with {opponent.Handle}", TimeSpan.FromSeconds(8));
        await opponent.WaitUntilAsync(() => opponent.World.RpcSnapshot().Skip(oppStart)
            .Any(r => r.Bytes.Length >= 5 && r.Bytes[0] == 0x55 && BitConverter.ToUInt32(r.Bytes, 1) == chalView),
            $"{opponent.Handle} duel starts with {challenger.Handle}", TimeSpan.FromSeconds(8));
        return new { dueling = new[] { challenger.Handle, opponent.Handle } };
    }

    public static async Task<object> HelperStopDuelBetweenAsync(HeadlessPlayer challenger, HeadlessPlayer opponent)
    {
        uint oppView = await RemoteHandleOfAsync(challenger, opponent.Handle);
        uint chalView = await RemoteHandleOfAsync(opponent, challenger.Handle);
        int oppStart = opponent.World.RpcSnapshot().Count;
        int chalStart = challenger.World.RpcSnapshot().Count;
        challenger.SendRpc("50 00 00 00 00");
        await challenger.WaitUntilAsync(() => challenger.World.RpcSnapshot().Skip(chalStart)
            .Any(r => r.Bytes.Length >= 7 && r.Bytes[0] == 0x56 && BitConverter.ToUInt32(r.Bytes, 3) == oppView),
            $"{challenger.Handle} duel ends", TimeSpan.FromSeconds(8));
        await opponent.WaitUntilAsync(() => opponent.World.RpcSnapshot().Skip(oppStart)
            .Any(r => r.Bytes.Length >= 7 && r.Bytes[0] == 0x56 && BitConverter.ToUInt32(r.Bytes, 3) == chalView),
            $"{opponent.Handle} duel ends", TimeSpan.FromSeconds(8));
        return new { duelStopped = true };
    }

    private static async Task WaitForFactionInviteAnswerAsync(HeadlessPlayer inviter, int fromIndex, uint expectedStatus, string label)
    {
        await inviter.WaitUntilAsync(() => inviter.World.RpcSnapshot().Skip(fromIndex)
            .Any(r => r.Bytes.Length >= 8 && r.Bytes[0] == 0x6f && r.Bytes[1] == 1 && BitConverter.ToUInt32(r.Bytes, 4) == expectedStatus),
            label, TimeSpan.FromSeconds(8));
    }

    private static Task WaitForFreshViewUpdateAsync(HeadlessPlayer observer, int fromViewIndex, ushort viewId, string pattern, string label)
    {
        BytePattern parsed = BytePattern.Parse($"{viewId & 0xff:x2} {viewId >> 8:x2} {pattern}");
        return observer.WaitUntilAsync(() => observer.World.ViewSnapshot().Skip(fromViewIndex).Any(parsed.Occurs),
            label, TimeSpan.FromSeconds(8));
    }

    public static async Task ProveFactionInviteParityAsync(
        HeadlessPlayer csr, HeadlessPlayer friend, HeadlessPlayer other, HeadlessPlayer far, ThrowawayDatabase db, bool resetCrewAfter = false)
    {
        // 1. Wrong-alignment crew captain (QAFriend, Machine org=2 -> Zion faction org=1) refused with 0x0d000010 (5a00001c).
        int csrStart = csr.World.RpcSnapshot().Count;
        int friendInvBefore = friend.World.RpcSnapshot().Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x6e && r.Bytes[1] == 1);
        csr.SendRpc(BuildFactionInviteRpc(friend.Handle));
        await WaitForFactionInviteAnswerAsync(csr, csrStart, 0x0d000010u, "Wrong-alignment crew captain refused with 0x0d000010");
        Check.Equal(friendInvBefore, friend.World.RpcSnapshot().Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x6e && r.Bytes[1] == 1),
            "Wrong-alignment captain receives zero 6e 01 invite popups");
        Check.Equal(0L, await db.LongAsync($"SELECT faction_id FROM crews WHERE id={FactionInviteMachineCrewId}"),
            "Machine crew stays outside Zion faction");

        // 2. Non-captain Zion crew member (QAOther) refused with 0x0d000010 (5a00001c).
        csrStart = csr.World.RpcSnapshot().Count;
        int otherInvBefore = other.World.RpcSnapshot().Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x6e && r.Bytes[1] == 1);
        csr.SendRpc(BuildFactionInviteRpc(other.Handle));
        await WaitForFactionInviteAnswerAsync(csr, csrStart, 0x0d000010u, "Non-captain crew member refused with 0x0d000010");
        Check.Equal(otherInvBefore, other.World.RpcSnapshot().Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x6e && r.Bytes[1] == 1),
            "Non-captain crew member receives zero 6e 01 invite popups");

        // 3. Eligible same-alignment captain (QAFar) in combat (dueling QAFriend) refused with 0x0d000013 (5a000019).
        await HelperStartDuelBetweenAsync(far, friend);
        csrStart = csr.World.RpcSnapshot().Count;
        int farInvBefore = far.World.RpcSnapshot().Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x6e && r.Bytes[1] == 1);
        csr.SendRpc(BuildFactionInviteRpc(far.Handle));
        await WaitForFactionInviteAnswerAsync(csr, csrStart, 0x0d000013u, "In-combat captain refused with 0x0d000013");
        Check.Equal(farInvBefore, far.World.RpcSnapshot().Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x6e && r.Bytes[1] == 1),
            "In-combat captain receives zero 6e 01 invite popups");

        // 4. After duel ends, prove atomic DB alignment guard: invite QAFar while org=1, change org=2 before accept -> refused & crew stays unaffiliated.
        await HelperStopDuelBetweenAsync(far, friend);
        int farStart = far.World.RpcSnapshot().Count;
        csr.SendRpc(BuildFactionInviteRpc(far.Handle));
        await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(farStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x6e && r.Bytes[1] == 1),
            "QAFar receives 6e 01 faction invite before org race test", TimeSpan.FromSeconds(8));
        await db.ExecuteAsync($"UPDATE crews SET org=2 WHERE id={FactionInviteZionCrewId}");
        int farNoticeStart = far.World.RpcSnapshot().Count;
        far.SendRpc(BuildFactionReplyRpc(0, csr.Handle));
        await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(farNoticeStart)
            .Any(r => Encoding.ASCII.GetString(r.Bytes).Contains("That faction invitation is no longer valid.", StringComparison.Ordinal)),
            "Atomic DB guard refuses cross-alignment crew on accept", TimeSpan.FromSeconds(8));
        Check.Equal(0L, await db.LongAsync($"SELECT faction_id FROM crews WHERE id={FactionInviteZionCrewId}"),
            "QAZionCrew stays outside faction when org drifted to 2");
        await db.ExecuteAsync($"UPDATE crews SET org=1 WHERE id={FactionInviteZionCrewId}");

        // 5. Re-invite eligible same-alignment QAFar -> accepts -> live 7d on CSR + 7c on QAFar & QAOther + observer view FactionID updates on CSR + DB committed.
        var farViewOnCsr = await csr.WaitForViewNamedAsync(far.Handle);
        var otherViewOnCsr = await csr.WaitForViewNamedAsync(other.Handle);
        csrStart = csr.World.RpcSnapshot().Count;
        int csrViewStart = csr.World.ViewSnapshot().Count;
        farStart = far.World.RpcSnapshot().Count;
        int otherStart = other.World.RpcSnapshot().Count;
        csr.SendRpc(BuildFactionInviteRpc(far.Handle));
        await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(farStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x6e && r.Bytes[1] == 1),
            "QAFar receives 6e 01 faction invite", TimeSpan.FromSeconds(8));
        far.SendRpc(BuildFactionReplyRpc(0, csr.Handle));
        await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(csrStart)
            .Any(r => r.Bytes.Length >= 5 && r.Bytes[0] == 0x7d && BitConverter.ToUInt32(r.Bytes, 1) == FactionInviteZionCrewId),
            "CSR receives 7d live crew-added for QAZionCrew", TimeSpan.FromSeconds(8));
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, farViewOnCsr.ViewId, $"02 80 80 40 {Le(FactionInviteFactionId)}",
            "CSR view of QAFar carries new FactionID on join");
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, otherViewOnCsr.ViewId, $"02 80 80 40 {Le(FactionInviteFactionId)}",
            "CSR view of QAOther carries new FactionID on join");
        await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(farStart)
            .Any(r => r.Bytes.Length >= 10 && r.Bytes[0] == 0x7c && BitConverter.ToUInt32(r.Bytes, 5) == FactionInviteFactionId),
            "QAFar receives 7c faction info", TimeSpan.FromSeconds(8));
        await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(otherStart)
            .Any(r => r.Bytes.Length >= 10 && r.Bytes[0] == 0x7c && BitConverter.ToUInt32(r.Bytes, 5) == FactionInviteFactionId),
            "QAOther receives 7c faction info", TimeSpan.FromSeconds(8));
        Check.Equal((long)FactionInviteFactionId, await db.LongAsync($"SELECT faction_id FROM crews WHERE id={FactionInviteZionCrewId}"),
            "QAZionCrew committed to QARecruitFaction");

        // 6. Inviting QAFar again (already in faction) refused with 0x0d00000d (5a000018).
        csrStart = csr.World.RpcSnapshot().Count;
        csr.SendRpc(BuildFactionInviteRpc(far.Handle));
        await WaitForFactionInviteAnswerAsync(csr, csrStart, 0x0d00000du, "Already-in-faction captain refused with 0x0d00000d");

        // Optional probe cleanup: leave QAZionCrew out of faction so native QA starts clean, and verify observer FactionID clears to 0.
        if (resetCrewAfter)
        {
            int leaveStart = csr.World.RpcSnapshot().Count;
            csrViewStart = csr.World.ViewSnapshot().Count;
            far.SendRpc("71 01");
            await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(leaveStart)
                .Any(r => r.Bytes.Length >= 5 && r.Bytes[0] == 0x73 && BitConverter.ToUInt32(r.Bytes, 1) == FactionInviteZionCrewId),
                "Probe cleanup: QAZionCrew leaves faction", TimeSpan.FromSeconds(8));
            await WaitForFreshViewUpdateAsync(csr, csrViewStart, farViewOnCsr.ViewId, "02 80 80 40 00 00 00 00",
                "Probe cleanup: CSR view of QAFar clears FactionID");
            await WaitForFreshViewUpdateAsync(csr, csrViewStart, otherViewOnCsr.ViewId, "02 80 80 40 00 00 00 00",
                "Probe cleanup: CSR view of QAOther clears FactionID");
            Check.Equal(0L, await db.LongAsync($"SELECT faction_id FROM crews WHERE id={FactionInviteZionCrewId}"),
                "Probe cleanup left QAZionCrew unaffiliated");
        }
    }

    private static async Task RejoinZionCrewAsync(HeadlessPlayer csr, HeadlessPlayer far, ushort farViewId, ushort otherViewId)
    {
        int csrStart = csr.World.RpcSnapshot().Count;
        int csrViewStart = csr.World.ViewSnapshot().Count;
        int farStart = far.World.RpcSnapshot().Count;
        csr.SendRpc(BuildFactionInviteRpc(far.Handle));
        await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(farStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x6e && r.Bytes[1] == 1),
            "QAFar receives 6e 01 faction invite for rejoin", TimeSpan.FromSeconds(8));
        far.SendRpc(BuildFactionReplyRpc(0, csr.Handle));
        await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(csrStart)
            .Any(r => r.Bytes.Length >= 5 && r.Bytes[0] == 0x7d && BitConverter.ToUInt32(r.Bytes, 1) == FactionInviteZionCrewId),
            "CSR receives 7d live crew-added on rejoin", TimeSpan.FromSeconds(8));
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, farViewId, $"02 80 80 40 {Le(FactionInviteFactionId)}",
            "CSR view of QAFar carries new FactionID on rejoin");
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, otherViewId, $"02 80 80 40 {Le(FactionInviteFactionId)}",
            "CSR view of QAOther carries new FactionID on rejoin");
    }

    private static async Task FactionInviteParity(ScenarioContext context)
    {
        await context.Database.ExecuteAsync($"""
            DELETE FROM crew_members WHERE crew_id IN ({FactionInviteLeadCrewId},{FactionInviteMachineCrewId},{FactionInviteZionCrewId});
            DELETE FROM crews WHERE id IN ({FactionInviteLeadCrewId},{FactionInviteMachineCrewId},{FactionInviteZionCrewId});
            DELETE FROM factions WHERE id={FactionInviteFactionId};
            INSERT INTO factions (id,name,master_player_handle,money) VALUES ({FactionInviteFactionId},'{FactionInviteFactionName}','CSR_Recruit',0);
            INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
                ({FactionInviteLeadCrewId},'{FactionInviteLeadCrewName}','CSR_Recruit',0,1,{FactionInviteFactionId},1),
                ({FactionInviteMachineCrewId},'{FactionInviteMachineCrewName}','QAFriend',0,2,0,5),
                ({FactionInviteZionCrewId},'{FactionInviteZionCrewName}','QAFar',0,1,0,5);
            """);

        HeadlessPlayer[] players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("CSR_Recruit") { X = 17000, Y = 495, Z = 2300, Level = 20, Organization = 1, CrewId = (int)FactionInviteLeadCrewId, FactionId = (int)FactionInviteFactionId },
            new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Level = 20, Organization = 2, CrewId = (int)FactionInviteMachineCrewId, FactionId = 0 },
            new CharacterSeed("QAOther") { X = 17000, Y = 495, Z = 2420, Level = 20, Organization = 1, CrewId = (int)FactionInviteZionCrewId, FactionId = 0 },
            new CharacterSeed("QAFar") { X = 17120, Y = 495, Z = 2420, Level = 20, Organization = 1, CrewId = (int)FactionInviteZionCrewId, FactionId = 0 });

        await context.Database.ExecuteAsync($"""
            INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES
                ({FactionInviteLeadCrewId},{players[0].CharId},1,0,NOW()),
                ({FactionInviteMachineCrewId},{players[1].CharId},1,0,NOW()),
                ({FactionInviteZionCrewId},{players[2].CharId},0,0,NOW()),
                ({FactionInviteZionCrewId},{players[3].CharId},1,0,NOW());
            """);

        HeadlessPlayer csr = players[0], friend = players[1], other = players[2], far = players[3];
        await ProveFactionInviteParityAsync(csr, friend, other, far, context.Database);

        var farViewOnCsr = await csr.WaitForViewNamedAsync(far.Handle);
        var otherViewOnCsr = await csr.WaitForViewNamedAsync(other.Handle);
        var csrViewOnFriend = await friend.WaitForViewNamedAsync(csr.Handle);
        var farViewOnFriend = await friend.WaitForViewNamedAsync(far.Handle);

        // 7. Leave faction -> observers receive FactionID = 0 (02 80 80 40 00 00 00 00) for QAFar & QAOther.
        int csrStart = csr.World.RpcSnapshot().Count;
        int csrViewStart = csr.World.ViewSnapshot().Count;
        far.SendRpc("71 01");
        await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(csrStart)
            .Any(r => r.Bytes.Length >= 5 && r.Bytes[0] == 0x73 && BitConverter.ToUInt32(r.Bytes, 1) == FactionInviteZionCrewId),
            "CSR receives 73 when QAZionCrew leaves faction", TimeSpan.FromSeconds(8));
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, farViewOnCsr.ViewId, "02 80 80 40 00 00 00 00",
            "CSR view of QAFar clears FactionID on leave");
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, otherViewOnCsr.ViewId, "02 80 80 40 00 00 00 00",
            "CSR view of QAOther clears FactionID on leave");

        // 8. Re-join then kick/eject QAZionCrew -> observers receive FactionID = 0 for QAFar & QAOther.
        await RejoinZionCrewAsync(csr, far, farViewOnCsr.ViewId, otherViewOnCsr.ViewId);
        csrStart = csr.World.RpcSnapshot().Count;
        csrViewStart = csr.World.ViewSnapshot().Count;
        csr.SendRpc($"73 {Le(FactionInviteZionCrewId)}");
        await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(csrStart)
            .Any(r => r.Bytes.Length >= 5 && r.Bytes[0] == 0x73 && BitConverter.ToUInt32(r.Bytes, 1) == FactionInviteZionCrewId),
            "CSR receives 73 when ejecting QAZionCrew", TimeSpan.FromSeconds(8));
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, farViewOnCsr.ViewId, "02 80 80 40 00 00 00 00",
            "CSR view of QAFar clears FactionID on eject");
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, otherViewOnCsr.ViewId, "02 80 80 40 00 00 00 00",
            "CSR view of QAOther clears FactionID on eject");

        // 9. Re-join then disband faction -> observers receive FactionID = 0 for all faction members.
        await RejoinZionCrewAsync(csr, far, farViewOnCsr.ViewId, otherViewOnCsr.ViewId);
        csrStart = csr.World.RpcSnapshot().Count;
        csrViewStart = csr.World.ViewSnapshot().Count;
        int friendViewStart = friend.World.ViewSnapshot().Count;
        csr.SendRpc("77 01");
        await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(csrStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x77 && r.Bytes[1] == 1),
            "CSR receives 77 01 on faction disband", TimeSpan.FromSeconds(8));
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, farViewOnCsr.ViewId, "02 80 80 40 00 00 00 00",
            "CSR view of QAFar clears FactionID on disband");
        await WaitForFreshViewUpdateAsync(csr, csrViewStart, otherViewOnCsr.ViewId, "02 80 80 40 00 00 00 00",
            "CSR view of QAOther clears FactionID on disband");
        await WaitForFreshViewUpdateAsync(friend, friendViewStart, csrViewOnFriend.ViewId, "02 80 80 40 00 00 00 00",
            "QAFriend view of CSR clears FactionID on disband");
        await WaitForFreshViewUpdateAsync(friend, friendViewStart, farViewOnFriend.ViewId, "02 80 80 40 00 00 00 00",
            "QAFriend view of QAFar clears FactionID on disband");
    }
}
