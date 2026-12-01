using hds;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// Loot gear with purity and stability (docs/NPC-LOOT.md): kill the Melee Dummy, then ?lootroll prints the tally of 20
/// rolled corpses and loads sample gear into the open corpse window, to check quality in the window and the bag.
/// </summary>
public sealed class LootGearRollMode : NativeQaMode
{
    private const int Level = 50, X = 17000, Y = 495, Z = 2300, DummyX = 17200;

    public override string Name => "loot-gear-roll";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2, 17 }, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={X},y={Y},z={Z},rotation=64,healthC=5000,healthM=5000 WHERE charId=110",
            "DELETE FROM inventory WHERE charId=110 AND slot BETWEEN 1 AND 96"
        }, DevCommands: true, testMobFixture: "awakened-power-shot-cap.csv",
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0", [CombatFixtureWeapons.DisengageMode] = "1" },
        readyMessages: new[]
        {
            $"Level {Level}, empty bag. CSR ({X},{Y},{Z}) faces the unarmed Melee Dummy at ({DummyX},{Y},{Z}).",
            "1. Kill the Melee Dummy with ordinary combat. Its corpse window opens with the live roll; note what it holds.",
            "2. With that window open, type ?lootroll 20 (or ?lootroll 20 <level>). Chat prints the tally for 20 rolled corpses: corpses holding each family (expect roughly code bit 9, weapon 3, clothing 3, health pill 2, exile weapon 1-2, tool 1, fragment 0-1, about 5 with none), Code Bit tiers, and gear purity P1/P2 and stability S1-S4, then up to six gear lines with their quality.",
            "3. The corpse window reopens with up to four sample gear items (one per family). Hover each row: the tooltip should show its Purity and Stability as printed. Take All, then hover the items in the bag: same Purity and Stability. ServerLog: [LOOT-ROLL] and [LOOT] Take All committed.",
            "4. Optional: relog and hover the items again; the bag keeps their quality. Record PASS/FAIL with the tally lines, tooltips and the full head."
        });
}
