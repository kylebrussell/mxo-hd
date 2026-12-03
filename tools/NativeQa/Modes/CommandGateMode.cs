using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// docs/GM-COMMANDS.md in the stock client. The disposable server applies the production command gate
/// (MXO_COMMAND_GATE=strict, MXO_DEV_COMMANDS=0, no MXO_GM_CHARACTER_IDS). CSR_Tester's account is level 0 here and
/// level 2 (game master) in <see cref="CommandGateGmMode"/>.
/// </summary>
public sealed class CommandGatePlayerMode : NativeQaMode
{
    public const int X = 23828, Z = 13984;

    public static Dictionary<string, string> Environment() => new()
    {
        ["MXO_COMMAND_GATE"] = "strict", ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0",
    };

    public static string LevelSql(int level) =>
        $"UPDATE users u JOIN characters c ON c.userId=u.userId SET u.gm_level={level} WHERE c.charId=110;";

    public override string Name => "command-gate-player";
    public override NativeQaModePlan Plan { get; } = new(Array.Empty<ushort>(), X, Z,
        Array.Empty<string>(), new[] { LevelSql(0) }, Array.Empty<string>(),
        DevCommands: false, GmCharacter110: false, environmentOverrides: Environment(),
        readyMessages: new[]
        {
            "Production command gate: MXO_COMMAND_GATE=strict, MXO_DEV_COMMANDS=0, CSR_Tester's account gm_level 0 (plain player). Starts at Mara (23828,495,13984).",
            "Type each line in area chat. Each must give exactly the system line \"You can't use ?<command>.\" and nothing else; no 'Teleported!', no 'Error parsing command!', and the chat line itself is not said aloud:",
            "(1) ?gotopos 239 5 141 -> \"You can't use ?gotopos.\", CSR does not move.",
            "(2) ?rep zion 1000 -> \"You can't use ?rep.\" (no reputation change).",
            "(3) ?message hello -> \"You can't use ?message.\", no system broadcast 'hello'.",
            "(4) ?org 3 and ?save -> \"You can't use ?org.\" / \"You can't use ?save.\"; an unknown ?xyz -> \"You can't use ?xyz.\".",
            "Then run mode command-gate-gm for the game-master side.",
        });
}

/// <summary>The same strict gate with CSR_Tester's account at gm_level 2 (game master).</summary>
public sealed class CommandGateGmMode : NativeQaMode
{
    public override string Name => "command-gate-gm";
    public override NativeQaModePlan Plan { get; } = new(Array.Empty<ushort>(), CommandGatePlayerMode.X, CommandGatePlayerMode.Z,
        Array.Empty<string>(), new[] { CommandGatePlayerMode.LevelSql(2) }, Array.Empty<string>(),
        DevCommands: false, GmCharacter110: false, environmentOverrides: CommandGatePlayerMode.Environment(),
        readyMessages: new[]
        {
            "Production command gate: MXO_COMMAND_GATE=strict, MXO_DEV_COMMANDS=0, CSR_Tester's account gm_level 2 (game master). Starts at Mara (23828,495,13984).",
            "(1) ?gotopos 239 5 141 -> 'Teleported!' and CSR moves a short way to (23900,500,14100); server log '[GM] CSR_Tester (char 110, game master) ran ?gotopos'.",
            "(2) ?rep zion 1000 -> Zion reputation becomes 1000 (character sheet / reputation display), logged like (1).",
            "(3) ?message hello -> \"You can't use ?message.\" (world-wide broadcast needs admin, level 3); no 'hello' broadcast.",
            "(4) ?additem 1 -> \"You can't use ?additem.\" (dev commands need admin, and MXO_DEV_COMMANDS=1 on top).",
        });
}
