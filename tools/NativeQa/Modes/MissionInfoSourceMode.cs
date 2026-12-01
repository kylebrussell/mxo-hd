using hds;
namespace NativeQa.Modes;

/// <summary>
/// Mission Info "from completing a mission" (docs/MISSION-INFO.md): the completion pays 80 e7 +Info then 80 e4 total,
/// source 2, and the stock client prints "You gained 31,500 information from completing a mission." Same fixture as
/// mission-rewards-higher: level 3 CSR at Tyndall (Mara), 1,000 information, Welcome to the Matrix (1201).
/// </summary>
public sealed class MissionInfoSourceMode : NativeQaMode
{
    internal const int Level = 3;
    internal const uint StartInfo = 1000, Xp = 11000, Info = 31500;

    public override string Name => "mission-info-source";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2, 17 }, 58800, 31900, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},y=2495,cash={StartInfo},healthC=500,healthM=500,innerStrC=500,innerStrM=500 WHERE charId=110"
        }, DevCommands: true,
        readyMessages: new[]
        {
            $"Level {Level}, {StartInfo:N0} information, at Tyndall in Mara. Welcome to the Matrix (1201) pays {Xp:N0} XP and {Info:N0} information.",
            "1. Open Tyndall's mission window, choose the Critical Mission Welcome to the Matrix and accept.",
            "2. Use radial Talk on Abalakin, Rigel and Crow. Kill the Watchman simulacrum with ordinary Close Combat (?weaken 1 first is optional and only shortens the fight). Each objective closes.",
            $"3. Leave the phase through the mission exit. The summary shows {Xp:N0} XP and {Info:N0} information. In chat expect 'You gained {Xp:N0} experience from completing a mission.' and the new line 'You gained {Info:N0} information from completing a mission.'; the wallet reads {StartInfo + Info:N0}. Before this change only the XP line appeared.",
            "4. Walk back through the exit, use an old radial action and relog. Expect no second information line and the wallet unchanged. Record PASS/FAIL with the chat lines, the PacketLog (80 e6 / 80 e5 then 80 e7 0c 7b 00 00 00 00 00 00 02 00 00 00 then 80 e4 ... 02 00 00 00) and the full head."
        });
}
