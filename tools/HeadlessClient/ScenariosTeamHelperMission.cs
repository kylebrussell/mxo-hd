namespace HeadlessClient;

public static class TeamHelperMissionFixture
{
    public const int Mission = 399913, Dossier = 6799;
    public const string Title = "Team Helper Fixture", Courier = "Team Courier", Receiver = "Team Receiver";

    /// <summary>Flood's fixture list holds only this mission, so index 0 is it on every acceptance.</summary>
    public static async Task AcceptAsync(HeadlessPlayer holder)
    {
        holder.SendRpc("80 94 05 00 03");
        await holder.WaitForTextAsync(Title);
        await holder.WaitForRpcAsync("80 97 05 00");
        holder.SendRpc("80 98 06 00 00 00 01 02 00");
        await holder.WaitForRpcAsync("80 99");
        holder.SendRpc("80 9b 07 00 01");
        await holder.WaitForRpcAsync("80 9c");
    }

    public static bool Row(RpcRecord r, byte goal, byte state) =>
        r.Bytes.Length > 5 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xa0 && r.Bytes[2] == goal && r.Bytes[3] == 6 && r.Bytes[4] == 0 && r.Bytes[5] == state;
    public static bool Is(RpcRecord r, byte a, byte b) => r.Bytes.Length >= 2 && r.Bytes[0] == a && r.Bytes[1] == b;

    public static async Task<RpcRecord> SinceAsync(HeadlessPlayer player, int start, Func<RpcRecord, bool> match, string what, TimeSpan? timeout = null)
    {
        RpcRecord? found = null;
        await player.WaitUntilAsync(() => (found = player.World.RpcSnapshot().Skip(start).FirstOrDefault(match)) != null,
            what, timeout ?? TimeSpan.FromSeconds(15));
        return found!;
    }
    public static int Count(HeadlessPlayer player, int start, Func<RpcRecord, bool> match) =>
        player.World.RpcSnapshot().Skip(start).Count(match);
}

public static partial class Scenarios
{
    /// <summary>The leader's mission appears on a teammate's HUD whether the teammate joins after or before acceptance.
    /// The teammate's Get on the leader's courier completes the leader's goal; the item goes to the leader, whose Give
    /// completes the mission. The teammate's completion screen carries no payment. Leaving clears only the teammate.</summary>
    private static async Task TeamHelperMissionHud(ScenarioContext context)
    {
        var seed = new CharacterSeed("TeamHolder") { Level = 50, Organization = 3, X = TeamMissionFixture.HolderX, Y = TeamMissionFixture.Y, Z = TeamMissionFixture.Z };
        var players = await context.AddPlayersInWorldAsync(seed, seed with { Handle = "TeamHelper", X = TeamMissionFixture.HelperX },
            seed with { Handle = "TeamOutsider", Z = TeamMissionFixture.Z + 70 });
        var owner = players[0]; var helper = players[1]; var outsider = players[2];
        string Dossiers(HeadlessPlayer p) => $"SELECT COUNT(*) FROM inventory WHERE charId={p.CharId} AND goid={TeamHelperMissionFixture.Dossier}";
        string Receipts(HeadlessPlayer p) => $"SELECT COUNT(*) FROM char_missions WHERE charId={p.CharId} AND missionId={TeamHelperMissionFixture.Mission}";

        // 1. Solo acceptance, then the teammate joins.
        int ownerStart = owner.World.RpcSnapshot().Count, outsiderStart = outsider.World.RpcSnapshot().Count;
        await TeamHelperMissionFixture.AcceptAsync(owner);
        var ownerName = await TeamHelperMissionFixture.SinceAsync(owner, ownerStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0x9c), "holder 809c");
        ushort instance = BitConverter.ToUInt16(ownerName.Bytes, 12);
        var receiver = await owner.WaitForViewNamedAsync(TeamHelperMissionFixture.Receiver);

        var outsiderCourier = await outsider.WaitForViewNamedAsync(TeamHelperMissionFixture.Courier);
        outsider.SendRpc($"80 c7 {MissionNpcId(outsiderCourier)} 0d 00");

