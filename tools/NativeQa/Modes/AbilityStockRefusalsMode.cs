using hds;
using HeadlessClient;
using MxoHd.PacketResearch;

namespace NativeQa.Modes;

/// <summary>Stock 80 ba single-cause refusals (DisabledByVirus 4, NotFriendlyTarget 28, NotDeadFriendlyTarget 29, TargetOutOfRange 34).</summary>
public sealed class AbilityStockRefusalsMode : NativeQaMode
{
    private const int Level = 50, X = 17000, Y = 495, Z = 6400;
    private const ushort RepairRsi = 77, Rejuvenate = 416, HyperSpeed = 12;
    private const ushort HackerStyle = CombatStyles.HackerStyle, UpgradeAttacks = 314, VectorVirus = 355;

    private static readonly ushort[] PlayerLoadout = DisablingShotMode.Closure(
        2, 17, RepairRsi, Rejuvenate, HyperSpeed).Order().ToArray();

    private static readonly ushort[] EnemyLoadout = DisablingShotMode.Closure(
        2, 17, HackerStyle, UpgradeAttacks, VectorVirus).Order().ToArray();

    public override string Name => "ability-stock-refusals";

    public override NativeQaModePlan Plan { get; } = new(
        PlayerLoadout, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            PvpOpponentsFixture.NativeSql,
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},y={Y},healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000 WHERE charId IN (110,6111,6114)",
            $"UPDATE characters SET x={X},z={Z},rotation=64 WHERE charId=110",
            $"UPDATE characters SET x={X + 200},z={Z},rotation=192 WHERE charId=6114",
            $"UPDATE characters SET x={X},z={Z + 200},alignment=1,pvpflag=1,rotation=128 WHERE charId=6111",
            $"UPDATE char_abilities SET level={Level} WHERE char_id=110",
            "DELETE FROM char_abilities WHERE char_id=6114",
            "INSERT INTO char_abilities (char_id,slot,ability_id,level,is_loaded) VALUES " +
                string.Join(",", EnemyLoadout.Select((id, slot) => $"(6114,{400 + slot},{AbilityMessages.AbilityGameObject(id)},{Level},1)"))
        },
        DevCommands: false,
        hotbarAbilities: new[] { RepairRsi, Rejuvenate, HyperSpeed },
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0",
            ["MXO_PVP_SERVER"] = "1",
            ["MXO_PVP_MAX_SAFE_LEVEL"] = "15"
        },
        readyMessages: new[]
        {
            $"Read-only L{Level} ({PlayerLoadout.Sum(AbilityMemory.Cost)}/{AbilityMemory.ForLevel(Level)} mem). Hotbar: 1=Repair RSI 1.0 (77), 2=Rejuvenate (416), 3=Hyper-Speed (12). QAEnemy (Hacker Style + Vector 355) stands 2 m east; living QAFriend stands 2 m south.",
            "1. Target QAEnemy and press slot 1 (Repair RSI 1.0) -> \"Target is not a friend.\" (80 ba 4d 00 00 00 6b 1c 00 00 00 ..., no tactic error or BROADCAST).",
            "2. Target QAFriend (alive) and press slot 2 (Rejuvenate) -> \"Target is not a dead friend.\" (80 ba a0 01 00 00 6b 1d 00 00 00 ...).",
            "3. Walk > 20 m west of QAFriend, keep QAFriend targeted, press slot 1 (Repair RSI 1.0) -> \"Target is not in range of this ability.\" (80 ba 4d 00 00 00 6b 22 00 00 00 ...).",
            """4. Return beside QAEnemy and submit {"actor":"QAEnemy","action":"cast","target":"CSR_Tester","ability":355} (Vector Powerless 8.94 s). While Powerless, press slot 3 (Hyper-Speed) -> "This ability has been disabled due to virus." (80 ba 0c 00 00 00 6b 04 00 00 00 ..., no tactic error or BROADCAST)."""
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var friend = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend", stockCharacterLoad: true);
        context.Helpers.Add("QAFriend", friend);
        await friend.EnterWorldAsync();

        var enemy = await HeadlessPlayer.LoginAsync(context.Address, "QAEnemy", "QAEnemy", stockCharacterLoad: true);
        context.Helpers.Add("QAEnemy", enemy);
        await PvpOpponentsFixture.EnterAsync(enemy);
        enemy.SendRpc("80 b9 ee 03 00 00"); // Hacker Style 1006 + Upgrade Attacks 314 -> deterministic Vector hit on CSR110
        await enemy.WaitForRpcAsync(r => ManageBonusRecord.TryDecode(r.Bytes, out var m) &&
            m is { SourceId: HackerStyle, TargetId: 342, AddRemoveType: 0 }, "QAEnemy Hacker Style ready");
        enemy.SendRpc("80 b9 3a 01 00 00"); // Upgrade Attacks 314 (+108 Viral Accuracy)
        await enemy.WaitForRpcAsync(r => ManageBonusRecord.TryDecode(r.Bytes, out var m) &&
            m is { SourceId: UpgradeAttacks, TargetId: 342, AddRemoveType: 0 }, "QAEnemy Upgrade Attacks ready");
        return Array.Empty<byte>();
    }
}
