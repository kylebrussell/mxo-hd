using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static async Task<HeadlessPlayer> StartEncounterFixture(ScenarioContext context, string handle)
    {
        HeadlessPlayer player = (await context.AddPlayersInWorldAsync(new CharacterSeed(handle) { Level = 50 }))[0];
        player.SendRpc("80 94 05 00 03");
        await player.WaitForTextAsync("Encounter Runtime Fixture");
        await player.WaitForRpcAsync("80 97 05 00");
        player.SendRpc("80 98 06 00 00 00 01 02 00");
        await player.WaitForRpcAsync("80 99");
        player.SendRpc("80 9b 07 00 01");
        await player.WaitForRpcAsync("80 9c");
        await player.WaitForRpcAsync("80 9e 00");
        return player;
    }

    private static async Task<ViewCreation> WaitForNewNpc(HeadlessPlayer player, string name, int seen)
    {
        await player.WaitUntilAsync(() => player.World.CreationSnapshot().Skip(seen).Any(view => view.Name == name),
            "New creation of " + name, TimeSpan.FromSeconds(15));
        return player.World.CreationSnapshot().Skip(seen).Last(view => view.Name == name);
    }

    private static async Task MissionWavesSidesAndTimers(ScenarioContext context)
    {
        HeadlessPlayer player = await StartEncounterFixture(context, "EncounterPass");
        await EnterMissionArea(context, player);
        ViewCreation turncoat = await player.WaitForViewNamedAsync("Turncoat");
        ViewCreation first = await player.WaitForViewNamedAsync("Machine Program");
        Check.That(!turncoat.Attributes.ContainsKey("IsEnemy"), "The turncoat is initially talkable");
        Check.That(!player.World.CreationSnapshot().Any(view => view.Name == "Zion Soldier" || view.Name == "Witness"),
            "The second wave and witness wait for their goals");
        int seen = player.World.CreationSnapshot().Count;
        player.SendRpc($"80 c7 {MissionNpcId(turncoat)} 09 00");
        ViewCreation hostile = await WaitForNewNpc(player, "Turncoat", seen);
        Check.That(hostile.Attributes.ContainsKey("IsEnemy") && !hostile.Attributes.ContainsKey("TalkDefaultable"),
            "The replacement creation offers combat after the side change");
        await DefeatMissionNpc(player, hostile);
        // The wave announcement (80 a1) can arrive before the kill's loot window (81 19) that DefeatMissionNpc waits on,
        // advancing the receive cursor past it (same ordering as ScenariosMissionWaves). Scan from before the kill.
        int waveRpc = player.World.RpcSnapshot().Count;
        await DefeatMissionNpc(player, first);
        byte[] secondWaveLine = Encoding.Latin1.GetBytes("Second wave arrives.");
        await player.WaitUntilAsync(() => player.World.RpcSnapshot().Skip(waveRpc).Any(r => BytePattern.IndexOf(r.Bytes, secondWaveLine, 0) >= 0),
            "Second wave arrives.", TimeSpan.FromSeconds(10));
        ViewCreation second = await player.WaitForViewNamedAsync("Zion Soldier");
        Check.Equal(0, player.Received("80 a0 03 06 00 01").Count, "The second wave is still required");
        int holdoutRpc = player.World.RpcSnapshot().Count;
        await DefeatMissionNpc(player, second);
        byte[] holdoutLine = Encoding.Latin1.GetBytes("Hold-out completed.");
        await player.WaitUntilAsync(() => player.World.RpcSnapshot().Skip(holdoutRpc).Any(r => BytePattern.IndexOf(r.Bytes, holdoutLine, 0) >= 0),
            "Hold-out completed.", TimeSpan.FromSeconds(15));
        ViewCreation witness = await player.WaitForViewNamedAsync("Witness");
        ViewCreation mainframe = await MissionObjectView(context, player, "Mainframe");
        byte[] at = witness.Attributes["Position"], target = mainframe.Attributes["Position"];
        double dx = BitConverter.ToDouble(at, 0) - BitConverter.ToDouble(target, 0);
        double dz = BitConverter.ToDouble(at, 16) - BitConverter.ToDouble(target, 16);
        // Runtime arrivals may use a site NPC spot when the object's origin has no reachable floor nearby.
        // The old fixed four-metre assertion depended on which random mission site was allocated.
        hds.SectorProperties.Load(Path.Combine(context.RepositoryRoot, "data", "sector_properties.csv"));
        hds.NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot, "data", "navmesh"));
        double[] placed = PositionOf(witness), reference = PositionOf(turncoat);
        Check.That(hds.NavMesh.Locate(1, placed[0], placed[1], placed[2], out var floor) &&
            Math.Abs(placed[1] - floor.floorY - 95) < 0.01, "The delayed witness stands on walkable floor");
        // Open-floor MissionPlacement.ForSpawn places arrivals on the full walkable polygon via MissionInteriorSites.Project,
        // whereas NavMesh.Project projects to polygon insets shrunk by NavMesh.SpawnInset (20 cm, up to ~28.3 cm at a 90-deg corner).
        Check.That(hds.NavMesh.Project(1, placed[0], placed[1], placed[2], out var reachable, 30, reference) &&
            Math.Abs(reachable.location.floorY - floor.floorY) < 1,
            "The delayed witness is reachable from the site's original NPC");
        Check.That(dx * dx + dz * dz < 800 * 800 || context.Server.DebugLog().Contains("Arrival uses a walkable site NPC spot"),
            "The delayed witness arrives near the object or uses the walkable site fallback");
        player.SendRpc($"80 c7 {MissionNpcId(witness)} 09 00");
        await player.WaitForTextAsync("Encounter fixture second area.");
        await player.WaitForRpcAsync("80 9e 00");
        await EnterMissionArea(context, player);
        ViewCreation defector = await player.WaitForViewNamedAsync("Defector");
        Check.That(defector.Attributes.ContainsKey("IsEnemy"), "The defector initially offers combat");
        seen = player.World.CreationSnapshot().Count;
        await TalkToMissionNpc(player, "Controller");
        ViewCreation friendly = await WaitForNewNpc(player, "Defector", seen);
        Check.That(!friendly.Attributes.ContainsKey("IsEnemy") && friendly.Attributes.ContainsKey("TalkDefaultable"),
            "The defector becomes talkable");
        player.SendRpc($"80 c7 {MissionNpcId(friendly)} 09 00");
        await player.WaitForRpcAsync("80 a2 00", TimeSpan.FromSeconds(15));
        Check.Equal(1L, await context.Database.LongAsync($"SELECT completions FROM char_missions WHERE charId={player.CharId} AND missionId=399902"),
            "Waves, both side changes and hold-outs complete once");

        HeadlessPlayer late = await StartEncounterFixture(context, "EncounterLate");
        await Task.Delay(11000); // Longer than the ten-second limit: loading/travel must not use the goal's clock.
        Check.Equal(0, late.Received("80 a2").Count, "The deadline waits for the player to reach the generated area");
        await EnterMissionArea(context, late);
        await late.WaitForTextAsync("You ran out of time.", TimeSpan.FromSeconds(20));
        Check.Equal(0L, await context.Database.LongAsync($"SELECT COUNT(*) FROM char_missions WHERE charId={late.CharId} AND missionId=399902"),
            "A timed-out mission records no completion");
    }

    private static uint ReadTimerSeconds(RpcRecord record)
    {
        Check.Equal(6, record.Bytes.Length, "Stock 80 a5 mission timer record is 6 bytes");
        Check.Equal((byte)0x80, record.Bytes[0], "80 a5 header byte 0");
        Check.Equal((byte)0xa5, record.Bytes[1], "80 a5 header byte 1");
        return BitConverter.ToUInt32(record.Bytes, 2);
    }

    /// <summary>
    /// Verifies stock 80 a5 mission timer notices and 80 a2 status=2 timeout failure end-to-end on
    /// encounter-presentation.xml (mission 399905):
    /// 1) Phase 1: 0 countdown notices before the 20s Survive goal opens; immediate 80 a5 (20s) + milestones (15, 10, 5)
    ///    and clean completion advancing to Phase 2.
    /// 2) Phase 2: 20s deadline waits for generated area entry (0 notices before entry); emits 80 a5 (20s -> 15s) after
    ///    entry; survives a full server restart + relog (re-emitting 80 a5 with remaining &lt; 20s); then expires with
    ///    80 a2 status 02 (timed out), Operator timeout dialog, no completion receipt, and cleared checkpoint.
    /// </summary>
    private static async Task MissionTimerCountdown(ScenarioContext context)
    {
        HeadlessPlayer player = (await context.AddPlayersInWorldAsync(new CharacterSeed("TimerCount") { Level = 50 }))[0];
        player.SendRpc("80 94 05 00 03");
        await player.WaitForTextAsync("Native Sides and Timers QA");
        await player.WaitForRpcAsync("80 97 05 00");
        player.SendRpc("80 98 06 00 00 00 01 02 00");
        await player.WaitForRpcAsync("80 99");
        player.SendRpc("80 9b 07 00 01");
        await player.WaitForRpcAsync("80 9c");
        await player.WaitForRpcAsync("80 9e 00");

        await EnterMissionArea(context, player);
        ViewCreation controller = await player.WaitForViewNamedAsync("Controller");
        Check.Equal(0, player.Received("80 a5").Count, "No timer notice before timed hold-out opens");

        int seen = player.World.CreationSnapshot().Count;
        player.SendRpc($"80 c7 {MissionNpcId(controller)} 09 00");
        ViewCreation defector = await WaitForNewNpc(player, "Defector", seen);
        player.SendRpc($"80 c7 {MissionNpcId(defector)} 09 00");
        await player.WaitForRpcAsync("80 a0 02 06 00 01");
        Check.Equal(0, player.Received("80 a5").Count, "Still no timer notice while only Talk goals are open");

        ViewCreation turncoat = await player.WaitForViewNamedAsync("Turncoat");
        player.SkipReceived();
        player.SendRpc($"80 c7 {MissionNpcId(turncoat)} 09 00");

        // Opening goal 4 (Survive 20s) pushes 80 a5 immediately, then milestones 15 -> 10 -> 5, then completes.
        uint p1Start = ReadTimerSeconds(await player.WaitForRpcAsync("80 a5", TimeSpan.FromSeconds(5)));
        Check.Equal(20u, p1Start, "Hold-out opens with immediate 20s 80 a5 notice");
        uint p1Mid = ReadTimerSeconds(await player.WaitForRpcAsync("80 a5", TimeSpan.FromSeconds(10)));
        Check.Equal(15u, p1Mid, "Hold-out crosses 15s milestone");
        uint p1Ten = ReadTimerSeconds(await player.WaitForRpcAsync("80 a5", TimeSpan.FromSeconds(10)));
        Check.Equal(10u, p1Ten, "Hold-out crosses 10s milestone");
        uint p1Five = ReadTimerSeconds(await player.WaitForRpcAsync("80 a5", TimeSpan.FromSeconds(10)));
        Check.Equal(5u, p1Five, "Hold-out crosses 5s milestone");
        await player.WaitForTextAsync("Native QA hold-out completed.", TimeSpan.FromSeconds(10));
        await player.WaitForTextAsync("Allow this twenty-second deadline to expire.", TimeSpan.FromSeconds(10));
        await player.WaitForRpcAsync("80 9e 00", TimeSpan.FromSeconds(10));

        // Phase 2 has a 20s limit open from phase start on a generated site: must wait for area entry.
        int timersBeforePhase2Entry = player.Received("80 a5").Count;
        await Task.Delay(TimeSpan.FromSeconds(3));
        Check.Equal(timersBeforePhase2Entry, player.Received("80 a5").Count,
            "Generated-phase deadline does not emit 80 a5 before the player enters the area");

        player.SkipReceived();
        await EnterMissionArea(context, player);
        uint p2Start = ReadTimerSeconds(await player.WaitForRpcAsync("80 a5", TimeSpan.FromSeconds(5)));
        Check.Equal(20u, p2Start, "Phase 2 deadline emits 20s 80 a5 on area entry");
        uint p2Fifteen = ReadTimerSeconds(await player.WaitForRpcAsync("80 a5", TimeSpan.FromSeconds(10)));
        Check.Equal(15u, p2Fifteen, "Phase 2 deadline emits 15s milestone");

        // Mid-timer server restart + relog: GoalElapsed persists, Reannounce re-emits remaining < 20s via 80 a5.
        string username = await context.Database.ScalarAsync(
            $"SELECT username FROM users JOIN characters USING(userId) WHERE charId={player.CharId}");
        player.SendChat("?save");
        await player.WaitForRpcAsync("2e 07");
        player.Dispose();
        context.Server.Dispose();

        using ServerInstance restarted = await ServerInstance.StartAsync(
            context.RepositoryRoot, context.Database.Name, StillNpcs, "encounter-presentation.xml");
        using HeadlessPlayer resumed = await HeadlessPlayer.LoginAsync(restarted.Address, username, player.Handle);
        await resumed.EnterWorldAsync();
        await resumed.WaitForRpcAsync("80 9c");
        uint restoredRemaining = ReadTimerSeconds(await resumed.WaitForRpcAsync("80 a5", TimeSpan.FromSeconds(5)));
        Check.That(restoredRemaining >= 1 && restoredRemaining <= 16,
            $"Relog re-announces restored remaining time (expected 1..16s, got {restoredRemaining}s)");

        // Let the restored deadline expire: stock 80 a2 status=02 ("Time is up!...") + Operator notice.
        RpcRecord end = await resumed.WaitForRpcAsync("80 a2", TimeSpan.FromSeconds(25));
        Check.Equal((byte)0x02, end.Bytes[2], "Timed-out mission ends with stock 80 a2 status=02");
        Check.That(resumed.Received("80 a1").Any(r => System.Text.Encoding.Latin1.GetString(r.Bytes).Contains("You ran out of time.")),
            "Operator sends timeout notice");
        Check.That(resumed.Received("80 a5").All(r => ReadTimerSeconds(r) > 0), "Never sends 80 a5 with 0 seconds");
        Check.Equal(0L, await context.Database.LongAsync(
            $"SELECT COUNT(*) FROM char_missions WHERE charId={resumed.CharId} AND missionId=399905"),
            "Timed-out mission records no completion");
        Check.Equal("NULL", await context.Database.ScalarAsync(
            $"SELECT COALESCE(payload,'NULL') FROM char_active_missions WHERE charId={resumed.CharId}"),
            "Timed-out mission clears active checkpoint");
        Check.Equal(0, resumed.World.Problems.Count, "No wire errors during timer countdown and expiry");
    }
}
