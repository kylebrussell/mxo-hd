using hds;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// Stock-client check for templates whose stored record ends before the IS-cost field (docs/ABILITY-ZERO-FILLED-COSTS.md):
/// Stealth Awareness 156 cast at rest and Wooden Stake Attack 207 on a landed close-combat round should spend no IS.
/// Same outdoor stand, dummy and stock Wooden Stake item as ability-parity-starter-exile-weapon-requests.
/// </summary>
public sealed class ZeroFilledCostsMode : NativeQaMode
{
    private const int Level = 19, X = 17000, Y = 495, Z = 2300, DummyX = 17200;
    internal static readonly ushort[] Rows = { 156, 207 };
    private static readonly ushort[] Loadout = new ushort[] { 2, 17 }.Concat(Rows)
        .SelectMany(id => AbilityPrerequisites.Current.Closure(id).Keys.Append(id)).Distinct().Order().ToArray();

    public override string Name => "ability-parity-zero-filled-costs";
    public override NativeQaModePlan Plan { get; } = new(Loadout, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={X},y={Y},z={Z},rotation=64,healthC=5000,healthM=5000,innerStrC=1000,innerStrM=1000 WHERE charId=110",
            $"UPDATE char_abilities SET level=LEAST(level,{Level}) WHERE char_id=110",
            "DELETE FROM inventory WHERE charId=110 AND (slot<97 OR slot IN (105,107)); " +
                "INSERT INTO inventory(charId,goid,slot,count,purity) VALUES (110,2504,1,4,0)"
        }, DevCommands: true, hotbarAbilities: Rows, hotbarWithdraw: true, testMobFixture: "awakened-power-shot-cap.csv",
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0",
            [CombatFixtureWeapons.DisengageMode] = "1"
        }, extraQaMetadata: new() { ["ScopedStockRows"] = "156,207", ["NativeCloseableRows"] = 0 },
        readyMessages: new[]
        {
            $"Level {Level}, IS 1000/1000. CSR ({X},{Y},{Z}) faces the unarmed Melee Dummy at ({DummyX},{Y},{Z}). Page 2: slot 1 Stealth Awareness (156), slot 2 Wooden Stake Attack (207), slot 3 Withdraw. The Wooden Stake item is in bag slot 1.",
            "1. At rest, press slot 1 (Stealth Awareness). Expect the Stealth Detection buff record and 15 s reuse, [ABILITY-COST] char=110 ability=156 paid=0 IS=1000->1000, and the IS bar stays full. Before this change it paid 20.",
            "2. Start Close Combat from Melee Dummy's right-click menu, keep it selected and press slot 2 (Wooden Stake). On the landed round expect [COMBAT] Wooden Stake Attack and [ABILITY-COST] ability=207 paid=0; IS stays 1000. Use ?cd stop to end the fight.",
            "3. Record PASS/FAIL per row with the DebugLog [ABILITY-COST] lines, the PacketLog own-view IS (attribute 25) values and the full head. The full list of affected rows is in docs/ABILITY-ZERO-FILLED-COSTS.md."
        });

    public override Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        string root = context.RepositoryRoot!;
        SectorProperties.Load(Path.Combine(root, "data", "sector_properties.csv"));
        NavMesh.UseDirectory(Path.Combine(root, "data", "navmesh"));
        foreach (int x in new[] { X, DummyX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && Math.Abs(stand.floorY + 95 - Y) < 1,
                $"Outdoor cost test stand ({x},{Y},{Z})");
        foreach (ushort id in Rows)
            Check.Equal((ushort)0, AbilityCosts.Cost(id), $"{id} has no stored IS cost");
        return Task.FromResult(Array.Empty<byte>());
    }
}
