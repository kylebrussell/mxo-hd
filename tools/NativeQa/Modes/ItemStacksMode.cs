using hds;

namespace NativeQa.Modes;

/// <summary>
/// The client's stack rule and size (docs/ITEM-STACKS.md): consumables such as the Wooden Stake now stack, and a stack
/// holds 32, the most the client can show.
/// </summary>
public sealed class ItemStacksMode : NativeQaMode
{
    private const int X = 17000, Z = 2300;

    public override string Name => "item-stacks";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2, 17 }, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            "DELETE FROM inventory WHERE charId=110 AND slot BETWEEN 1 AND 96; " +
            "INSERT INTO inventory(charId,goid,slot,count,purity) VALUES (110,7332,1,31,0),(110,2504,2,0,0),(110,8253,3,0,0)"
        }, DevCommands: true,
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            "Bag: slot 1 Code Bit 1 x31, slot 2 one Wooden Stake, slot 3 one Holy Water.",
            "1. Type ?additem 2504. The Wooden Stake joins slot 2, which now shows 2 (it used to take a new slot). Type ?additem 8253: Holy Water in slot 3 shows 2.",
            "2. Type ?additem 7332. Slot 1 shows 32. Type ?additem 7332 again: the 33rd Code Bit 1 appears alone in a new slot and slot 1 still shows 32 (before, slot 1 went to 33 and showed 1).",
            "3. Hover slot 1 and the new slot to confirm 32 and 1, then record PASS/FAIL with the PacketLog 69 01 / 5e records and the full head."
        });
}
