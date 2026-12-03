using hds;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// Read-only native QA for the stock 81 67 lines that replace two synthetic BROADCASTs: Recall Team Member / Recall
/// Mission Team recipient refusals (ability/hacker/misc.py RecallTeamMember_DirectObject: 0xc6001aa2 in combat,
/// 0xc6001aa5 dead, both naming 382) and every simulacrum summon (ability/hacker/simulacra.py *_Subject: 0xc600011e
/// "You create a simulacra.").
/// </summary>
public sealed class AbilityRecallSummonLinesMode : NativeQaMode
{
    private const int Level = 50, Y = PvpOpponentsFixture.Y, Z = PvpOpponentsFixture.Z;
    private const int X = PvpOpponentsFixture.X, FriendX = PvpOpponentsFixture.FriendX, EnemyX = FriendX - 150, OtherX = X + 300;
    private const ushort RecallTeamMember = RecallSummonLinesFixture.RecallTeamMember;
    private const ushort RecallMissionTeam = RecallSummonLinesFixture.RecallMissionTeam;
    private const ushort RemoteProxy1 = RecallSummonLinesFixture.RemoteProxy1, CoderStyle = 1008;

    private static readonly ushort[] PlayerLoadout = RecallSummonLinesFixture.Abilities;

    public override string Name => "ability-recall-summon-lines";

    public override NativeQaModePlan Plan { get; } = new(
        PlayerLoadout, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            PvpOpponentsFixture.NativeSql,
            $"UPDATE characters SET x={X},y={Y},z={Z},rotation=192,alignment=1,pvpflag=1 WHERE charId=110",
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192,alignment=1,pvpflag=1 WHERE charId=6111",
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={OtherX},y={Y},z={Z},rotation=64,alignment=1,pvpflag=1,healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000 WHERE charId=6113",
            $"UPDATE characters SET x={EnemyX},y={Y},z={Z},rotation=64,alignment=2,pvpflag=1 WHERE charId=6114",
            $"UPDATE char_abilities SET level={Level} WHERE char_id=110"
        },
        DevCommands: true,
        hotbarAbilities: new[] { CombatStyles.HackerStyle, RecallTeamMember, RecallMissionTeam, CoderStyle, RemoteProxy1 },
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0",
            ["MXO_PVP_SERVER"] = "1",
            ["MXO_PVP_MAX_SAFE_LEVEL"] = "15"
        },
        readyMessages: new[]
        {
            $"Read-only L{Level} ({PlayerLoadout.Sum(AbilityMemory.Cost)}/{AbilityMemory.ForLevel(Level)} mem). CSR110 at ({X},{Y},{Z}). QAFriend stands 1.2 m west, QAEnemy (Machine, PvP) 1.5 m beyond QAFriend, QAOther 3 m east. QAFriend leads a team with QAOther and invites CSR_Tester once CSR is in world.",
            "1. Accept QAFriend's team invite in the stock client. Press slot 1 (Hacker Style 1006).",
            """2. Submit {"actor":"QAOther","action":"chat","text":"?die"} and wait until QAOther lies dead.""",
            """3. Submit {"actor":"QAFriend","action":"melee","target":"QAEnemy"} (QAFriend opens PvP close combat), then (the PvP fight holds >45 s headlessly) /target QAFriend and press slot 2 (Recall Team Member 382, 2 s cast) -> "QAFriend is currently in combat and cannot be teleported." (81 67 17 00 .. .. a2 1a 00 c6 01 7e 01 00 00 ..., %3s=QAFriend, values [0]); no 2e BROADCAST "cannot be recalled", QAFriend not moved.""",
            "4. Press slot 3 (Recall Mission Team 486, no selection needed) while QAFriend still fights -> two lines: \"QAFriend is currently in combat and cannot be teleported.\" (0xc6001aa2) and \"QAOther is dead and cannot be teleported.\" (81 67 .. a5 1a 00 c6 01 7e 01 00 00 ..., ability 382 even for 486); nobody moves, no BROADCAST.",
            "5. Press slot 4 (Coder Style 1008), clear selection, press slot 5 (Remote Proxy 1.0, 27, 8 s cast) -> proxy appears and chat shows \"You create a simulacra.\" (81 67 17 00 .. .. 1e 01 00 c6 01 1b 00 00 00 ..., values [0]); no 'You summoned a level' BROADCAST. Type /ordersimulacra All Deactivate to clear it."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var server = context.ActualServer ?? throw new InvalidOperationException("Disposable server required.");
        var enemy = await HeadlessPlayer.LoginAsync(context.Address, "QAEnemy", "QAEnemy", stockCharacterLoad: true);
        context.Helpers.Add("QAEnemy", enemy);
        await PvpOpponentsFixture.EnterAsync(enemy);

        var other = await HeadlessPlayer.LoginAsync(context.Address, "QAOther", "QAOther", stockCharacterLoad: true);
        context.Helpers.Add("QAOther", other);
        await PvpOpponentsFixture.EnterAsync(other);
        NativeQaReadiness.RequireNoAmbientAggro(server, other);

        var friend = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend", stockCharacterLoad: true);
        context.Helpers.Add("QAFriend", friend);
        await PvpOpponentsFixture.EnterAsync(friend);
        NativeQaReadiness.RequireNoAmbientAggro(server, friend);

        // QAFriend leads: QAOther joins now; CSR_Tester is invited once its stock client is in world.
        await friend.WaitForViewNamedAsync(other.Handle);
        await TeamBreadthMode.InviteAsync(friend, other);

        if (context.StockProbe is null)
            _ = StarterTeamPatcherUpgradeRadiusMode.InviteNativeAsync(friend, server);
        return Array.Empty<byte>();
    }
}
