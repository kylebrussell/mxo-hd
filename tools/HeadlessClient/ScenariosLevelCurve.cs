using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// The whole curve: a fresh level 1 character is raised to one XP short of 50 in one ordinary gain (level 49, every
    /// advice window once: 3, 8, 9, 10, 15), then one kill takes it to 50 with retail's captured level-50 own view, 2,600
    /// max health and 247 max inner strength. A further kill adds XP but no level.
    /// </summary>
    private static async Task LevelCurveToFifty(ScenarioContext context)
    {
        var p = await context.AddPlayerAsync(new CharacterSeed("LevelCurve")
            { Level = 1, Experience = 0, Health = 150, MaxHealth = 150, InnerStrength = 100, MaxInnerStrength = 100 });
        string where = " WHERE charId=" + p.CharId;
        await p.EnterWorldAsync();

        int rpc = p.World.RpcSnapshot().Count, view = p.World.ViewSnapshot().Count;
        p.SendChat("?progression nearlevel 50");
        await p.WaitForTextAsync("XP set one short of level 50");
        await p.WaitUntilAsync(() => p.World.ViewSnapshot().Skip(view).Any(v => v.AsSpan().IndexOf(LevelUpPrefix(49)) >= 0), "own-view level 49", TimeSpan.FromSeconds(10));
        Check.Equal(49L, await context.Database.LongAsync("SELECT level FROM characters" + where), "Level 49 saved");
        Check.Equal(PlayerProgression.ExperienceForLevel(50) - 1, await context.Database.LongAsync("SELECT exp FROM characters" + where), "XP one short of 50");
        var advice = p.World.RpcSnapshot().Skip(rpc).Where(r => r.Bytes.Length > 10 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x8c)
            .Select(r => BitConverter.ToUInt32(r.Bytes, 6)).ToArray();
        Check.Equal("8000002e 80000030 04000531 0400057c 0400057d", string.Join(" ", advice.Select(a => a.ToString("x8"))), "Each advice window once, in level order");

        view = p.World.ViewSnapshot().Count;
        p.SendChat("?progression kill");
        await p.WaitUntilAsync(() => p.World.ViewSnapshot().Skip(view).Any(v => v.AsSpan().IndexOf(LevelUpPrefix(50)) >= 0), "own-view level 50: 2600 / 247", TimeSpan.FromSeconds(10));
        Check.Equal(50L, await context.Database.LongAsync("SELECT level FROM characters" + where), "Level 50 saved");
        Check.Equal(2600L, await context.Database.LongAsync("SELECT healthM FROM characters" + where), "Retail level-50 max health");
        Check.Equal(247L, await context.Database.LongAsync("SELECT innerStrM FROM characters" + where), "Retail level-50 max inner strength");

        long before = await context.Database.LongAsync("SELECT exp FROM characters" + where);
        view = p.World.ViewSnapshot().Count;
        p.SendChat("?progression kill");
        await p.WaitForTextAsync("Kill XP for a level 50 weakling at level 50");
        Check.That(await context.Database.LongAsync("SELECT exp FROM characters" + where) > before, "XP still accrues at the cap");
        Check.Equal(50L, await context.Database.LongAsync("SELECT level FROM characters" + where), "No level past 50");
        Check.That(!p.World.ViewSnapshot().Skip(view).Any(v => v.AsSpan().IndexOf(new byte[] { 0x80, 0x80, 0x83 }) >= 0), "No level-up past the cap");
        p.SendChat("?progression status");
        await p.WaitForTextAsync("next level cap");
        Check.Equal(0, p.World.Problems.Count, "Protocol parser clean");
    }
}
