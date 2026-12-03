using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// docs/GM-COMMANDS.md "Moderation" from the receiving end, in the stock client. The production gate is on
/// (MXO_COMMAND_GATE=strict, MXO_DEV_COMMANDS=0). CSR_Tester is a plain player (gm_level 0), and the headless helper
/// QAFriend (account 6111) is a game master (gm_level 2) who moderates through helper chat actions.
/// </summary>
public sealed class ModerationTargetMode : NativeQaMode
{
    public override string Name => "moderation-target";
    public override NativeQaModePlan Plan { get; } = new(Array.Empty<ushort>(), CommandGatePlayerMode.X, CommandGatePlayerMode.Z,
        Array.Empty<string>(), new[] { CommandGatePlayerMode.LevelSql(0) },
        new[] { "UPDATE users SET gm_level=2 WHERE userId=6111;" },
        DevCommands: false, GmCharacter110: false, environmentOverrides: CommandGatePlayerMode.Environment(),
        readyMessages: new[]
        {
            "Production command gate; CSR_Tester gm_level 0, helper QAFriend gm_level 2 (game master). Create the 'helpers' file, then send QAFriend chat actions, e.g. {\"actor\":\"QAFriend\",\"action\":\"chat\",\"text\":\"?mute CSR_Tester 5m spam\"}.",
            "(1) CSR types ?kick QAFriend -> \"You can't use ?kick.\".",
            "(2) QAFriend '?mute CSR_Tester 5m spam' -> CSR chat 'You have been muted for 5 minutes by a GM. Reason: spam'; CSR says hello in area chat -> 'You are muted for another 5 minutes.' and QAFriend's events/log get no line; /tell QAFriend hi -> the stock 'not sent' reply. QAFriend '?unmute CSR_Tester' -> 'You are no longer muted.', area chat works again.",
            "(3) QAFriend '?announce Server event at Mara' -> CSR sees the broadcast line.",
            "(4) QAFriend '?maintenance 10 Back soon.' -> CSR sees a broadcast line and a modal 'The server will go down for maintenance in 10 minutes. Back soon.'.",
            "(5) QAFriend '?kick CSR_Tester afk' -> CSR gets a modal 'You have been disconnected by a GM. Reason: afk' then the session ends (note what the stock client shows for the 80 fd jack-out finish); log in again: works.",
            "(6) QAFriend '?ban CSR_Tester 5m test' -> modal 'Your account has been suspended for 5 minutes. Reason: test' and disconnect; logging in is refused with the stock banned message; QAFriend '?unban CSR_Tester' -> logging in works again.",
            "Server log has a '[MOD] QAFriend (char 6111) ...' line for each action; the moderation_log table has one row per action.",
        });
}
