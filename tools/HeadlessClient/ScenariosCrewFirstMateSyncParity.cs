using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int FmSyncOwnerX = 16900;
    public const int FmSyncFriendX = 17120;
    public const int FmSyncOtherX = 17000;
    public const int FmSyncY = 495;
    public const int FmSyncZ = 6400;
    public const int FmSyncOtherZ = 6560;
    public const int FmSyncCrewId = 9761;
    public const string FmSyncCrewName = "QAFMCrew";

    public static async Task<object> HelperAppointFirstMateAndLeaveAsync(HeadlessPlayer actor, uint successorCharId)
    {
        actor.SkipReceived();
        actor.SendRpc($"80 87 {Le(successorCharId)}");
        await actor.WaitForRpcAsync($"80 87 {Le(successorCharId)}");
        actor.SendRpc("71 02");
        return new { actor = actor.Handle, appointedFirstMate = successorCharId, leftCrew = true };
    }

    public static async Task<object> HelperAcceptCrewInviteAsync(HeadlessPlayer actor, string inviterHandle)
    {
        actor.SkipReceived();
        actor.SendRpc(InviteAnswer(Crew, 0, inviterHandle));
        var crewInfo = await actor.WaitForRpcAsync($"80 86 {Le(actor.CharId)} {Le((uint)FmSyncCrewId)}");
        uint firstMateId = BitConverter.ToUInt32(crewInfo.Bytes, 17);
        return new { actor = actor.Handle, rejoinedCrew = FmSyncCrewId, firstMateId };
    }

    public static async Task ProveCrewFirstMateSyncParityAsync(
        HeadlessPlayer csr, HeadlessPlayer friend, HeadlessPlayer other, ThrowawayDatabase db)
    {
        const string clearFirstMate = "80 87 00 00 00 00";

        // 1. Make Captain (75 02) on the First Mate must broadcast 80 87 00 00 00 00 BEFORE 75 02 <friend>
        //    so client.dll clears CrewManager.firstMateCharId (0x629e9cd4) before ViewCrew::OnLeaderChanged stamps " - C".
        csr.SkipReceived();
        friend.SkipReceived();
        other.SkipReceived();
        csr.SendRpc($"75 02 {Le(friend.CharId)}");
        foreach (HeadlessPlayer viewer in new[] { csr, friend, other })
        {
            await viewer.WaitForRpcAsync(clearFirstMate);
            await viewer.WaitForRpcAsync($"75 02 {Le(friend.CharId)}");
        }
        Check.Equal(friend.Handle, await db.ScalarAsync($"SELECT master_player_handle FROM crews WHERE id={FmSyncCrewId}"),
            "QAFriend persisted as captain after Make Captain");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM crew_members WHERE crew_id={FmSyncCrewId} AND is_first_mate=1"),
            "No First Mate remains in DB after promoting First Mate to Captain");

        // 2. Captain Leave Crew (71 02) promoting First Mate CSR back to Captain must send 72 02, then 80 87 00 00 00 00,
        //    then 75 02 <csr> to every remaining crew member.
        csr.SkipReceived();
        other.SkipReceived();
        await HelperAppointFirstMateAndLeaveAsync(friend, csr.CharId);
        foreach (HeadlessPlayer viewer in new[] { csr, other })
        {
            await viewer.WaitForRpcAsync($"80 87 {Le(csr.CharId)}");
            await viewer.WaitForRpcAsync($"72 02 {Le(friend.CharId)}");
            await viewer.WaitForRpcAsync(clearFirstMate);
            await viewer.WaitForRpcAsync($"75 02 {Le(csr.CharId)}");
        }
        Check.Equal(csr.Handle, await db.ScalarAsync($"SELECT master_player_handle FROM crews WHERE id={FmSyncCrewId}"),
            "CSR restored as captain after QAFriend leaves crew");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM crew_members WHERE crew_id={FmSyncCrewId} AND is_first_mate=1"),
            "No First Mate remains in DB after Captain Leave Crew promotes First Mate");

        // 3. Remove Crew Member (72 02) on the First Mate must send 80 87 00 00 00 00 to remaining crew (not the removed member),
        //    so re-inviting them in the same session does not resurrect a ghost " - FM" tag.
        csr.SkipReceived();
        other.SkipReceived();
        csr.SendRpc($"80 87 {Le(other.CharId)}");
        await csr.WaitForRpcAsync($"80 87 {Le(other.CharId)}");
        await other.WaitForRpcAsync($"80 87 {Le(other.CharId)}");

        int other8087BeforeRemove = other.Received("80 87").Count;
        csr.SkipReceived();
        other.SkipReceived();
        csr.SendRpc($"72 02 {Le(other.CharId)}");
        await csr.WaitForRpcAsync($"72 02 {Le(other.CharId)}");
        await csr.WaitForRpcAsync(clearFirstMate);
        await other.WaitForRpcAsync($"72 02 {Le(other.CharId)}");
        await Task.Delay(150);
        Check.Equal(other8087BeforeRemove, other.Received("80 87").Count,
            "Removed First Mate does not receive redundant 80 87 after 72 02 clears their CrewManager");

        // Re-invite QAOther and confirm clean non-FM admission.
        csr.SkipReceived();
        other.SkipReceived();
        csr.SendRpc(GroupInvite(Crew, other.Handle, ""));
        await other.WaitForRpcAsync("80 88 07 00");
        await HelperAcceptCrewInviteAsync(other, csr.Handle);
        await csr.WaitForRpcAsync("70 02");
        Check.Equal(0L, await db.LongAsync($"SELECT is_first_mate FROM crew_members WHERE crew_id={FmSyncCrewId} AND char_id={other.CharId}"),
            "Re-invited former First Mate is a plain crew member in DB");

        // 4. First Mate Leave Crew (71 02) while Captain stays must send 72 02 <other> then 80 87 00 00 00 00 to Captain.
        csr.SkipReceived();
        other.SkipReceived();
        csr.SendRpc($"80 87 {Le(other.CharId)}");
        await csr.WaitForRpcAsync($"80 87 {Le(other.CharId)}");
        await other.WaitForRpcAsync($"80 87 {Le(other.CharId)}");

        csr.SkipReceived();
        await HelperLeaveCrewAsync(other);
        await csr.WaitForRpcAsync($"72 02 {Le(other.CharId)}");
        await csr.WaitForRpcAsync(clearFirstMate);
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM crew_members WHERE crew_id={FmSyncCrewId} AND char_id={csr.CharId} AND is_captain=1 AND is_first_mate=0"),
            "Only Captain CSR remains in crew with is_first_mate=0");
    }

    private static async Task CrewFirstMateSyncParity(ScenarioContext context)
    {
        var db = context.Database;
        await db.ExecuteAsync($"""
            INSERT INTO crews(id,crew_name,master_player_handle,money,org,faction_id,faction_rank)
            VALUES ({FmSyncCrewId},'{FmSyncCrewName}','FmSyncCsr',200,1,0,0);
            """);

        var csr = await context.AddPlayerAsync(new CharacterSeed("FmSyncCsr")
        {
            X = FmSyncOwnerX, Y = FmSyncY, Z = FmSyncZ,
            CrewId = FmSyncCrewId, FactionId = 0, Info = 1000, ZionReputation = 100
        });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = FmSyncFriendX, Y = FmSyncY, Z = FmSyncZ,
            CrewId = FmSyncCrewId, FactionId = 0, Info = 500, ZionReputation = 100
        });
        var other = await context.AddPlayerAsync(new CharacterSeed("QAOther")
        {
            X = FmSyncOtherX, Y = FmSyncY, Z = FmSyncOtherZ,
            CrewId = FmSyncCrewId, FactionId = 0, Info = 500, ZionReputation = 100
        });
        await db.ExecuteAsync($"""
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
            VALUES ({FmSyncCrewId},{csr.CharId},1,0,NOW()),
                   ({FmSyncCrewId},{friend.CharId},0,1,NOW()),
                   ({FmSyncCrewId},{other.CharId},0,0,NOW());
            """);

        await friend.EnterWorldAsync();
        await other.EnterWorldAsync();
        await csr.EnterWorldAsync();
        await ProveCrewFirstMateSyncParityAsync(csr, friend, other, db);
    }
}
