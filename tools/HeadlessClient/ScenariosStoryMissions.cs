using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static XElement[] MerovingianDefinitions(ScenarioContext context)
    {
        string missionDirectory = Path.Combine(context.RepositoryRoot, "data", "missions");
        return Directory.GetFiles(missionDirectory, "*.xml")
            .Select(XElement.Load)
            .Where(mission => (string?)mission.Attribute("org") == "3")
            .ToArray();
    }

    private static async Task<HeadlessPlayer> StartMerovingianStoryMission(ScenarioContext context, XElement mission,
        XElement[] definitions, int fixtureLevel = 50)
    {
        int order = (int)mission.Attribute("order")!;
        uint ticket = (uint?)mission.Attribute("entryItem") ?? 0;
        int district = (int?)mission.Attribute("district") ?? 1;
        HeadlessPlayer player = await context.AddPlayerAsync(new CharacterSeed("Story" + (int)mission.Attribute("id")! + (fixtureLevel == 50 ? "" : "L" + fixtureLevel))
        {
            X = 58800, Y = 2495, Z = 31900, Level = fixtureLevel,
            Experience = fixtureLevel == 50 ? 0 : (int)hds.PlayerProgression.ExperienceForLevel(fixtureLevel),
            DistrictId = district, District = district == 2 ? "dt" : "slums",
            Items = ticket == 0 ? Array.Empty<(int, uint, int)>() : new[] { (1, ticket, 1) }
        });
        await context.Database.ExecuteAsync("CREATE TABLE IF NOT EXISTS char_missions " +
            "(charId INT UNSIGNED NOT NULL, missionId INT NOT NULL, completions INT NOT NULL DEFAULT 1, PRIMARY KEY (charId, missionId))");
        IEnumerable<string> prior = definitions.Where(definition => (int)definition.Attribute("order")! < order)
            .Select(definition => $"({player.CharId},{(int)definition.Attribute("id")!})");
        await context.Database.ExecuteAsync("INSERT INTO char_missions (charId, missionId) VALUES " + string.Join(",", prior));

        await player.EnterWorldAsync();
        if (ticket != 0)
        {
            player.SendChat("?rep mero 100");
            await player.WaitForRpcAsync("80 ab 03 64 00");
            player.SendRpc("59 01");
            await player.WaitForRpcAsync("80 9c");
            await player.WaitForRpcAsync("80 9e 00");
            return player;
        }
        player.SendRpc("80 94 05 00 03");
        await player.WaitForTextAsync((string)mission.Attribute("title")!);
        await player.WaitForRpcAsync("80 97 05 00");
        player.SendRpc("80 98 06 00 00 00 01 02 00");
        await player.WaitForRpcAsync("80 99");
        player.SendRpc("80 9b 07 00 01");
        await player.WaitForRpcAsync("80 9c");
        await player.WaitForRpcAsync("80 9e 00");
        return player;
    }

    private static async Task MerovingianChapterSamples(ScenarioContext context)
    {
        XElement[] definitions = MerovingianDefinitions(context);
        IEnumerable<XElement> samples = definitions.Where(mission =>
        {
            int order = (int)mission.Attribute("order")!;
            return order >= 2000 && order < 12000 && order % 1000 == 101;
        }).OrderBy(mission => (int)mission.Attribute("order")!);
        foreach (XElement mission in samples)
        {
            HeadlessPlayer player = await StartMerovingianStoryMission(context, mission, definitions);
            string title = (string)mission.Attribute("title")!;
            int objectives = mission.Element("phase")!.Elements("objective")
                .Count(objective => ((int?)objective.Attribute("after") ?? -1) < 0);
            await player.WaitUntilAsync(() => context.Server.DebugLog().Contains("[MISSION] Accepted '" + title + "'"),
                title + " staged", TimeSpan.FromSeconds(15));
            await player.WaitUntilAsync(() => player.Received("80 a0").Count >= objectives,
                title + " objectives", TimeSpan.FromSeconds(10));
            Check.Equal(objectives, player.Received("80 a0").Count, title + " first-area objectives");
            player.SendRpc("80 a6");
            await player.WaitForRpcAsync("80 a2 08");
            Check.Equal(0L, await context.Database.LongAsync($"SELECT COUNT(*) FROM char_missions " +
                $"WHERE charId={player.CharId} AND missionId={(int)mission.Attribute("id")!}"), "Aborted sample stays incomplete");
        }
    }

    private static async Task MerovingianChapter12(ScenarioContext context)
    {
        XElement[] definitions = MerovingianDefinitions(context);
        int[] ids = { 312101, 312102, 312103 };
        for (int index = 0; index < ids.Length; index++)
        {
            XElement mission = definitions.Single(definition => (int)definition.Attribute("id")! == ids[index]);
            HeadlessPlayer player = await StartMerovingianStoryMission(context, mission, definitions);
            player.SendRpc("65 01 00 60 00");
            await player.WaitForRpcAsync("65 01 00 60 00");
            await EnterMissionArea(context, player);

            switch (index)
            {
                case 0:
                    await PlayHothouse(context, player);
                    break;
                case 1:
                    await PlayDeepCover(context, player);
                    break;
                case 2:
                    await PlayCourtship(context, player);
                    break;
            }

            await FillTicketCompletionBag(context, player);
            await LeaveMissionArea(player);
            await player.WaitForRpcAsync("80 a2 00", TimeSpan.FromSeconds(15));
            Check.Equal(1L, await context.Database.LongAsync($"SELECT completions FROM char_missions " +
                $"WHERE charId={player.CharId} AND missionId={(int)mission.Attribute("id")!}"), "Chapter 12 completion recorded");
            Check.Equal(0L, await context.Database.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={player.CharId} AND goid={(uint)mission.Attribute("entryItem")!}"),
                "A moved entry ticket is consumed on completion");
            Check.Equal((long)(uint)mission.Attribute("completionItem")!,
                await context.Database.LongAsync($"SELECT goid FROM inventory WHERE charId={player.CharId} AND slot=96"),
                "A full bag reuses the consumed ticket's slot for its verification token");
        }
    }

    private static async Task PlayHothouse(ScenarioContext context, HeadlessPlayer player)
    {
        await TalkToMissionNpc(player, "Ookami");
        await player.WaitForTextAsync("Leave the area with Ookami");
        await LeaveMissionAreaByFloorDoor(context, player, "She what?!");
        await player.WaitForRpcAsync("80 9e 00");
        await EnterMissionArea(context, player);
        await TalkToMissionNpc(player, "Tesarova");
        await player.WaitForTextAsync("little floating man");
        await LeaveMissionAreaByFloorDoor(context, player, "It's nice to know");
        await player.WaitForRpcAsync("80 9e 00");
        await EnterMissionArea(context, player);
        foreach (string name in new[] { "Machine Vector", "Machine Despoiler", "Machine Karate Master" })
        {
            await DefeatMissionNpc(player, await player.WaitForViewNamedAsync(name));
        }
    }

    private static async Task PlayDeepCover(ScenarioContext context, HeadlessPlayer player)
    {
        const string placement = @"\[MISSION\] Object 1 \(Furniture\) is a (\d+)";
        await player.WaitUntilAsync(() => Regex.IsMatch(context.Server.DebugLog(), placement),
            "Furniture placement", TimeSpan.FromSeconds(15));
        Match match = Regex.Matches(context.Server.DebugLog(), placement).Last();
        ushort goid = ushort.Parse(match.Groups[1].Value);
        await player.WaitUntilAsync(() => player.ViewsOfGoid(goid).Count > 0, "Furniture view", TimeSpan.FromSeconds(10));
        ViewCreation furniture = player.ViewsOfGoid(goid).Last();
        player.SendRpc($"80 c7 {MissionNpcId(furniture)} 03 00");
        await player.WaitForTextAsync("Machines, and no Azuna");
        await LeaveMissionArea(player);
        await player.WaitForTextAsync("our contact's source location");
        await player.WaitForRpcAsync("80 9e 00");
        await EnterMissionArea(context, player);
        await player.WaitUntilAsync(() => player.ViewsOfGoid(599).Count(view => view.Name == "Override Function") >= 3,
            "Three Override Functions", TimeSpan.FromSeconds(15));
        foreach (ViewCreation npc in player.ViewsOfGoid(599).Where(view => view.Name == "Override Function").TakeLast(3))
        {
            await DefeatMissionNpc(player, npc);
        }
    }

    private static async Task PlayCourtship(ScenarioContext context, HeadlessPlayer player)
    {
        await TalkToMissionNpc(player, "Tesarova");
        await player.WaitForTextAsync("Carlyne's android body");
        await TalkToMissionNpc(player, "Persephone");
        await player.WaitForTextAsync("Only a human can be");
        await TalkToMissionNpc(player, "The Merovingian");
        await player.WaitForTextAsync("There must be a way");
        await LeaveMissionArea(player);
        await player.WaitForTextAsync("traceback from another position");
        await player.WaitForRpcAsync("80 9e 00");
        await EnterMissionArea(context, player);
        await DefeatMissionNpc(player, await player.WaitForViewNamedAsync("Override Executable"));
    }

    /// <summary>The operator's client-string lines (80 a1 with the operator's portrait and name).</summary>
    private const string GoalsCompleteLeaveLine = "80 a1 70 0a 00 28 14 00 00 26 14 00 0c 00 00 26";
    private const string GoalsCompleteLine = "80 a1 70 0a 00 28 14 00 00 26 14 00 04 00 00 26";

    /// <summary>
    /// Zoochemy (11.1.4): Security and the Machines arrive when Tarka has been talked to (spawnAfter, enemiesAfter), phase 3
    /// ends on leading Tarka out with "Goals for this mission phase are complete!" and phase 4 follows at once, and phase 4
    /// is leading Tarka to the mainframe (to="object:1").
    /// </summary>
    private static async Task MissionArrivalsAndEscortToObject(ScenarioContext context)
    {
        XElement[] definitions = MerovingianDefinitions(context);
        XElement mission = definitions.Single(definition => (int)definition.Attribute("id")! == 311104);
        HeadlessPlayer player = await StartMerovingianStoryMission(context, mission, definitions);

        // Phase 1: the mainframe
        await EnterMissionArea(context, player);
        await UseMissionObject(context, player, "Mainframe", "04");
        await player.WaitForTextAsync("Some kind of program just merged");
        await player.WaitForRpcAsync(GoalsCompleteLeaveLine);
        await LeaveMissionAreaByFloorDoor(context, player, "Of all the idiotic");
        await player.WaitForRpcAsync("80 9e 00");

        // Phase 2: Silver
        await EnterMissionArea(context, player);
        await TalkToMissionNpc(player, "Silver");
        await player.WaitForTextAsync("Any discomfort?");
        await player.WaitForRpcAsync(GoalsCompleteLeaveLine);
        await LeaveMissionAreaByFloorDoor(context, player, "rendezvous with an operative of ours named Tarka");
        await player.WaitForRpcAsync("80 9e 00");

        // Phase 3: nobody hostile until Tarka has been talked to. On a small floor Tarka stands near enough the elevator
        // door that leading Tarka out is done as soon as Tarka follows.
        await EnterMissionArea(context, player);
        ViewCreation tarka = await player.WaitForViewNamedAsync("Tarka");
        byte[] tarkaAt = tarka.Attributes["Position"];
        await MoveForMissionTest(player, BitConverter.ToDouble(tarkaAt, 0) + 100, BitConverter.ToDouble(tarkaAt, 8),
            BitConverter.ToDouble(tarkaAt, 16));
        await Task.Delay(1500);
        Check.That(!context.Server.DebugLog().Contains("Security arrives"), "Security arrives only after the talk");
        Check.That(!player.World.CreationSnapshot().Any(view => view.Name == "Security" || view.Name == "Machine Program"),
            "No hostiles before the talk");
        // The talk can finish the escort immediately on a small floor and stage phase 4 before we
        // have observed the arrivals. Capture the object cursor before that action, not after it.
        int seen = player.World.CreationSnapshot().Count;
        player.SendRpc($"80 c7 {MissionNpcId(tarka)} 09 00");
        await player.WaitForTextAsync("Did you feel something?");
        await player.WaitUntilAsync(() => context.Server.DebugLog().Contains("[MISSION] Security arrives") &&
                                          context.Server.DebugLog().Contains("[MISSION] 2 hostiles arrive"), "Arrivals", TimeSpan.FromSeconds(10));
        await player.WaitForViewNamedAsync("Security");
        await player.WaitUntilAsync(() => player.World.CreationSnapshot().Count(view => view.Name == "Machine Program") >= 2,
            "Two Machine Programs", TimeSpan.FromSeconds(10));
        // Security's near line works from its arrival: it stands beside the player
        await player.WaitForTextAsync("You are under arrest");

        // Leading Tarka out ends the phase without a "find the exit", and phase 4's briefing follows at once. Phase 4's
        // mainframe is spawned as the phase starts.
        await LeaveMissionAreaByFloorDoor(context, player, () => player.Received(GoalsCompleteLine).Count == 1);
        await player.WaitForTextAsync("one more part to this experiment");
        Check.Equal(2, player.Received(GoalsCompleteLeaveLine).Count, "Area lines before phase 4");
        await player.WaitForRpcAsync("80 9e 00");

        // Phase 4: lead Tarka to the mainframe. Tarka follows the player up and to it.
        await EnterMissionArea(context, player);
        int phase4Rpc = player.World.RpcSnapshot().Count;
        int leaveLinesBeforePhase4 = player.Received(GoalsCompleteLeaveLine).Count;
        ViewCreation mainframe = await MissionObjectView(context, player, "Mainframe", seen);
        byte[] tuckedLine = System.Text.Encoding.Latin1.GetBytes("tucked back into a mainframe");
        bool Phase4Tucked() => player.World.RpcSnapshot().Skip(phase4Rpc).Any(r => BytePattern.IndexOf(r.Bytes, tuckedLine, 0) >= 0);
        if (!Phase4Tucked())
        {
            byte[] position = mainframe.Attributes["Position"];
            await MoveForMissionTest(player, BitConverter.ToDouble(position, 0) + 100, BitConverter.ToDouble(position, 8),
                BitConverter.ToDouble(position, 16));
        }
        await player.WaitUntilAsync(Phase4Tucked, "tucked back into a mainframe", TimeSpan.FromSeconds(15));
        await player.WaitUntilAsync(() => player.Received(GoalsCompleteLeaveLine).Count > leaveLinesBeforePhase4,
            "Phase 4 goals complete leave line", TimeSpan.FromSeconds(10));
        await LeaveMissionAreaByFloorDoor(context, player, () => player.Received("80 a2 00").Count >= 1);
        Check.Equal(1, player.Received(GoalsCompleteLine).Count, "One mission-phase line");
        Check.Equal(1L, await context.Database.LongAsync($"SELECT completions FROM char_missions " +
            $"WHERE charId={player.CharId} AND missionId=311104"), "Zoochemy completion recorded");
    }

    /// <summary>The current phase's newest object of this kind, as the server placed it.</summary>
    /// <param name="seen">Creation records before the phase's: an earlier phase's object of the same kind is skipped.</param>
    private static async Task<ViewCreation> MissionObjectView(ScenarioContext context, HeadlessPlayer player, string kind, int seen = 0)
    {
        string placement = @"\[MISSION\] Object 1 \(" + kind + @"\) is a (\d+)";
        await player.WaitUntilAsync(() => Regex.IsMatch(context.Server.DebugLog(), placement), kind + " placement", TimeSpan.FromSeconds(15));
        ushort goid = ushort.Parse(Regex.Matches(context.Server.DebugLog(), placement).Last().Groups[1].Value);
        List<ViewCreation> Fresh() => player.World.CreationSnapshot().Skip(seen).Where(view => view.Goid == goid).ToList();
        if (Fresh().Count == 0)
        {
            // Open-floor proxies are deferred until the player stands inside the generated interior (#1482 / 0a9e189a6);
            // walk the committed route to the object's Standing point (same as ZionObject).
            var saved = await MervFollowupCurrent(context, player);
            var owned = saved?.Objects.FirstOrDefault(o => o.Id == 1);
            if (owned?.OpenFloor != null)
            {
                var w = MissionOpenFloorWitness.Read(System.Text.Json.JsonSerializer.SerializeToElement(owned.OpenFloor, MervFollowupFields));
                for (int i = 0; i + 2 < w.Route.Count; i += 3)
                    await MoveForMissionTest(player, w.Route[i], w.Route[i + 1], w.Route[i + 2]);
            }
        }
        await player.WaitUntilAsync(() => Fresh().Count > 0, kind + " view", TimeSpan.FromSeconds(10));
        return Fresh().Last();
    }

    private static async Task UseMissionObject(ScenarioContext context, HeadlessPlayer player, string kind, string use)
    {
        ViewCreation view = await MissionObjectView(context, player, kind);
        player.SendRpc($"80 c7 {MissionNpcId(view)} {use} 00");
    }

    private static string MissionNpcId(ViewCreation view) => $"{Le(view.ViewId)} {Le((ushort)view.SpawnId)}";

    private static async Task TalkToMissionNpc(HeadlessPlayer player, string name)
    {
        ViewCreation npc = await player.WaitForViewNamedAsync(name);
        player.SendRpc($"80 c7 {MissionNpcId(npc)} 09 00");
    }

    private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<HeadlessPlayer, double[]> lastMissionTestPosition = new();

    private static async Task MoveForMissionTest(HeadlessPlayer player, double x, double y, double z)
    {
        player.SendChat(FormattableString.Invariant($"?tp {x} {y} {z} 0 0 0"));
        await player.WaitForTextAsync("Teleported to 0/0",TimeSpan.FromSeconds(60));
        lastMissionTestPosition.AddOrUpdate(player, new[] { x, y, z });
    }

    /// <summary>Where the last MoveForMissionTest put the player.</summary>
    private static double[] LastMissionTestPosition(HeadlessPlayer player) =>
        lastMissionTestPosition.TryGetValue(player, out var at) ? at : throw new ScenarioFailure("No MoveForMissionTest position yet");

    /// <summary>
    /// Leaves a generated floor by its own elevator door, the way a player with followers does: the ride down carries an
    /// escort (ExitEscortRide). The last 80 9e can't be used here. Since 0c24995f0 it points at the lobby car while the player
    /// is in the lobby, so using it from the floor rides back up and leaves the escort behind.
    /// </summary>
    private static Task LeaveMissionAreaByFloorDoor(ScenarioContext context, HeadlessPlayer player, string nextBriefing) =>
        LeaveMissionAreaByFloorDoor(context, player, () => player.WaitForTextAsync(nextBriefing, TimeSpan.FromSeconds(3)));

    /// <summary>As above, done when <paramref name="left"/> holds (an escort goal, say) rather than on a briefing.</summary>
    private static Task LeaveMissionAreaByFloorDoor(ScenarioContext context, HeadlessPlayer player, Func<bool> left) =>
        LeaveMissionAreaByFloorDoor(context.Server, player, left);

    /// <summary>For a scenario that restarted its server: the staging line comes from the server now running.</summary>
    private static Task LeaveMissionAreaByFloorDoor(ServerInstance server, HeadlessPlayer player, Func<bool> left) =>
        LeaveMissionAreaByFloorDoor(server, player, () => player.WaitUntilAsync(left, "ride down from the floor", TimeSpan.FromSeconds(3)));

    private static Task LeaveMissionAreaByFloorDoor(ScenarioContext context, HeadlessPlayer player, Func<Task> arrived) =>
        LeaveMissionAreaByFloorDoor(context.Server, player, arrived);

    private static Task LeaveMissionAreaByFloorDoor(ServerInstance server, HeadlessPlayer player, Func<Task> arrived) =>
        LeaveMissionAreaByFloorDoor(server.DebugLog, player, arrived);

    /// <summary>The staging line and elevator rides are read from <paramref name="log"/> (one server's, or two across a restart).</summary>
    private static async Task LeaveMissionAreaByFloorDoor(Func<string> log, HeadlessPlayer player, Func<Task> arrived)
    {
        Match site = Regex.Matches(log(),
            @"\[MISSION\] Phase \d+ at a .* floor in .* \([-\d.]+,[-\d.]+,[-\d.]+\), elevator ([0-9a-f]+) at ([-\d.]+),([-\d.]+),([-\d.]+), ").Last();
        double Coordinate(int group) => double.Parse(site.Groups[group].Value, System.Globalization.CultureInfo.InvariantCulture);
        int Rides() => Regex.Matches(log(), @"\[MISSION\] Elevator: to ").Count;
        int ridesBefore = Rides(), waypointsBefore = 0;
        await MoveForMissionTest(player, Coordinate(2), Coordinate(3), Coordinate(4));
        // The ride waits for the escort: a follower walks to the player and must be within reach of the door, so press
        // again until the next phase's briefing arrives. Once the car has gone down, a phase that waits for the player to
        // leave still needs them out of the lobby: follow the fresh waypoint (now the public way out) once.
        string door = WireFormat.ToHex(Convert.FromHexString(site.Groups[1].Value));
        bool walkedOut = false;
        int rodeAt = -1;
        for (int attempt = 0; ; attempt++)
        {
            if (Rides() == ridesBefore) { waypointsBefore = player.Received("80 9e 00").Count; player.SendRpc($"80 c8 {door} 03 00"); }
            else if (rodeAt < 0) rodeAt = attempt;
            // An escort or briefing usually lands with the ride. If the phase is still waiting a few seconds later, the
            // lobby's own waypoint (the public way out) has followed the one that pointed back upstairs: walk out by it.
            else if (!walkedOut && attempt - rodeAt >= 2 && player.Received("80 9e 00").Count > waypointsBefore)
            { walkedOut = true; await LeaveMissionArea(player); }
            try
            {
                await arrived();
                return;
            }
            catch (TimeoutException) when (attempt < 14)
            {
            }
        }
    }

    private static Task LeaveMissionArea(HeadlessPlayer player)
    {
        byte[] waypoint = player.Received("80 9e 00").Last().Bytes;
        double x = BitConverter.ToDouble(waypoint, 3);
        double y = BitConverter.ToDouble(waypoint, 11);
        double z = BitConverter.ToDouble(waypoint, 19);
        // The phase can advance before the teleport acknowledgment. Keep its briefing in the receive cursor.
        player.SendChat(FormattableString.Invariant($"?tp {x} {y} {z} 0 0 0"));
        // Generated interior-door proximity is not departure. Use the actual static door RPC;
        // authored sites continue to use their existing crossing predicate.
        player.SendRpc($"80 c8 {WireFormat.ToHex(waypoint.Skip(31).Take(4).ToArray())} 03 00");
        return Task.CompletedTask;
    }

    private static Task EnterMissionArea(ScenarioContext context, HeadlessPlayer player) => EnterMissionArea(context.Server, player);

    private static async Task EnterMissionArea(ServerInstance server, HeadlessPlayer player)
    {
        // The waypoint is the elevator door on the target floor, sometimes outside the site's area bounds.
        // Teleporting there bypassed the ride ("already on that floor"), left followers behind, and could
        // leave deadline clocks unstarted. Travel from the street, wait for the actual ride, then enter.
        Match site = Regex.Matches(server.DebugLog(),
            @"\[MISSION\] Phase \d+ at a .* floor in .* \(([-\d.]+),([-\d.]+),([-\d.]+)\), elevator .*; (?:street door|lobby car [\da-fA-F]+) at ([-\d.]+),([-\d.]+),([-\d.]+)")
            .LastOrDefault() ?? throw new InvalidDataException("No mission floor and lobby coordinates in the staging log.");
        double Coordinate(int group) => double.Parse(site.Groups[group].Value, System.Globalization.CultureInfo.InvariantCulture);
        await MoveForMissionTest(player, Coordinate(4), Coordinate(5), Coordinate(6));
        if (Math.Abs(Coordinate(2) - Coordinate(5)) > 150)
        {
            int rides = Regex.Matches(server.DebugLog(), @"\[MISSION\] Teleported to ").Count;
            player.SendChat("?missionfloor");
            await player.WaitUntilAsync(() => Regex.Matches(server.DebugLog(), @"\[MISSION\] Teleported to ").Count > rides,
                "elevator ride completes before entering the mission area", TimeSpan.FromSeconds(10));
        }
        await MoveForMissionTest(player, Coordinate(1), Coordinate(2), Coordinate(3));
    }

    private static async Task DefeatMissionNpc(HeadlessPlayer player, ViewCreation npc)
    {
        byte[] position = npc.Attributes["Position"];
        await MoveForMissionTest(player, BitConverter.ToDouble(position, 0) + 100, BitConverter.ToDouble(position, 8),
            BitConverter.ToDouble(position, 16));
        player.SendChat("?weaken 1");
        player.SendRpc("3d 01");
        player.SendRpc($"41 {MissionNpcId(npc)}");
        await player.WaitForRpcAsync("81 19", TimeSpan.FromSeconds(30));
    }
}
