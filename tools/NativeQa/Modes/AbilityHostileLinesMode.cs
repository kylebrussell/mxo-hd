using hds;
using HeadlessClient;
using MxoHd.PacketResearch;
using static NativeQa.Modes.StarterConcealedShotTargetingMode;

namespace NativeQa.Modes;

public sealed class AbilityHostileLinesMode : NativeQaMode
{
    private const int Level = 50, X = 21550, EnemyX = 21750, Y = 1095, Z = 16150;
    private const ushort HackerStyle = CombatStyles.HackerStyle;                   // 1006
    private const ushort Slow1 = 86;
    private const ushort SpyStyle = CombatStyles.SpyStyle;                         // 1112
    private const ushort NeuroDart = MasterKnifeThrowerBatch.NeuroDart;            // 141
    private const ushort Handguns = CombatStyles.Handguns;                         // 129
    private const ushort PistolExecution = DualPistolExecutionQa.AbilityId;        // 502

    private static readonly ushort[] PlayerLoadout = DisablingShotMode.Closure(
        2, 17, SpyStyle, NeuroDart, Handguns, PistolExecution).Order().ToArray();

    private static readonly ushort[] EnemyLoadout = DisablingShotMode.Closure(
        2, 17, HackerStyle, Slow1, SpyStyle, NeuroDart).Order().ToArray();

    public override string Name => "ability-hostile-lines";

    public override NativeQaModePlan Plan { get; } = new(
        PlayerLoadout, X, Z, Array.Empty<string>(),
        new[]
        {
            CombatFixtureLoadout.SeedWeaponsFor(CombatFixtureWeapons.DualHandguns),
            $"INSERT INTO inventory(charId,goid,slot,count,purity) VALUES (110,{CombatFixtureWeapons.DualHandguns},{CombatFixtureWeapons.HandSlot},1,0)"
        },
        new[]
        {
            PvpOpponentsFixture.NativeSql,
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},y={Y},z={Z}," +
                "healthC=12000,healthM=12000,innerStrC=2000,innerStrM=2000 WHERE charId IN (110,6114)",
            $"UPDATE characters SET x={X},rotation={MobAggro.YawTowards(X, Z, EnemyX, Z)} WHERE charId=110",
            $"UPDATE characters SET x={EnemyX},rotation={MobAggro.YawTowards(EnemyX, Z, X, Z)} WHERE charId=6114",
            $"UPDATE char_abilities SET level={Level} WHERE char_id=110",
            "DELETE FROM char_abilities WHERE char_id=6114",
            "INSERT INTO char_abilities (char_id,slot,ability_id,level,is_loaded) VALUES " +
                string.Join(",", EnemyLoadout.Select((id, slot) => $"(6114,{400 + slot},{AbilityMessages.AbilityGameObject(id)},{Level},1)"))
        },
        DevCommands: true,
        hotbarAbilities: new[] { SpyStyle, NeuroDart, Handguns, PistolExecution },
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0",
            ["MXO_PVP_SERVER"] = "1", ["MXO_PVP_MAX_SAFE_LEVEL"] = "15",
            ["MXO_SIMULACRUM_QA_HOLD_IS"] = "1",
            ["MXO_FREECAST_VIRAL_QA"] = "1",
            ["MXO_FREECAST_VIRAL_QA_ATTACK15"] = "32766",
            ["MXO_FREECAST_VIRAL_QA_DEFENSE15"] = "0",
            [DualPistolExecutionQa.Mode] = "1"
        },
        readyMessages: new[]
        {
            $"Level {Level}, {PlayerLoadout.Sum(AbilityMemory.Cost)}/{AbilityMemory.ForLevel(Level)} memory, dual handguns 2496 equipped. CSR ({X},{Y},{Z}) faces QAEnemy ({EnemyX},{Y},{Z}). Hotbar: 1=Spy Style (1112), 2=Neuro-Dart (141), 3=Handguns (129), 4=Dual Pistol Execution (502).",
            """Step 1 (Slow 1.0 target line): Submit {"actor":"QAEnemy","action":"cast","target":"CSR_Tester","ability":86} -> "QAEnemy's Slow 1.0 has slowed your movement speed!" (81 67 0x7c000198 [-50, 0]).""",
            """Step 2 (Neuro-Dart both directions): Select slot 1 (Spy Style), /target QAEnemy, cast slot 2 (Neuro-Dart) -> "You have forced QAEnemy to slow down!" (81 67 0x7a00003a [-57, 0]). Then submit {"actor":"QAEnemy","action":"cast","target":"CSR_Tester","ability":141} -> "QAEnemy has forced you to slow down!" (81 67 0x7a000039 [-57, 0], retail Vector28:33986).""",
            """Step 3 (Dual Pistol Execution both procs): Select slot 3 (Handguns), type ?pistolproc both, cast slot 4 on QAEnemy -> BOTH lines with real negative deltas: "Your Dual Pistol Execution modifies QAEnemy's ballistic defense by -31!" (0xc600284a [-31, 0]) and "...melee accuracy by -27!" (0xc6002846 [-27, 0]).""",
            """Step 4 (Single-proc isolation): Wait 10 s reuse, type ?pistolproc 522, cast slot 4 on QAEnemy -> ONLY "...melee accuracy by -27!" (0xc6002846 [-27, 0]) and NO ballistic defense line (0xc600284a)."""
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var enemy = await HeadlessPlayer.LoginAsync(context.Address, "QAEnemy", "QAEnemy", stockCharacterLoad: true);
        context.Helpers.Add("QAEnemy", enemy);
        await PvpOpponentsFixture.EnterAsync(enemy);
        enemy.SendRpc("80 b9 ee 03 00 00");
        await enemy.WaitForRpcAsync(r => ManageBonusRecord.TryDecode(r.Bytes, out var m) &&
            m is { SourceId: HackerStyle, TargetId: 342, AddRemoveType: 0 }, "QAEnemy Hacker Style ready");
        return Array.Empty<byte>();
    }
}
