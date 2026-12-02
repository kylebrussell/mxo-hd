using System.Globalization;
using System.Text.RegularExpressions;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static Task PosterHuntCount(ScenarioContext context) =>
        RunPrimaChain(context, "PosterHunt", 2, PosterHuntFixture.Missions,
            PosterHuntFixture.Prerequisites, "machines_1_2_*.xml", evidenceLabel: "poster-hunt");

    private static async Task PosterHuntBoxViews(ScenarioContext context)
    {
        SectorProperties.Load(Path.Combine(context.RepositoryRoot, "data", "sector_properties.csv"));
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot, "data", "navmesh"));
        ObjectStates.Load(Path.Combine(context.RepositoryRoot, "data"));

        Check.That(ObjectStates.Offered(548, 0x835).Contains(3), "GO548 ClosedState 0x835 offers Open (use 3)");
        Check.That(!ObjectStates.Offered(548, 0x834).Contains(3), "GO548 OpenedState 0x834 disables Open (use 3)");

        using var player = await context.AddPlayerAsync(new CharacterSeed("PosterBoxes")
        {
            Level = 50,
            Experience = (int)PlayerProgression.ExperienceForLevel(50),
            Organization = 2,
            X = 17000,
            Y = 495,
            Z = 2300,
            Health = 5000,
            MaxHealth = 5000,
            InnerStrength = 2000,
            MaxInnerStrength = 2000
        });
        await context.Database.ExecuteAsync(PosterHuntFixture.SeedPrerequisites(player.CharId));
        await player.EnterWorldAsync();

        // Accept Poster Hunt from Agent Gray.
        int offerCursor = player.World.RpcSnapshot().Count;
        player.SkipReceived();
        player.SendRpc("80 94 05 00 02");
        await player.WaitForRpcAsync("80 97 05 00");
        var offers = player.World.RpcSnapshot().Skip(offerCursor)
            .Where(r => r.Bytes.Length > 17 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x96 && BitConverter.ToUInt16(r.Bytes, 2) == 5)
            .Select(r => r.Bytes).ToArray();
        int offerIndex = MissionContactChoice.CriticalIndex(offers, "Poster Hunt");
        player.SendRpc($"80 98 06 00 {Le((ushort)offerIndex)} 01 02 00");
        await player.WaitForRpcAsync("80 99");
        player.SendRpc("80 9b 07 00 01");
        await player.WaitForRpcAsync("80 9e 00");

        // Ride the ordinary elevator up to building 1's Office floor.
        Match siteMatch = Regex.Matches(context.Server.DebugLog(),
            @"\[MISSION\] Phase 1 at a .* floor in .* \(([-\d.]+),([-\d.]+),([-\d.]+)\), elevator ([0-9a-fA-F]{8}) at ([-\d.]+),([-\d.]+),([-\d.]+), .* lobby car ([0-9a-fA-F]{8}) at ([-\d.]+),([-\d.]+),([-\d.]+)").Last();
        double lobbyX = double.Parse(siteMatch.Groups[9].Value, CultureInfo.InvariantCulture);
        double lobbyY = double.Parse(siteMatch.Groups[10].Value, CultureInfo.InvariantCulture);
        double lobbyZ = double.Parse(siteMatch.Groups[11].Value, CultureInfo.InvariantCulture);
        string lobbyDoorHex = siteMatch.Groups[8].Value;

        await MoveForMissionTest(player, lobbyX, lobbyY, lobbyZ);
        int creationStart = player.World.CreationSnapshot().Count;
        int logCursor = context.Server.DebugLog().Length;
        player.SendRpc($"80 c8 {lobbyDoorHex} 03 00");
        await player.WaitUntilAsync(() => context.Server.DebugLog()[logCursor..].Contains("[MISSION] Teleported to "),
            "building 1 elevator arrival", TimeSpan.FromSeconds(15));

        static (double X, double Y, double Z) ReadPos(ViewCreation v)
        {
            byte[] p = v.Attributes["Position"];
            return (BitConverter.ToDouble(p, 0), BitConverter.ToDouble(p, 8), BitConverter.ToDouble(p, 16));
        }

        // Wait for all 3 GO548 boxes to be created with distinct views, spawns, and pickable floor positions.
        await player.WaitUntilAsync(() => player.World.CreationSnapshot().Skip(creationStart).Count(v => v.Goid == 548) == 3,
            "all 3 GO548 boxes spawned on arrival", TimeSpan.FromSeconds(10));
        var boxes = player.World.CreationSnapshot().Skip(creationStart).Where(v => v.Goid == 548).ToList();
        Check.Equal(3, boxes.Select(b => b.ViewId).Distinct().Count(), "3 distinct GO548 ViewIds");
        Check.Equal(3, boxes.Select(b => b.SpawnId).Distinct().Count(), "3 distinct GO548 SpawnIds");
        Check.Equal(3, boxes.Select(b => ReadPos(b)).Distinct().Count(), "3 distinct GO548 floor positions");

        // Verify every box sits flush on an indoor nav polygon (floorY + 40) with a reachable standing point and ClosedState 0x835.
        var standPoints = new List<(double X, double Y, double Z)>();
        foreach (var box in boxes)
        {
            var pos = ReadPos(box);
            uint initState = box.Attributes.TryGetValue("CurrentState", out byte[]? s) ? BitConverter.ToUInt32(s) : ObjectStates.DefaultState(548);
            Check.Equal(0x835u, initState, $"box view {box.ViewId} starts in ClosedState 0x835");
            Check.That(NavMesh.Locate(1, pos.X, pos.Y + 55, pos.Z, out var nav) && nav.indoors,
                $"box view {box.ViewId} ({pos.X:F1},{pos.Y:F1},{pos.Z:F1}) sits on an indoor floor nav polygon");
            Check.Equal(nav.floorY + 40, pos.Y, $"box view {box.ViewId} Y sits flush on floor (floorY + 40)");
            Check.That(NavMesh.Project(1, pos.X, nav.floorY + 95, pos.Z, out var stand, 150),
                $"box view {box.ViewId} has a reachable standing point");
            byte[] standBytes = new[] { stand.x, stand.y, stand.z }.SelectMany(BitConverter.GetBytes).ToArray();
            Check.That(ContainerActions.InReach(standBytes, pos.X, pos.Y, pos.Z),
                $"box view {box.ViewId} standing point is within container reach");
            standPoints.Add((stand.x, stand.y, stand.z));
        }

        static byte[] OpenedUpdateFor(ushort viewId) =>
            WorldServer.BuildViewUpdate(viewId, ObjectStates.BuildStateUpdate(548, 0x834));
        static bool ContainsBytes(byte[] haystack, byte[] needle)
        {
            for (int i = 0; i <= haystack.Length - needle.Length; i++)
                if (haystack.AsSpan(i, needle.Length).SequenceEqual(needle)) return true;
            return false;
        }

        // Open Box 1: must complete Goal 1 AND transition Box 1 to OpenedState (0x834, Open disabled),
        // while leaving Boxes 2 and 3 untouched.
        await MoveForMissionTest(player, standPoints[0].X, standPoints[0].Y, standPoints[0].Z);
        int viewCursor1 = player.World.ViewSnapshot().Count;
        player.SkipReceived();
        player.SendRpc($"80 c7 {MissionNpcId(boxes[0])} 03 00");
        await player.WaitForRpcAsync("80 a0 01 06 00 01", TimeSpan.FromSeconds(10));

        byte[] opened1 = OpenedUpdateFor(boxes[0].ViewId);
        await player.WaitUntilAsync(() => player.World.ViewSnapshot().Skip(viewCursor1).Any(s => ContainsBytes(s, opened1)),
            $"Box 1 view {boxes[0].ViewId} receives CurrentState=0x834 (OpenedState) update ({Convert.ToHexString(opened1)})",
            TimeSpan.FromSeconds(5));
        byte[] opened2 = OpenedUpdateFor(boxes[1].ViewId);
        byte[] opened3 = OpenedUpdateFor(boxes[2].ViewId);
        Check.That(!player.World.ViewSnapshot().Skip(viewCursor1).Any(s => ContainsBytes(s, opened2) || ContainsBytes(s, opened3)),
            "Boxes 2 and 3 remain closed (no 0x834 update) when only Box 1 is used");

        // Save and relog mid-phase: Box 1 must respawn already in OpenedState (0x834) while Boxes 2 & 3 respawn closed (0x835).
        var expectedPositions = boxes.Select(ReadPos).ToList();
        player.SkipReceived();
        player.SendChat("?save");
        await player.WaitForRpcAsync("2e 07", TimeSpan.FromSeconds(10));
        player.SendRpc("80 fe 00");
        await player.WaitForRpcAsync("80 fd", TimeSpan.FromSeconds(10));
        string handle = player.Handle;
        uint charId = player.CharId;
        player.Dispose();

        using var relog = await HeadlessPlayer.LoginAsync(context.Server.Address, "user" + charId, handle);
        int relogCreations = relog.World.CreationSnapshot().Count;
        await relog.EnterWorldAsync();
        await relog.WaitForRpcAsync("80 9c", TimeSpan.FromSeconds(15));
        await relog.WaitUntilAsync(() => relog.World.CreationSnapshot().Skip(relogCreations).Count(v => v.Goid == 548) == 3,
            "all 3 GO548 boxes respawn after relog", TimeSpan.FromSeconds(10));

        var relogBoxes = relog.World.CreationSnapshot().Skip(relogCreations).Where(v => v.Goid == 548).ToList();
        Check.Equal(3, relogBoxes.Select(b => b.ViewId).Distinct().Count(), "relog: 3 distinct ViewIds");
        Check.Equal(3, relogBoxes.Select(b => b.SpawnId).Distinct().Count(), "relog: 3 distinct SpawnIds");

        ViewCreation BoxAt((double X, double Y, double Z) target) =>
            relogBoxes.Single(b => ReadPos(b) == target);
        var rBox1 = BoxAt(expectedPositions[0]);
        var rBox2 = BoxAt(expectedPositions[1]);
        var rBox3 = BoxAt(expectedPositions[2]);

        Check.That(rBox1.Attributes.TryGetValue("CurrentState", out byte[]? r1State) && BitConverter.ToUInt32(r1State) == 0x834u,
            "relog: completed Box 1 respawns in OpenedState (0x834)");
        Check.Equal(0x835u, rBox2.Attributes.TryGetValue("CurrentState", out byte[]? r2State) ? BitConverter.ToUInt32(r2State) : ObjectStates.DefaultState(548),
            "relog: pending Box 2 respawns in ClosedState (0x835)");
        Check.Equal(0x835u, rBox3.Attributes.TryGetValue("CurrentState", out byte[]? r3State) ? BitConverter.ToUInt32(r3State) : ObjectStates.DefaultState(548),
            "relog: pending Box 3 respawns in ClosedState (0x835)");

        // Open Box 2 and Box 3: each completes its goal AND transitions its view to OpenedState (0x834).
        await MoveForMissionTest(relog, standPoints[1].X, standPoints[1].Y, standPoints[1].Z);
        int viewCursor2 = relog.World.ViewSnapshot().Count;
        relog.SkipReceived();
        relog.SendRpc($"80 c7 {MissionNpcId(rBox2)} 03 00");
        await relog.WaitForRpcAsync("80 a0 02 06 00 01", TimeSpan.FromSeconds(10));
        byte[] rOpened2 = OpenedUpdateFor(rBox2.ViewId);
        await relog.WaitUntilAsync(() => relog.World.ViewSnapshot().Skip(viewCursor2).Any(s => ContainsBytes(s, rOpened2)),
            $"Box 2 view {rBox2.ViewId} receives CurrentState=0x834 after Goal 2", TimeSpan.FromSeconds(5));

        await MoveForMissionTest(relog, standPoints[2].X, standPoints[2].Y, standPoints[2].Z);
        int viewCursor3 = relog.World.ViewSnapshot().Count;
        relog.SkipReceived();
        relog.SendRpc($"80 c7 {MissionNpcId(rBox3)} 03 00");
        await relog.WaitForRpcAsync("80 a0 03 06 00 01", TimeSpan.FromSeconds(10));
        byte[] rOpened3 = OpenedUpdateFor(rBox3.ViewId);
        await relog.WaitUntilAsync(() => relog.World.ViewSnapshot().Skip(viewCursor3).Any(s => ContainsBytes(s, rOpened3)),
            $"Box 3 view {rBox3.ViewId} receives CurrentState=0x834 after Goal 3", TimeSpan.FromSeconds(5));

        var checkpoint = await MissionCheckpoint(context, relog);
        Check.That(checkpoint.Flags.GetValueOrDefault("waitingForExit"), "all 3 building 1 goals done and waiting for exit");
        Check.Equal(0, relog.World.Problems.Count, "relog session protocol clean");
    }

    private static async Task PosterHuntAlarmAggro(ScenarioContext context)
    {
        SectorProperties.Load(Path.Combine(context.RepositoryRoot, "data", "sector_properties.csv"));
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot, "data", "navmesh"));

        using var player = await context.AddPlayerAsync(new CharacterSeed("PosterAlarm")
        {
            Level = 50,
            Experience = (int)PlayerProgression.ExperienceForLevel(50),
            Organization = 2,
            X = 17000,
            Y = 495,
            Z = 2300,
            Health = 5000,
            MaxHealth = 5000,
            InnerStrength = 2000,
            MaxInnerStrength = 2000
        });
        await context.Database.ExecuteAsync(PosterHuntFixture.SeedPrerequisites(player.CharId));
        await player.EnterWorldAsync();

        // Accept Poster Hunt from Agent Gray.
        int offerCursor = player.World.RpcSnapshot().Count;
        player.SkipReceived();
        player.SendRpc("80 94 05 00 02");
        await player.WaitForRpcAsync("80 97 05 00");
        var offers = player.World.RpcSnapshot().Skip(offerCursor)
            .Where(r => r.Bytes.Length > 17 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x96 && BitConverter.ToUInt16(r.Bytes, 2) == 5)
            .Select(r => r.Bytes).ToArray();
        int offerIndex = MissionContactChoice.CriticalIndex(offers, "Poster Hunt");
        player.SendRpc($"80 98 06 00 {Le((ushort)offerIndex)} 01 02 00");
        await player.WaitForRpcAsync("80 99");
        player.SendRpc("80 9b 07 00 01");
        await player.WaitForRpcAsync("80 9e 00");

        static (double X, double Y, double Z) ReadPos(ViewCreation v)
        {
            byte[] p = v.Attributes["Position"];
            return (BitConverter.ToDouble(p, 0), BitConverter.ToDouble(p, 8), BitConverter.ToDouble(p, 16));
        }

        async Task<(string FloorDoor, double FloorX, double FloorY, double FloorZ, List<ViewCreation> Boxes)> EnterPhaseFloorAsync(int phaseNumber, int expectedBoxes)
        {
            string pattern = $@"\[MISSION\] Phase {phaseNumber} at a .* floor in .* \(([-\d.]+),([-\d.]+),([-\d.]+)\), elevator ([0-9a-fA-F]{{8}}) at ([-\d.]+),([-\d.]+),([-\d.]+), .* lobby car ([0-9a-fA-F]{{8}}) at ([-\d.]+),([-\d.]+),([-\d.]+)";
            await player.WaitUntilAsync(() => Regex.IsMatch(context.Server.DebugLog(), pattern),
                $"Phase {phaseNumber} site logged", TimeSpan.FromSeconds(20));
            Match m = Regex.Matches(context.Server.DebugLog(), pattern).Last();
            string floorDoor = m.Groups[4].Value;
            double floorX = double.Parse(m.Groups[5].Value, CultureInfo.InvariantCulture);
            double floorY = double.Parse(m.Groups[6].Value, CultureInfo.InvariantCulture);
            double floorZ = double.Parse(m.Groups[7].Value, CultureInfo.InvariantCulture);
            string lobbyDoor = m.Groups[8].Value;
            double lobbyX = double.Parse(m.Groups[9].Value, CultureInfo.InvariantCulture);
            double lobbyY = double.Parse(m.Groups[10].Value, CultureInfo.InvariantCulture);
            double lobbyZ = double.Parse(m.Groups[11].Value, CultureInfo.InvariantCulture);

            await MoveForMissionTest(player, lobbyX, lobbyY, lobbyZ);
            int creationStart = player.World.CreationSnapshot().Count;
            int logCursor = context.Server.DebugLog().Length;
            player.SendRpc($"80 c8 {lobbyDoor} 03 00");
            await player.WaitUntilAsync(() => context.Server.DebugLog()[logCursor..].Contains("[MISSION] Teleported to "),
                $"Phase {phaseNumber} elevator arrival", TimeSpan.FromSeconds(15));
            await player.WaitUntilAsync(() => player.World.CreationSnapshot().Skip(creationStart).Count(v => v.Goid == 548) == expectedBoxes,
                $"Phase {phaseNumber} {expectedBoxes} GO548 boxes spawned", TimeSpan.FromSeconds(10));
            var boxes = player.World.CreationSnapshot().Skip(creationStart).Where(v => v.Goid == 548).ToList();
            return (floorDoor, floorX, floorY, floorZ, boxes);
        }

        async Task OpenBoxAsync(ViewCreation box, int goalNumber)
        {
            var pos = ReadPos(box);
            Check.That(NavMesh.Locate(1, pos.X, pos.Y + 55, pos.Z, out var nav), $"box {box.ViewId} nav");
            Check.That(NavMesh.Project(1, pos.X, nav.floorY + 95, pos.Z, out var stand, 150), $"box {box.ViewId} stand");
            await MoveForMissionTest(player, stand.x, stand.y, stand.z);
            player.SkipReceived();
            player.SendRpc($"80 c7 {MissionNpcId(box)} 03 00");
            await player.WaitForRpcAsync($"80 a0 {goalNumber:x2} 06 00 01", TimeSpan.FromSeconds(10));
        }

        async Task LeaveFloorAsync(string floorDoor, double fx, double fy, double fz, int nextPhaseOrZero)
        {
            await MoveForMissionTest(player, fx, fy, fz);
            int logCursor = context.Server.DebugLog().Length;
            player.SkipReceived();
            player.SendRpc($"80 c8 {floorDoor} 03 00");
            if (nextPhaseOrZero > 0)
            {
                await player.WaitUntilAsync(() => context.Server.DebugLog()[logCursor..].Contains($"[MISSION] Phase {nextPhaseOrZero} at a "),
                    $"Phase {nextPhaseOrZero} staged after exit", TimeSpan.FromSeconds(25));
            }
            else
            {
                await player.WaitForRpcAsync("80 a2 00", TimeSpan.FromSeconds(15));
            }
        }

        // Building 1 (3 posters) & Building 2 (1 poster): no hostiles, no aggro.
        var p1 = await EnterPhaseFloorAsync(1, 3);
        for (int i = 0; i < 3; i++) await OpenBoxAsync(p1.Boxes[i], i + 1);
        await LeaveFloorAsync(p1.FloorDoor, p1.FloorX, p1.FloorY, p1.FloorZ, 2);

        var p2 = await EnterPhaseFloorAsync(2, 1);
        await OpenBoxAsync(p2.Boxes[0], 1);
        await LeaveFloorAsync(p2.FloorDoor, p2.FloorX, p2.FloorY, p2.FloorZ, 3);

        // Building 3 (4 posters): poster 2 triggers the alarm with Security, Tactical Security, and 4 Exile Soldiers.
        var p3 = await EnterPhaseFloorAsync(3, 4);
        await OpenBoxAsync(p3.Boxes[0], 1);

        int alarmCreationCursor = player.World.CreationSnapshot().Count;
        int alarmRpcCursor = player.World.RpcSnapshot().Count;
        int alarmLogCursor = context.Server.DebugLog().Length;
        await OpenBoxAsync(p3.Boxes[1], 2);

        // Wait for all 6 alarm hostiles to spawn as client views.
        await player.WaitUntilAsync(() =>
            player.World.CreationSnapshot().Skip(alarmCreationCursor).Count(v => v.Goid == 599) >= 6,
            "all 6 alarm hostiles created as client views", TimeSpan.FromSeconds(10));

        // Prove primary alarm engagement (real 81 68 gunfire) AND at least one second alarm hostile actively
        // firing in support or pursuing on the navmesh (on master, MobMotion.Ordinary blocks all mission hostiles).
        await player.WaitUntilAsync(() =>
        {
            string log = context.Server.DebugLog()[alarmLogCursor..];
            bool primaryEngaged = log.Contains("[AGGRO] ") && (log.Contains(" opens fire on ") || log.Contains(" attacks "));
            bool secondaryEngaged = log.Contains(" fires in support of the current fight ") ||
                                    log.Contains(" as a second aggressor");
            bool combatShotReceived = player.World.RpcSnapshot().Skip(alarmRpcCursor)
                .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x68);
            return primaryEngaged && secondaryEngaged && combatShotReceived;
        }, "alarm hostiles open fire with 81 68 combat shots AND a second alarm hostile supports/pursues", TimeSpan.FromSeconds(15));

        // Complete posters 3 and 4 under alarm fire (poster 3 must not finish the area; poster 4 must).
        await OpenBoxAsync(p3.Boxes[2], 3);
        var midCheckpoint = await MissionCheckpoint(context, player);
        Check.That(!midCheckpoint.Flags.GetValueOrDefault("waitingForExit"), "3rd poster must not finish building 3");
        await OpenBoxAsync(p3.Boxes[3], 4);
        await LeaveFloorAsync(p3.FloorDoor, p3.FloorX, p3.FloorY, p3.FloorZ, 0);

        Check.That(!context.Server.DebugLog().Contains("[MISSION] Checkpoint action rolled back"),
            "no mission checkpoint rollbacks during live alarm fight");
        Check.Equal(0, player.World.Problems.Count, "protocol clean through live alarm fight");
    }
}
