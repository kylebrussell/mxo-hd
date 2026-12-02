using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const string CrewRepParityName = "QARepCrew";
    private const uint CrewFullStatus = 0x0d00001du;
    private const uint CrewTargetInsufficientRepStatus = 0x0d000028u;
    private const uint CrewCreateInvalidOrgStatus = 0x0d000046u;
    private const uint CrewCreateInsufficientRepStatus = 0x1800000bu;
    private const uint CrewRepFillerCharBase = 6370;

    public static string CrewRepCapacityParitySeedSql(uint csrCharId, string friendHandle, string otherHandle, string farHandle) => $"""
        DELETE FROM crew_members WHERE char_id IN ({csrCharId},{string.Join(",", Enumerable.Range(0, 10).Select(i => CrewRepFillerCharBase + (uint)i))})
            OR char_id IN (SELECT charId FROM characters WHERE handle IN ('{friendHandle}','{otherHandle}','{farHandle}'));
        DELETE FROM crews WHERE crew_name='{CrewRepParityName}';
        DELETE FROM characters WHERE charId BETWEEN {CrewRepFillerCharBase} AND {CrewRepFillerCharBase + 9};
        UPDATE characters SET alignment=1,crewId=0,factionId=0,repZion=100,repMachine=0,repMero=0 WHERE charId={csrCharId};
        UPDATE characters SET alignment=2,crewId=0,factionId=0,repZion=15,repMachine=100,repMero=0 WHERE handle='{friendHandle}';
        UPDATE characters SET alignment=1,crewId=0,factionId=0,repZion=16,repMachine=0,repMero=0 WHERE handle='{otherHandle}';
        UPDATE characters SET alignment=1,crewId=0,factionId=0,repZion=100,repMachine=0,repMero=0 WHERE handle='{farHandle}';
        """;

    private static Task WaitForCrewCreateAnswerAsync(HeadlessPlayer founder, int fromIndex, uint expectedStatus, string label)
    {
        return founder.WaitUntilAsync(() => founder.World.RpcSnapshot().Skip(fromIndex)
            .Any(r => r.Bytes.Length >= 13 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x85 && BitConverter.ToUInt32(r.Bytes, 9) == expectedStatus),
            label, TimeSpan.FromSeconds(8));
    }

    private static Task WaitForCrewInviteAnswerAsync(HeadlessPlayer inviter, int fromIndex, uint expectedStatus, string label)
    {
        return inviter.WaitUntilAsync(() => inviter.World.RpcSnapshot().Skip(fromIndex)
            .Any(r => r.Bytes.Length >= 8 && r.Bytes[0] == 0x6f && r.Bytes[1] == 2 && BitConverter.ToUInt32(r.Bytes, 4) == expectedStatus),
            label, TimeSpan.FromSeconds(8));
    }

    private static int CountCrewInvitesSince(HeadlessPlayer target, int fromIndex) =>
        target.World.RpcSnapshot().Skip(fromIndex)
            .Count(r => r.Bytes.Length >= 4 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x88);

    public static async Task<object> HelperAcceptCrewInviteForRepParityAsync(HeadlessPlayer invitee, string inviterHandle)
    {
        int start = invitee.World.RpcSnapshot().Count;
        invitee.SendRpc(InviteAnswer(Crew, 0, inviterHandle));
        await invitee.WaitUntilAsync(() => invitee.World.RpcSnapshot().Skip(start)
            .Any(r => r.Bytes.Length >= 10 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x86),
            $"{invitee.Handle} receives 80 86 crew roster after accepting invite from {inviterHandle}", TimeSpan.FromSeconds(8));
        return new { invitee = invitee.Handle, acceptedFrom = inviterHandle };
    }

    public static async Task ProveCrewRepCapacityParityAsync(
        HeadlessPlayer csr, HeadlessPlayer friend, HeadlessPlayer other, HeadlessPlayer far, ThrowawayDatabase db, bool resetAfter = false)
    {
        // 1. Crew Create (80 84) with invalid org (0) -> 80 85 status 0x0d000046 (2e000077), zero 80 88 on target.
        int csrMark = csr.World.RpcSnapshot().Count;
        int otherMark = other.World.RpcSnapshot().Count;
        csr.SendRpc(CrewCreate(CrewRepParityName, other.Handle, 0));
        await WaitForCrewCreateAnswerAsync(csr, csrMark, CrewCreateInvalidOrgStatus,
            "Invalid org (0) refused with 80 85 0x0d000046");
        Check.Equal(0, CountCrewInvitesSince(other, otherMark), "No 80 88 sent on invalid org");

        // 2. Crew Create (80 84) where founder lacks rep for Machine org (repMachine=0 < 16) -> 80 85 status 0x1800000b (2e000072).
        csrMark = csr.World.RpcSnapshot().Count;
        int friendMark = friend.World.RpcSnapshot().Count;
        csr.SendRpc(CrewCreate(CrewRepParityName, friend.Handle, 2));
        await WaitForCrewCreateAnswerAsync(csr, csrMark, CrewCreateInsufficientRepStatus,
            "Founder lacking Machine rep refused with 80 85 0x1800000b");
        Check.Equal(0, CountCrewInvitesSince(friend, friendMark), "No 80 88 sent when founder lacks org rep");

        // 3. Crew Create (80 84) where target lacks rep for Zion org (QAFriend repZion=15 < 16) -> 80 85 status 0x0d000028 (c60027a5).
        csrMark = csr.World.RpcSnapshot().Count;
        friendMark = friend.World.RpcSnapshot().Count;
        csr.SendRpc(CrewCreate(CrewRepParityName, friend.Handle, 1));
        await WaitForCrewCreateAnswerAsync(csr, csrMark, CrewTargetInsufficientRepStatus,
            "Target below Zion rep 16 refused with 80 85 0x0d000028");
        Check.Equal(0, CountCrewInvitesSince(friend, friendMark), "No 80 88 sent when target lacks org rep");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM crews WHERE crew_name='{CrewRepParityName}' AND deleted_at IS NULL"),
            "No crew created when target lacks org rep");

        // 4. Crew Create (80 84) at exact threshold (QAOther repZion=16 >= 16) -> succeeds!
        csrMark = csr.World.RpcSnapshot().Count;
        otherMark = other.World.RpcSnapshot().Count;
        csr.SendRpc(CrewCreate(CrewRepParityName, other.Handle, 1));
        await other.WaitUntilAsync(() => CountCrewInvitesSince(other, otherMark) >= 1,
            "QAOther (repZion=16) receives 80 88 crew creation invite", TimeSpan.FromSeconds(8));
        other.SendRpc(InviteAnswer(Crew, 0, csr.Handle));
        await WaitForCrewCreateAnswerAsync(csr, csrMark, 0u, "Crew creation succeeds at exact threshold repZion=16");
        uint crewId = checked((uint)await db.LongAsync($"SELECT id FROM crews WHERE crew_name='{CrewRepParityName}' AND deleted_at IS NULL"));
        await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(otherMark)
            .Any(r => r.Bytes.Length >= 10 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x86 && BitConverter.ToUInt32(r.Bytes, 6) == crewId),
            "QAOther receives 80 86 crew roster", TimeSpan.FromSeconds(8));
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM crew_members WHERE crew_id={crewId}"), "Crew starts with 2 members");

        // 5. Crew Invite (6e 02) where target lacks rep for Zion org (QAFriend repZion=15 < 16) -> 6f 02 status 0x0d000028 (c60027a4).
        csrMark = csr.World.RpcSnapshot().Count;
        friendMark = friend.World.RpcSnapshot().Count;
        csr.SendRpc(GroupInvite(Crew, friend.Handle, CrewRepParityName));
        await WaitForCrewInviteAnswerAsync(csr, csrMark, CrewTargetInsufficientRepStatus,
            "Crew invite to target below Zion rep 16 refused with 6f 02 0x0d000028");
        Check.Equal(0, CountCrewInvitesSince(friend, friendMark), "No 80 88 sent on low-rep crew invite");

        // 6. Crew Invite (6e 02) to eligible target (QAFar repZion=100 >= 16) -> succeeds!
        csrMark = csr.World.RpcSnapshot().Count;
        int farMark = far.World.RpcSnapshot().Count;
        csr.SendRpc(GroupInvite(Crew, far.Handle, CrewRepParityName));
        await far.WaitUntilAsync(() => CountCrewInvitesSince(far, farMark) >= 1,
            "QAFar (repZion=100) receives 80 88 crew invite", TimeSpan.FromSeconds(8));
        far.SendRpc(InviteAnswer(Crew, 0, csr.Handle));
        await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(farMark)
            .Any(r => r.Bytes.Length >= 10 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x86 && BitConverter.ToUInt32(r.Bytes, 6) == crewId),
            "QAFar joins crew and receives 80 86 roster", TimeSpan.FromSeconds(8));
        await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(csrMark)
            .Any(r => r.Bytes.Length >= 6 && r.Bytes[0] == 0x70 && r.Bytes[1] == 2 && BitConverter.ToUInt32(r.Bytes, 2) == far.CharId),
            "CSR sees 70 02 QAFar joined", TimeSpan.FromSeconds(8));
        Check.Equal(3L, await db.LongAsync($"SELECT COUNT(*) FROM crew_members WHERE crew_id={crewId}"), "Crew now has 3 members");

        // 7. Crew Capacity cap (MaxCrewMembers = 12 per client.dll 0x6208ea3d & 0x62633be3):
        //    Have QAFar leave so QAFar is an eligible unaffiliated target, then fill the crew to 12 members (2 online + 10 offline).
        csrMark = csr.World.RpcSnapshot().Count;
        far.SendRpc("71 02");
        await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(csrMark)
            .Any(r => r.Bytes.Length >= 6 && r.Bytes[0] == 0x72 && r.Bytes[1] == 2 && BitConverter.ToUInt32(r.Bytes, 2) == far.CharId),
            "QAFar leaves crew cleanly before capacity check", TimeSpan.FromSeconds(8));

        string fillerSql = string.Join("\n", Enumerable.Range(0, 10).Select(i => $"""
            INSERT INTO characters (charId,userId,worldId,status,handle,alignment,repZion,crewId,factionId,is_online,created)
                VALUES ({CrewRepFillerCharBase + (uint)i},0,1,0,'QACrewFill{i}',1,100,{crewId},0,0,NOW());
            INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
                VALUES ({crewId},{CrewRepFillerCharBase + (uint)i},0,0,NOW());
            """));
        await db.ExecuteAsync(fillerSql);
        Check.Equal(12L, await db.LongAsync($"SELECT COUNT(*) FROM crew_members WHERE crew_id={crewId}"), "Crew is at max capacity (12)");

        // 7a. Invite (6e 02) at 12 members refused with 6f 02 0x0d00001d (CrewFull), zero 80 88 sent to QAFar.
        csrMark = csr.World.RpcSnapshot().Count;
        farMark = far.World.RpcSnapshot().Count;
        csr.SendRpc(GroupInvite(Crew, far.Handle, CrewRepParityName));
        await WaitForCrewInviteAnswerAsync(csr, csrMark, CrewFullStatus,
            "Full 12-member crew invite refused with 6f 02 0x0d00001d");
        Check.Equal(0, CountCrewInvitesSince(far, farMark), "No 80 88 sent when crew is full");

        // 7b. Atomic accept race: drop to 11 members, send invite (80 88 arrives), refill to 12 BEFORE QAFar accepts -> AdmitCrewMember refuses with 0x0d00001d!
        uint tenthFiller = CrewRepFillerCharBase + 9;
        await db.ExecuteAsync($"DELETE FROM crew_members WHERE crew_id={crewId} AND char_id={tenthFiller};");
        farMark = far.World.RpcSnapshot().Count;
        csrMark = csr.World.RpcSnapshot().Count;
        csr.SendRpc(GroupInvite(Crew, far.Handle, CrewRepParityName));
        await far.WaitUntilAsync(() => CountCrewInvitesSince(far, farMark) >= 1,
            "QAFar receives 80 88 while crew has 11 members", TimeSpan.FromSeconds(8));
        await db.ExecuteAsync($"INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES ({crewId},{tenthFiller},0,0,NOW());");
        far.SendRpc(InviteAnswer(Crew, 0, csr.Handle));
        await WaitForCrewInviteAnswerAsync(csr, csrMark, CrewFullStatus,
            "Concurrent 13th accept refused atomically with 6f 02 0x0d00001d");
        Check.Equal(0L, await db.LongAsync($"SELECT crewId FROM characters WHERE charId={far.CharId}"),
            "QAFar remains unaffiliated after full-crew race refusal");
        Check.Equal(12L, await db.LongAsync($"SELECT COUNT(*) FROM crew_members WHERE crew_id={crewId}"),
            "Crew stays capped at 12 members");

        if (resetAfter)
        {
            // Disband via RPC so live helpers' in-memory CrewID is cleared cleanly before CSR connects.
            otherMark = other.World.RpcSnapshot().Count;
            csr.SendRpc("77 02");
            await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(otherMark)
                .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x77 && r.Bytes[1] == 2),
                "QAOther receives 77 02 during bootstrap cleanup", TimeSpan.FromSeconds(8));
            await db.ExecuteAsync($"""
                DELETE FROM crew_members WHERE crew_id={crewId};
                DELETE FROM crews WHERE id={crewId};
                DELETE FROM characters WHERE charId BETWEEN {CrewRepFillerCharBase} AND {CrewRepFillerCharBase + 9};
                """);
        }
    }

    private static async Task CrewRepCapacityParity(ScenarioContext context)
    {
        HeadlessPlayer[] players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("CSR_Tester") { X = 17000, Y = 495, Z = 2300, Level = 20, Organization = 1, ZionReputation = 100 },
            new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Level = 20, Organization = 2, ZionReputation = 15, MachineReputation = 100 },
            new CharacterSeed("QAOther") { X = 17000, Y = 495, Z = 2420, Level = 20, Organization = 1, ZionReputation = 16 },
            new CharacterSeed("QAFar") { X = 17120, Y = 495, Z = 2420, Level = 20, Organization = 1, ZionReputation = 100 });

        await ProveCrewRepCapacityParityAsync(players[0], players[1], players[2], players[3], context.Database);
    }
}
