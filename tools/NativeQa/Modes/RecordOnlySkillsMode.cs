using hds;

namespace NativeQa.Modes;

/// <summary>
/// Stock-client check for the two tool skills whose stat has no shipped reader (docs/ABILITY-COSMETIC-ROWS.md):
/// Cryptography 297 (Decryption Skill 709) and Repair Items 512 (Repair Skill 708). The fixture only owns and loads
/// the rows with their stored prerequisites; nothing is granted, rolled or consumed.
/// </summary>
public sealed class RecordOnlySkillsMode : NativeQaMode
{
    internal static readonly ushort[] Rows = { 297, 512 };

    public override string Name => "ability-parity-record-only-skills";

    public override NativeQaModePlan Plan { get; } = new(StockAbilityProfile.Profile(Rows).Order().ToArray(), 17000, 2300,
        Array.Empty<string>(), Array.Empty<string>(), Array.Empty<string>(), DevCommands: true,
        extraQaMetadata: new() { ["ScopedStockRows"] = "297,512", ["NativeCloseableRows"] = 2 },
        readyMessages: new[]
        {
            "1. Open Status > Bonuses. Expect Decryption Skill +50 (source Cryptography 297) and Repair Skill +50 (source Repair Items 512). PacketLog: one 80 bc modifier record for each, stat 709 and 708.",
            "2. ?qaunload 297: the Decryption Skill row and its record disappear; Repair Skill stays. ?qaload 297 restores +50. Repeat with 512 for Repair Skill.",
            "3. Record PASS/FAIL per row with the PacketLog line numbers and the full head. No tool action, decryption or repair outcome is claimed: no 7.6005 object stores an encryption difficulty or durability."
        });
}
