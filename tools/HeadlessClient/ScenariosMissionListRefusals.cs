using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static void CheckListRefusal(RpcRecord header, uint expectedStatus, ushort expectedTxn, byte expectedPreview, byte expectedOrg)
    {
        Check.Equal(24, header.Bytes.Length, "Stock 80 95 refusal header is 24 bytes");
        Check.Equal((byte)0x80, header.Bytes[0], "80 95 header byte 0");
        Check.Equal((byte)0x95, header.Bytes[1], "80 95 header byte 1");
        Check.Equal(expectedStatus, BitConverter.ToUInt32(header.Bytes, 2), $"80 95 refusal status 0x{expectedStatus:x8}");
        Check.Equal(expectedTxn, BitConverter.ToUInt16(header.Bytes, 6), "80 95 refusal txn echoed");
        Check.Equal((ushort)0, BitConverter.ToUInt16(header.Bytes, 8), "80 95 refusal count is 0");
        Check.Equal(expectedPreview, header.Bytes[10], "80 95 refusal previewType");
        Check.Equal(expectedOrg, header.Bytes[11], "80 95 refusal org");
    }

    /// <summary>
    /// Proves all stock 7.6005 80 95 mission list refusals and stale 80 9b -> 80 9c status=1 failure end-to-end:
    /// wrong district (0x0d000035), dueling (0x0d00003c), pending team invite (0x0d00003b), not team leader
    /// (0x0d000039), busy on active mission (0x0d000034 for leader, teammate HUD, and neighbourhood contact),
    /// and stale 80 9b accept refused with 80 9c status=1.
    /// </summary>
    private static async Task MissionListRefusalsScenario(ScenarioContext context)
    {
        // Spawn Slums actors near The Chessman (76015, 487, 15845) so we test both org and neighbourhood contacts.
        var slumsPlayers = await context.AddPlayersInWorldAsync(
            new CharacterSeed("RefusalLeader") { Level = 50, Organization = 1, X = 76015, Y = 487, Z = 15845 },
            new CharacterSeed("RefusalMember") { Level = 50, Organization = 1, X = 76065, Y = 487, Z = 15845 },
            new CharacterSeed("RefusalDuelist") { Level = 50, Organization = 1, X = 75965, Y = 487, Z = 15845 });
        HeadlessPlayer leader = slumsPlayers[0], member = slumsPlayers[1], duelist = slumsPlayers[2];
        HeadlessPlayer dtPlayer = (await context.AddPlayersInWorldAsync(
            new CharacterSeed("RefusalDt") { Level = 50, Organization = 1, District = "dt", DistrictId = 2, X = -146195, Y = -54, Z = 50682 }))[0];

        // 1. Wrong district (0x0d000035): Downtown player calling Tyndall (Slums missions only).
        dtPlayer.SkipReceived();
        dtPlayer.SendRpc("80 94 05 00 01");
        CheckListRefusal(await dtPlayer.WaitForRpcAsync("80 95"), MissionListRefusals.NoMissionsInDistrict, 5, 0, 1);
        await Task.Delay(300);
        Check.Equal(0, dtPlayer.Received("80 96").Count, "Wrong-district refusal sends no 80 96 entries");
        Check.Equal(0, dtPlayer.Received("80 97").Count, "Wrong-district refusal sends no 80 97 end");

        // 2. Dueling (0x0d00003c): both duelists are unteamed so /duel succeeds; both are refused by Tyndall.
        ViewCreation duelistForLeader = await leader.WaitForViewNamedAsync(duelist.Handle);
        ViewCreation leaderForDuelist = await duelist.WaitForViewNamedAsync(leader.Handle);
        leader.SendRpc($"50 {HandleOf(duelistForLeader)}");
        await duelist.WaitForRpcAsync("51");
        duelist.SendRpc($"52 {HandleOf(leaderForDuelist)} 01 00");
        await leader.WaitForRpcAsync("55");
        await duelist.WaitForRpcAsync("55");

        leader.SkipReceived();
        leader.SendRpc("80 94 07 00 01");
        CheckListRefusal(await leader.WaitForRpcAsync("80 95"), MissionListRefusals.Dueling, 7, 0, 1);

        duelist.SkipReceived();
        duelist.SendRpc("80 94 08 00 01");
        CheckListRefusal(await duelist.WaitForRpcAsync("80 95"), MissionListRefusals.Dueling, 8, 0, 1);

        // Stop the duel.
        leader.SendRpc("50 00 00 00 00");
        await leader.WaitForRpcAsync("56");
        await duelist.WaitForRpcAsync("56");

        // 3. Pending team invite (0x0d00003b): leader invites member; before answering, member calls Tyndall.
        leader.SendRpc(GroupInvite(Team, member.Handle, ""));
        await member.WaitForRpcAsync("80 8f 0c 00");
        member.SkipReceived();
        member.SendRpc("80 94 09 00 01");
        CheckListRefusal(await member.WaitForRpcAsync("80 95"), MissionListRefusals.PendingTeamInvite, 9, 0, 1);

        // 4. Not team leader (0x0d000039): member accepts invite, then calls Tyndall as a non-leader.
        member.SendRpc(InviteAnswer(Team, 0, leader.Handle));
        await member.WaitForRpcAsync("80 8e");
        member.SkipReceived();
        member.SendRpc("80 94 0a 00 01");
        CheckListRefusal(await member.WaitForRpcAsync("80 95"), MissionListRefusals.NotTeamLeader, 10, 0, 1);

        // 5. Busy (0x0d000034): leader accepts a mission; leader, teammate HUD, and neighbourhood contact all get 0x0d000034.
        leader.SkipReceived();
        leader.SendRpc("80 94 0b 00 01");
        RpcRecord okHeader = await leader.WaitForRpcAsync("80 95");
        Check.Equal(0u, BitConverter.ToUInt32(okHeader.Bytes, 2), "Idle leader receives normal status=0 mission list");
        await leader.WaitForRpcAsync("80 97 0b 00");
        leader.SendRpc("80 98 0c 00 00 00 01 02 00");
        await leader.WaitForRpcAsync("80 99");
        int memberStart = member.World.RpcSnapshot().Count;
        leader.SendRpc("80 9b 0d 00 01");
        await leader.WaitForRpcAsync("80 9c 00 00 00 00");
        await leader.WaitForRpcAsync("80 9e 00");
        await TeamHelperMissionFixture.SinceAsync(member, memberStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0x9c), "teammate HUD 80 9c");

        leader.SkipReceived();
        leader.SendRpc("80 94 0e 00 01");
        CheckListRefusal(await leader.WaitForRpcAsync("80 95"), MissionListRefusals.Busy, 14, 0, 1);

        // Teammate viewing the leader's mission via Team HUD also gets Busy (0x0d000034, bypassing client.dll's idle-state gate).
        member.SkipReceived();
        member.SendRpc("80 94 0f 00 01");
        CheckListRefusal(await member.WaitForRpcAsync("80 95"), MissionListRefusals.Busy, 15, 0, 1);

        // Neighbourhood contact (The Chessman) while busy: previewType=1, org=0, txn=0, status=0x0d000034.
        ViewCreation chessman = null!;
        await leader.WaitUntilAsync(() =>
        {
            chessman = leader.ViewsOfGoid(6520).FirstOrDefault(v =>
                v.Attributes.TryGetValue("ContactName", out byte[]? n) && WireFormat.ZeroTerminated(n) == "The Chessman")!;
            return chessman != null;
        }, "The Chessman view", TimeSpan.FromSeconds(10));
        leader.SkipReceived();
        leader.SendRpc($"80 c7 {Le(chessman.ViewId)} {chessman.SpawnId:x2} 00 02 00");
        RpcRecord hoodBusy = await leader.WaitForRpcAsync("80 95");
        CheckListRefusal(hoodBusy, MissionListRefusals.Busy, 0, 1, 0);
        Check.Equal(7u, BitConverter.ToUInt32(hoodBusy.Bytes, 12), "Neighbourhood refusal names The Chessman (id 7)");

        // 6. Stale 80 9b accept: duelist opens Tyndall's list & selects mission 0, disbands its solo team,
        // receives a pending team invite from leader, then sends stale 80 9b -> 80 9c status=1 ("Mission could not start.").
        duelist.SkipReceived();
        duelist.SendRpc("80 94 10 00 01");
        await duelist.WaitForRpcAsync("80 97 10 00");
        duelist.SendRpc("80 98 11 00 00 00 01 02 00");
        await duelist.WaitForRpcAsync("80 99");
        duelist.SendRpc("77 03");
        await duelist.WaitForRpcAsync("77 03");
        leader.SendRpc(GroupInvite(Team, duelist.Handle, ""));
        await duelist.WaitForRpcAsync("80 8f 0c 00");

        duelist.SkipReceived();
        duelist.SendRpc("80 9b 12 00 01");
        RpcRecord acceptFail = await duelist.WaitForRpcAsync("80 9c");
        Check.Equal(MissionListRefusals.AcceptFailedStatus, BitConverter.ToUInt32(acceptFail.Bytes, 2),
            "Stale 80 9b with pending team invite replies 80 9c status=1");
        Check.Equal((ushort)18, BitConverter.ToUInt16(acceptFail.Bytes, 6), "80 9c failure echoes txn");
        Check.Equal(0L, await context.Database.LongAsync(
            $"SELECT COUNT(*) FROM char_active_missions WHERE charId={duelist.CharId} AND payload IS NOT NULL"),
            "Refused accept creates no mission checkpoint");

        // Aborting restores normal mission list access for the leader.
        leader.SendRpc("80 a6");
        await leader.WaitForRpcAsync("80 a2 08");
        leader.SkipReceived();
        leader.SendRpc("80 94 13 00 01");
        RpcRecord afterAbort = await leader.WaitForRpcAsync("80 95");
        Check.Equal(0u, BitConverter.ToUInt32(afterAbort.Bytes, 2), "Aborting clears busy refusal");
        await leader.WaitForRpcAsync("80 97 13 00");

        Check.Equal(0, leader.World.Problems.Count + member.World.Problems.Count +
                       duelist.World.Problems.Count + dtPlayer.World.Problems.Count,
            "No wire errors across mission list refusals");
    }
}
