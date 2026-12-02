using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>A full upgrade buffer: CSR at level 2 has 4 x 2 = 8 buffer, and Consistent Technique needs 12.</summary>
public sealed class AbilityBufferFullMode : NativeQaMode
{
    private const int Level = 2;

    public override string Name => "ability-buffer-full";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 1099, 6 }, PvpOpponentsFixture.X, PvpOpponentsFixture.Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET level={Level},exp={hds.PlayerProgression.ExperienceForLevel(Level)},innerStrC=1000,innerStrM=1000 WHERE charId=110"
        },
        hotbarAbilities: new ushort[] { 6, 1099 },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0" },
        readyMessages: new[]
        {
            "CSR110 is level 2: the toolbar buffer bar (far left of the toolbar) reads 0 of 8 (PacketLog 80 c1 00 00 08 00).",
            "Use Consistent Technique (slot 1, BufferSize 12). Expect the combat-log line \"Your buffer is full and cannot accept any more programs.\" (81 67 ... 7d 02 00 7a), a silent 80 ba 06 00 00 00 6b 0a, no cast bar, no IS spent, no reuse timer and no Melee Toughness record.",
            "Use Hyper-Block (slot 2, BufferSize 0): it works as usual and the bar stays at 0."
        });
}
