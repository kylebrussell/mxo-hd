using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// XP keeps accruing at level 50 but stops at the largest total characters.exp (signed int) holds: the gain that
    /// reaches it is credited only up to the cap, and a later gain sends nothing and saves nothing.
    /// </summary>
    private static async Task ExperienceTotalCap(ScenarioContext context)
    {
        var p = await context.AddPlayerAsync(new CharacterSeed("XpCap")
            { Level = 50, Experience = (int)PlayerProgression.ExperienceForLevel(50), Health = 2600, MaxHealth = 2600, InnerStrength = 247, MaxInnerStrength = 247 });
        string where = " WHERE charId=" + p.CharId;
        await p.EnterWorldAsync();
        p.SendChat("?progression nearcap");
        await p.WaitForTextAsync("XP set one short of the 2147483647 cap: 2147483646.");
        Check.Equal(2147483646L, await context.Database.LongAsync("SELECT exp FROM characters" + where), "One short of the cap saved");

        int rpc = p.World.RpcSnapshot().Count;
        p.SendChat("?progression kill");
        await p.WaitForRpcAsync(r => OpenWorldFirstLevelFixture.FightingGain(r.Bytes, 1), "only the 1 XP that fits", TimeSpan.FromSeconds(10));
        Check.Equal(2147483647L, await context.Database.LongAsync("SELECT exp FROM characters" + where), "Total at the cap");

        rpc = p.World.RpcSnapshot().Count;
        p.SendChat("?progression kill");
        await p.WaitForTextAsync("Kill XP for a level 50 weakling at level 50");
        Check.Equal(0, p.World.RpcSnapshot().Skip(rpc).Count(r => r.Bytes.Length > 1 && r.Bytes[0] == 0x80 && (r.Bytes[1] == 0xe6 || r.Bytes[1] == 0xe5)), "Nothing more past the cap");
        Check.Equal(2147483647L, await context.Database.LongAsync("SELECT exp FROM characters" + where), "Total stays at the cap");
        Check.Equal(50L, await context.Database.LongAsync("SELECT level FROM characters" + where), "Still level 50");
        Check.Equal(0, p.World.Problems.Count, "Protocol parser clean");
    }
}
