using hds;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// Read-only native QA for Taunt (647) next to PvP-hostile players (tempmods.py TauntAggro human branch): the caster gets
/// "Redpills are immune to taunt!" (81 67 0x600000f5) and each hostile player inside the 4 m radius "%2s taunts you."
/// (0xc6001950); QAFar (hostile, 6 m) and QAFriend (same side) get nothing.
/// </summary>
public sealed class AbilityTauntRedpillMode : NativeQaMode
{
    private const int Level = TauntRedpillFixture.Level, Y = PvpOpponentsFixture.Y, Z = PvpOpponentsFixture.Z;
    private const int X = PvpOpponentsFixture.X, EnemyX = X + 200, FarX = X + 600, FriendX = X - 200;
    private static readonly ushort[] PlayerLoadout = TauntRedpillFixture.Abilities;

    public override string Name => "ability-taunt-redpill-lines";

    public override NativeQaModePlan Plan { get; } = new(
        PlayerLoadout, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            PvpOpponentsFixture.NativeSql,
            $"UPDATE characters SET x={X},y={Y},z={Z},rotation=64,alignment=1,pvpflag=1 WHERE charId=110",
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=64,alignment=1,pvpflag=1 WHERE charId=6111",
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={FarX},y={Y},z={Z},rotation=192,alignment=2,pvpflag=1,healthC=5000,healthM=5000 WHERE charId=6112",
            $"UPDATE characters SET x={EnemyX},y={Y},z={Z},rotation=192,alignment=2,pvpflag=1 WHERE charId=6114",
            $"UPDATE char_abilities SET level={Level} WHERE char_id=110"
        },
        DevCommands: false,
        hotbarAbilities: new[] { TauntRedpillFixture.Taunt },
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0",
            ["MXO_PVP_SERVER"] = "1",
            ["MXO_PVP_MAX_SAFE_LEVEL"] = "15"
        },
        readyMessages: new[]
        {
            $"Read-only L{Level} ({PlayerLoadout.Sum(AbilityMemory.Cost)}/{AbilityMemory.ForLevel(Level)} mem). CSR110 at ({X},{Y},{Z}) facing east: QAEnemy (Machine, PvP) 2 m east, QAFar (Machine, PvP) 6 m east (outside Taunt's 4 m radius), QAFriend (Zion) 2 m west. Hotbar 1 = Taunt (647).",
            "1. Clear the target and press slot 1 (Taunt, instant, 10 IS, 10 s reuse) -> CSR chat: \"Redpills are immune to taunt!\" (81 67 17 00 .. .. f5 00 00 60 01 87 02 00 00 ..., %3s=QAEnemy, [0]); QAEnemy's log gets \"CSR_Tester taunts you.\" (81 67 .. 50 19 00 c6 00 87 02 00 00 ...). Exactly one caster line: no line for QAFar or QAFriend, no BROADCAST, no fight starts.",
            "2. Optional: walk until QAFar is within 4 m too and press slot 1 after the 10 s reuse -> two \"Redpills are immune to taunt!\" lines (one per hostile player)."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var server = context.ActualServer ?? throw new InvalidOperationException("Disposable server required.");
        foreach (string handle in new[] { "QAEnemy", "QAFar", "QAFriend" })
        {
            var helper = await HeadlessPlayer.LoginAsync(context.Address, handle, handle, stockCharacterLoad: true);
            context.Helpers.Add(handle, helper);
            await PvpOpponentsFixture.EnterAsync(helper);
            NativeQaReadiness.RequireNoAmbientAggro(server, helper);
        }
        return Array.Empty<byte>();
    }
}
