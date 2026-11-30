using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    internal static readonly IReadOnlyDictionary<string, string> MissionNpcApproachEnvironment =
        new Dictionary<string, string>(StillNpcs) { ["MXO_DEV_COMMANDS"] = "1", ["MXO_MISSION_SITE_QA_SEED"] = "399913" };

    private static readonly Regex ApproachReply = new(
        @"beside '(?<name>[^']+)' \(npc (?<npc>\d+), goal (?<goal>[^)]+)\) at (?<x>-?\d+),(?<y>-?\d+),(?<z>-?\d+) sector (?<s>[0-9a-f]+) region (?<r>[0-9a-f]+) polygon (?<p>[0-9a-f]+)");

    // ?missionnpc from the street to an indoor mission NPC: the own-view teleport names the indoor polygon the stand is on,
    // the stand is on the NPC's floor a step away, and the ordinary Talk then works with no other movement.
    private static async Task MissionNpcApproachScenario(ScenarioContext context)
    {
        LoadSweepWorldData(context.RepositoryRoot);
        HeadlessPlayer player = await context.AddPlayerAsync(PrimaActorSeed("Approach", 3, 17000, 2300, 50) with
            { Y = 495, DistrictId = 1, District = "slums" });
        await player.EnterWorldAsync();

        player.SendChat("?missionnpc");
        await player.WaitForTextAsync("?missionnpc refused: no active mission");

        player.SendRpc("80 94 05 00 03");
        await player.WaitForTextAsync("Npc Approach Fixture");
        await player.WaitForRpcAsync("80 97 05 00");
        player.SendRpc("80 98 06 00 00 00 01 02 00");
        await player.WaitForRpcAsync("80 99");
        player.SendRpc("80 9b 07 00 01");
        await player.WaitForRpcAsync("80 9c");

        player.SendChat("?missionnpc goal 2");
        await player.WaitForTextAsync("?missionnpc refused: goal 2 is not open");

        await ApproachAndCheck(context, player, "", "Guide", 1, "1:Talk");
        var guide = await SweepNpcInPlace(context, player, 1);
        player.SendRpc($"80 c7 {MissionNpcId(guide)} 09 00");
        await player.WaitForRpcAsync("80 a0 01 06 00 01");

        await ApproachAndCheck(context, player, " goal 2", "Target", 2, "2:Defeat");
        player.SkipReceived();
        player.SendRpc("80 a6");
        await player.WaitForRpcAsync("80 a2 08");
    }

    private static async Task ApproachAndCheck(ScenarioContext context, HeadlessPlayer player, string args, string name, ushort npc, string goal)
    {
        int views = player.World.ViewSnapshot().Count;
        player.SkipReceived();
        player.SendChat("?missionnpc" + args);
        var reply = await player.WaitForTextAsync($"beside '{name}'");
        var m = ApproachReply.Match(Encoding.ASCII.GetString(reply.Bytes));
        Check.That(m.Success, "Approach reply names the stand and nav place");
        Check.Equal(npc.ToString(CultureInfo.InvariantCulture), m.Groups["npc"].Value, "Approached NPC id");
        Check.Equal(goal, m.Groups["goal"].Value, "Approached goal");
        double sx = double.Parse(m.Groups["x"].Value), sy = double.Parse(m.Groups["y"].Value), sz = double.Parse(m.Groups["z"].Value);
        ushort sector = Convert.ToUInt16(m.Groups["s"].Value, 16), region = Convert.ToUInt16(m.Groups["r"].Value, 16),
            polygon = Convert.ToUInt16(m.Groups["p"].Value, 16);

        var mob = (await MervFollowupCheckpoint(context, player)).Mobs.Single(x => x.Npc == npc);
        Check.That(Math.Abs(sy - mob.Y) < 150, "The stand is on the NPC's floor");
        double reach = Math.Sqrt((sx - mob.X) * (sx - mob.X) + (sz - mob.Z) * (sz - mob.Z));
        Check.That(reach <= 170, $"The stand is a step from the NPC ({reach:0} units)");
        Check.That(NavMesh.Locate(1, sx, sy, sz, out var at) && at.indoors && at.sector == sector && at.region == region,
            "The named place is the indoor nav place under the stand");

        // The own-view teleport record 02 00 01 1c <id> <sector> <region> <polygon> carries the same place.
        byte[] marker = { 0x02, 0x00, 0x01, 0x1c };
        await player.WaitUntilAsync(() => player.World.ViewSnapshot().Skip(views).Any(v => IndexOf(v, marker) >= 0),
            "own-view teleport", TimeSpan.FromSeconds(10));
        byte[] section = player.World.ViewSnapshot().Skip(views).Last(v => IndexOf(v, marker) >= 0);
        int i = IndexOf(section, marker) + 5;
        Check.Equal(sector, BitConverter.ToUInt16(section, i), "Teleport sector");
        Check.Equal(region, BitConverter.ToUInt16(section, i + 2), "Teleport region");
        Check.Equal(polygon, BitConverter.ToUInt16(section, i + 4), "Teleport polygon");
    }

    private static int IndexOf(byte[] haystack, byte[] needle)
    {
        for (int i = 0; i + needle.Length <= haystack.Length; i++)
            if (haystack.AsSpan(i, needle.Length).SequenceEqual(needle)) return i;
        return -1;
    }

    // The NPC's current view without moving the player (SweepNpc moves beside it first).
    private static async Task<ViewCreation> SweepNpcInPlace(ScenarioContext c, HeadlessPlayer p, ushort npc)
    {
        ViewCreation? current = null;
        await p.WaitUntilAsync(() =>
        {
            var state = MervFollowupCheckpoint(c, p).GetAwaiter().GetResult();
            var mob = state.Mobs.Single(m => m.Npc == npc);
            mob.Name = Encoding.ASCII.GetString(Encoding.ASCII.GetBytes(mob.Name).Take(32).ToArray()).TrimEnd('\0');
            try { current = ZionAfter1212FollowerReadiness.CurrentNpc(p.World.CurrentOwnViewLife(), p.Handle, mob, state.Instance); }
            catch (InvalidDataException) { return false; }
            return current != null;
        }, "current owned NPC beside the stand", TimeSpan.FromSeconds(15));
        return current!;
    }
}
