using System.Text.Json;
using hds;

namespace hds.Tests;

/// <summary>NPC gun pacing comes from research/combat/measure_npc_gun_pacing.py, not the bare ReuseTimer.</summary>
public class NpcGunPacingTests
{
    private static JsonElement Measured()
    {
        string root = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(root, "research", "combat", "npc-gun-pacing.json")))
            root = Path.GetDirectoryName(root)!;
        return JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "research", "combat", "npc-gun-pacing.json"))).RootElement;
    }

    [Fact]
    public void TheNpcShotDelayIsTheMeasuredRetailLag()
    {
        var measured = Measured();
        Assert.True(measured.GetProperty("npc_intervals").GetInt32() >= 300, "enough retail NPC shot intervals");
        double lagMs = measured.GetProperty("npc_median_minus_reuse_s").GetDouble() * 1000;
        Assert.InRange(lagMs, RangedWeapons.NpcShotDelayMs - 100, RangedWeapons.NpcShotDelayMs + 100);
    }

    [Theory]
    [InlineData(2565u)] // Redpill Special, 4.5 s
    [InlineData(692u)]  // AutomaticRifle1, 3.5 s
    public void NpcsFireAHalfSecondAfterTheReuseTimer(uint gun)
    {
        Assert.Equal(RangedWeapons.FireIntervalMs(gun) + 500, RangedWeapons.NpcFireIntervalMs(gun));
        // A fight timer ticking at that interval may land slightly early; the cooldown leaves it room but not a second shot.
        Assert.InRange(RangedWeapons.NpcShotCooldownSeconds(gun) * 1000, RangedWeapons.NpcFireIntervalMs(gun) - 300, RangedWeapons.NpcFireIntervalMs(gun) - 100);
    }
}