        int helperStart = helper.World.RpcSnapshot().Count;
        owner.SendRpc(GroupInvite(Team, helper.Handle, "")); await helper.WaitForRpcAsync("80 8f 0c 00");
        helper.SendRpc(InviteAnswer(Team, 0, owner.Handle)); await helper.WaitForRpcAsync("80 8e");
        var name = await TeamHelperMissionFixture.SinceAsync(helper, helperStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0x9c), "teammate 809c");
        Check.That(Contains(name.Bytes, TeamHelperMissionFixture.Title), "The teammate's 809c names the leader's mission");
        Check.Equal(instance, BitConverter.ToUInt16(name.Bytes, 12), "The teammate's 809c carries the leader's mission instance");
        await TeamHelperMissionFixture.SinceAsync(helper, helperStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa3), "teammate briefing");
        await TeamHelperMissionFixture.SinceAsync(helper, helperStart, r => TeamHelperMissionFixture.Row(r, 1, 0), "teammate goal 1 row");
        await helper.WaitForTextAsync("held by TeamHolder");
        Check.Equal(0, TeamHelperMissionFixture.Count(helper, helperStart, r => TeamHelperMissionFixture.Row(r, 2, 0)), "The locked Give goal stays hidden");
        Check.Equal(0, TeamHelperMissionFixture.Count(outsider, outsiderStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0x9c)), "No outsider HUD");
        Check.Equal(0, TeamHelperMissionFixture.Count(owner, ownerStart, r => TeamHelperMissionFixture.Row(r, 1, 1)), "An outsider's Get completes nothing");
        Check.Equal(0L, await context.Database.LongAsync(Dossiers(outsider)) + await context.Database.LongAsync(Dossiers(owner)), "An outsider's Get grants no dossier");

        // 2. The teammate's Get completes the leader's goal; the dossier is the leader's.
        var helperCourier = await helper.WaitForViewNamedAsync(TeamHelperMissionFixture.Courier);
        await Task.Delay(TimeSpan.FromSeconds(0.6));
        int getStart = helper.World.RpcSnapshot().Count;
        helper.SendRpc($"80 c7 {MissionNpcId(helperCourier)} 0d 00");
        await TeamHelperMissionFixture.SinceAsync(owner, ownerStart, r => TeamHelperMissionFixture.Row(r, 1, 1), "holder goal 1 done");
        await TeamHelperMissionFixture.SinceAsync(helper, getStart, r => Contains(r.Bytes, "went to TeamHolder's backpack"), "teammate Get notice");
        await owner.WaitForTextAsync("TeamHelper got the mission item");
        await TeamHelperMissionFixture.SinceAsync(helper, getStart, r => TeamHelperMissionFixture.Row(r, 1, 1), "teammate goal 1 done");
        await TeamHelperMissionFixture.SinceAsync(helper, getStart, r => TeamHelperMissionFixture.Row(r, 2, 0), "teammate goal 2 row");
        Check.Equal(1L, await context.Database.LongAsync(Dossiers(owner)), "The leader holds the one dossier");
        Check.Equal(0L, await context.Database.LongAsync(Dossiers(helper)), "The teammate's bag is unchanged");
        Check.Equal(1, TeamHelperMissionFixture.Count(helper, getStart, r => TeamHelperMissionFixture.Row(r, 1, 1)), "One goal completion on the teammate's HUD");

        // 3. The leader delivers: one receipt, and the teammate's HUD shows completion without payment.
        int giveStart = helper.World.RpcSnapshot().Count;
        owner.SendRpc($"80 c7 {MissionNpcId(receiver)} 0e 00");
        await TeamHelperMissionFixture.SinceAsync(owner, ownerStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2) && r.Bytes[2] == 0, "holder completion");
        var helperEnd = await TeamHelperMissionFixture.SinceAsync(helper, giveStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2), "teammate completion");
        Check.Equal((byte)0, helperEnd.Bytes[2], "The teammate sees completion, not abort");
        Check.Equal(0u, BitConverter.ToUInt32(helperEnd.Bytes, 11), "The teammate's completion pays no info");
        Check.Equal(0u, BitConverter.ToUInt32(helperEnd.Bytes, 15), "The teammate's completion pays no XP");
        Check.Equal(1L, await context.Database.LongAsync(Receipts(owner)), "The leader receives one receipt");
        Check.Equal(0L, await context.Database.LongAsync(Receipts(helper)), "The teammate gets no receipt");
        Check.Equal(0L, await context.Database.LongAsync(Dossiers(owner)), "Delivery consumes the dossier");
        Check.Equal(0L, await context.Database.LongAsync($"SELECT COUNT(*) FROM char_active_missions WHERE charId={helper.CharId} AND payload IS NOT NULL"),
            "Helping never creates a teammate checkpoint");

        // 4. Acceptance while the teammate is already on the team; leaving clears only the teammate's HUD.
        int againStart = helper.World.RpcSnapshot().Count, ownerAgain = owner.World.RpcSnapshot().Count;
        await TeamHelperMissionFixture.AcceptAsync(owner);
        await TeamHelperMissionFixture.SinceAsync(helper, againStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0x9c), "teammate 809c after a later acceptance");
        await TeamHelperMissionFixture.SinceAsync(helper, againStart, r => TeamHelperMissionFixture.Row(r, 1, 0), "teammate goal 1 row after a later acceptance");
        int leaveStart = helper.World.RpcSnapshot().Count;
        helper.SendRpc("71 03");
        var abort = await TeamHelperMissionFixture.SinceAsync(helper, leaveStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2), "teammate abort after leaving");
        Check.Equal((byte)8, abort.Bytes[2], "Leaving ends the teammate's HUD mission as an abort");
        await Task.Delay(TimeSpan.FromSeconds(1.5));
        Check.Equal(0, TeamHelperMissionFixture.Count(owner, ownerAgain, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2)), "The leader keeps its mission");
        Check.Equal(1, TeamHelperMissionFixture.Count(helper, leaveStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2)), "One teammate end");
        Check.Equal(0, TeamHelperMissionFixture.Count(helper, leaveStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa0)), "No goal rows after leaving");
        int afterLeave = helper.World.RpcSnapshot().Count;
        owner.SendRpc("80 a6");
        await TeamHelperMissionFixture.SinceAsync(owner, ownerAgain, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2) && r.Bytes[2] == 8, "holder abort");
        await Task.Delay(TimeSpan.FromSeconds(1));
        Check.Equal(0, TeamHelperMissionFixture.Count(helper, afterLeave, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2)), "A former teammate sees nothing of the leader's abort");
        Check.Equal(0, owner.World.Problems.Count + helper.World.Problems.Count + outsider.World.Problems.Count, "Team HUD packets decode cleanly");
    }
}
