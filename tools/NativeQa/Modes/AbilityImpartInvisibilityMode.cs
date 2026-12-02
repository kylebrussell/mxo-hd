using hds;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// Read-only native QA for Impart Invisibility (366) team-only refusal (80 ba 32 NotGroupTarget),
/// stock 81 67 success/already-invisible lines (0xc60001a8/0xc60002bd/0xc60020c1), and Smoke Bomb (364)
/// missing Invisibility Belt line (0xc60027fc).
/// </summary>
public sealed class AbilityImpartInvisibilityMode : NativeQaMode
{
    private const int Level = 50, X = 17000, Y = 495, Z = 6650;
    private const int EnemyX = 17000, EnemyZ = 6400;
    private const int FriendX = 17250, FriendZ = 6650;
    private const int OtherX = 16750, OtherZ = 6650;
    private const ushort ImpartInvisibility = Stealth.ImpartInvisibilityAbility;
    private const ushort SmokeBomb = SpyGroundBombs.SmokeBomb;
    private const ushort SpyStyle = CombatStyles.SpyStyle;

    private static readonly ushort[] PlayerLoadout = DisablingShotMode.Closure(
        2, 17, ImpartInvisibility, SmokeBomb, SpyStyle).Order().ToArray();

    public override string Name => "ability-impart-invisibility";

    public override NativeQaModePlan Plan { get; } = new(
        PlayerLoadout, X, Z, Array.Empty<string>(),
        new[]
        {
            // Ensure CSR110 does NOT carry an Invisibility Belt (GOID 460) so Smoke Bomb triggers 0xc60027fc.
            "DELETE FROM inventory WHERE charId=110 AND goid=460"
        },
        new[]
        {
            PvpOpponentsFixture.NativeSql,
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={X},y={Y},z={Z},rotation=128,alignment=3,pvpflag=1,healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000 WHERE charId=110",
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={EnemyX},y={Y},z={EnemyZ},rotation=0,alignment=1,pvpflag=1,healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000 WHERE charId=6114",
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={FriendX},y={Y},z={FriendZ},rotation=64,alignment=3,pvpflag=0,healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000 WHERE charId=6111",
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={OtherX},y={Y},z={OtherZ},rotation=192,alignment=3,pvpflag=0,healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000 WHERE charId=6113",
            $"UPDATE char_abilities SET level={Level} WHERE char_id=110",
            "DELETE FROM char_abilities WHERE char_id IN (6111,6113,6114)"
        },
        DevCommands: false,
        hotbarAbilities: new ushort[] { ImpartInvisibility, SmokeBomb, SpyStyle },
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0",
            ["MXO_PVP_SERVER"] = "1",
            ["MXO_PVP_MAX_SAFE_LEVEL"] = "15"
        },
        readyMessages: new[]
        {
            $"Read-only L{Level} ({PlayerLoadout.Sum(AbilityMemory.Cost)}/{AbilityMemory.ForLevel(Level)} mem). CSR110 ({X},{Y},{Z}) carries NO Invisibility Belt (GO460), hotbar 1 Impart Invisibility (366), 2 Smoke Bomb (364), 3 Spy Style (1011). QAEnemy (2.5 m north, hostile), QAOther (2.5 m west, friendly non-teammate), QAFriend (2.5 m east, invites CSR110 to team on login).",
            "1. Before accepting QAFriend's team invite: select QAEnemy and press slot 1 (366) -> 'Target is not a group member.' (80 ba 6e 01 00 00 20 00, zero BROADCAST, no cast bar, QAEnemy stays visible); select QAOther and press slot 1 (366) -> 'Target is not a group member.' (80 ba 32, zero BROADCAST).",
            "2. Accept QAFriend's team invite, select QAFriend, and press slot 1 (366) -> 1.5 s cast -> 'You turn QAFriend invisible!' (81 67 0xc60001a8 ability=629 [0]; QAFriend gets 0xc60002bd and fades invisible).",
            "3. Wait 10 s reuse and press slot 1 (366) on invisible QAFriend -> 'QAFriend is already invisible.' (81 67 0xc60020c1 ability=629 [0] + silent 80 ba 10, zero BROADCAST).",
            "4. Press slot 3 (Spy Style 1011), then slot 2 (Smoke Bomb 364) -> after cast + 0.5 s callback: 'You need an Invisibility Belt for Smoke Bomb to trigger your invisibility.' (81 67 0xc60027fc ability=364 [0], zero BROADCAST)."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var server = context.ActualServer ?? throw new InvalidOperationException("Disposable server required.");
        var enemy = await HeadlessPlayer.LoginAsync(context.Address, "QAEnemy", "QAEnemy", stockCharacterLoad: true);
        context.Helpers.Add("QAEnemy", enemy);
        await PvpOpponentsFixture.EnterAsync(enemy);

        var other = await HeadlessPlayer.LoginAsync(context.Address, "QAOther", "QAOther", stockCharacterLoad: true);
        context.Helpers.Add("QAOther", other);
        await other.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(server, other);

        var friend = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend", stockCharacterLoad: true);
        context.Helpers.Add("QAFriend", friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(server, friend);

        if (context.StockProbe is null)
            _ = StarterTeamPatcherUpgradeRadiusMode.InviteNativeAsync(friend, server);
        return Array.Empty<byte>();
    }
}
