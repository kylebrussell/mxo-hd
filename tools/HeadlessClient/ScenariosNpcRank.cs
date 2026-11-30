using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// NPCRank from the retail spawns: the Chopper Jumpers by Mara's Chopper hideout spawn as rank 2 (tough), as every
    /// capture shows them, and a level 2 player's kill of a level 1 Jumper pays 675, the captured 135 x 5 (luizoe). The
    /// Chopper Runners stay rank 3 (weakling, 335 at that level). ?progression kill 1 2 pays the same.
    /// </summary>
    private static async Task NpcRankToughKill(ScenarioContext context)
    {
        var p = await context.AddPlayerAsync(OpenWorldFirstLevelFixture.Seed with
        {
            Handle = "RankKiller", X = 18249, Z = 61687, Level = 2, Experience = 1000,
            Health = 200, MaxHealth = 200, InnerStrength = 103, MaxInnerStrength = 103
        });
        await p.EnterWorldAsync();
        ViewCreation? jumper = null;
        await p.WaitUntilAsync(() => (jumper = p.ViewsOfGoid(599).Where(v => v.Name == "Chopper Jumper" && v.Attributes.TryGetValue("Position", out var pos) && pos.Length == 24)
            .OrderBy(v => Math.Abs(BitConverter.ToDouble(v.Attributes["Position"], 0) - 18049) + Math.Abs(BitConverter.ToDouble(v.Attributes["Position"], 16) - 61687)).FirstOrDefault()) != null,
            "a Chopper Jumper", TimeSpan.FromSeconds(20));
        Check.Equal((byte)2, jumper!.Attributes["NPCRank"][0], "Chopper Jumper spawns as retail's rank 2 (tough)");
        var runner = p.ViewsOfGoid(599).FirstOrDefault(v => v.Name == "Chopper Runner");
        if (runner != null) Check.Equal((byte)3, runner.Attributes["NPCRank"][0], "Chopper Runner spawns as retail's rank 3 (weakling)");

        byte[] at = jumper.Attributes["Position"];
        var point = OpenWorldFirstLevelFixture.Approach(new[] { BitConverter.ToDouble(at, 0), BitConverter.ToDouble(at, 8), BitConverter.ToDouble(at, 16) });
        await MoveForMissionTest(p, point.x, point.y, point.z);
        uint tough = KillExperience.ForKill(1, 2, KillExperience.ToughMultiplier);
        Check.Equal(675u, tough, "Captured tough kill at level 2");
        p.SendRpc("3d 01"); p.SendRpc($"40 {Le(jumper.ViewId)} {Le((ushort)jumper.SpawnId)} 00 00 00 00 00 00 00");
        await p.WaitForRpcAsync(r => OpenWorldFirstLevelFixture.FightingGain(r.Bytes, tough), "tough kill XP", TimeSpan.FromSeconds(150));
        Check.Equal(1000L + tough, await context.Database.LongAsync("SELECT exp FROM characters WHERE charId=" + p.CharId), "Tough kill saved");

        p.SendChat("?progression kill 1 2");
        await p.WaitForTextAsync("Kill XP for a level 1 tough at level 2: 675.");
        Check.Equal(0, p.World.Problems.Count, "Protocol parser clean");
    }
}
