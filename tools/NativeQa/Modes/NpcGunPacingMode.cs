namespace NativeQa.Modes;

/// <summary>
/// A gun NPC that opens fire on its own: Crow Bars Braggart (test list, DualPistol7, ReuseTimer 4.0 s) 6 m from the
/// start, with aggro on. Its shots should come every 4.5 s (ReuseTimer + 0.5 s, research/combat/npc-gun-pacing.json).
/// </summary>
public sealed class NpcGunPacingMode : NativeQaMode
{
    public override string Name => "npc-gun-pacing";
    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17 }, -35071 + 600, -18733,
        Array.Empty<string>(), Array.Empty<string>(),
        new[] { "UPDATE characters SET y=95,healthC=60000,healthM=60000 WHERE charId=110" },
        DevCommands: true,
        environmentOverrides: new() { ["MXO_AGGRO"] = "1", ["MXO_AGGRO_LEVEL_GAP"] = "100" },
        readyMessages: new[]
        {
            "Stand still near Crow Bars Braggart (6 m west of the start). It opens fire on its own: watch its shots for 30 s.",
            "Expect a shot about every 4.5 s (DebugLog '[COMBAT] Crow Bars Braggart fires back' lines 4.5 s apart, no 9 s gaps); the old pace was 4.0 s."
        });
}
