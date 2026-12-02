using hds;

namespace NativeQa.Modes;

public sealed class AbilityOutOfCombatBuffsMode : NativeQaMode
{
    public override string Name => "ability-out-of-combat-buffs";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17, 12, 143, 154 },
        CombatFixtureLoadout.CasterX, CombatFixtureLoadout.CasterZ,
        Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={CombatFixtureLoadout.GroundY},healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000 WHERE charId=110",
            $"DELETE FROM inventory WHERE charId=110 AND slot={CombatFixtureWeapons.HandSlot}"
        },
        DevCommands: false,
        hotbarAbilities: new ushort[] { 1060, 1061, 12 },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            "CSR110 (L50) starts facing peaceful sparring NPC Martial Near (2.5 m west). Hotbar: 1=Operative Upgrade (1060), 2=Soldier Upgrade (1061), 3=Hyper-Speed (12).",
            "Step 1 (Out of combat): Press slot 1 (Operative Upgrade) -> activates normally (80 bc added).",
            "Step 2 (Enter combat): Target Martial Near and initiate Close Combat (enters combat state, ConditionStateFlags 0x00100000).",
            """Step 3 (Deflected in combat): Press slot 2 (Soldier Upgrade) -> 20 IS deducted, 30 s reuse (80 bd 01 25 04 04 00 00 f0 41 01), combat log "Soldier Upgrade may not be used while you are affected by the combat state." (81 67 0xc6002776 [0,0,0,0]); Operative Upgrade stays active and Soldier Upgrade is NOT added.""",
            "Step 4 (Toggle-off & normal buff in combat): Press slot 1 (Operative Upgrade) -> toggles off cleanly with no 0xc6002776; press slot 3 (Hyper-Speed) -> activates normally in combat (0x7c0000e6).",
            "Step 5 (Out of combat recovery): Exit combat, wait for Soldier Upgrade 30 s reuse, press slot 2 (Soldier Upgrade) -> activates normally."
        },
        testMobFixture: "ability-parity-martial-sweep.csv",
        loadAbilityAncestors: true);
}
