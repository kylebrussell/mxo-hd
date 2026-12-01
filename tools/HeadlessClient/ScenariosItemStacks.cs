using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// The client's stack rule and size (docs/ITEM-STACKS.md): a Wooden Stake (IsAConsumable) joins its stack, a Code
    /// Bit stack fills to 32 and the 33rd starts a new slot.
    /// </summary>
    private static async Task ItemStacksClientRule(ScenarioContext context)
    {
        var p = await context.AddPlayerAsync(new CharacterSeed("StackRule")
        {
            Items = new[] { (1, NpcLoot.CodeBit1, 31), (2, 2504u, 1) }
        });
        await p.EnterWorldAsync();
        string Count(int slot) => $"SELECT count FROM inventory WHERE charId={p.CharId} AND slot={slot}";

        p.SkipReceived();
        p.SendChat("?additem 2504");
        await p.WaitForRpcAsync("69 01 02 00 00 00 04 00 00 00");
        Check.Equal(2L, await context.Database.LongAsync(Count(2)), "A Wooden Stake joins its stack (IsAConsumable)");

        p.SendChat("?additem 7332");
        await p.WaitForRpcAsync($"69 01 01 00 00 00 {Le((uint)((ItemStacks.MaxStack - 1) * 4))}");
        Check.Equal(32L, await context.Database.LongAsync(Count(1)), "Code Bit 1 fills its stack to 32");

        p.SendChat("?additem 7332");
        var added = await p.WaitForRpcAsync("5e ?? 00 a4 1c 00 00");
        ushort slot = BitConverter.ToUInt16(added.Bytes, 1);
        Check.That(slot != 1, $"The 33rd Code Bit starts a new slot ({slot})");
        Check.Equal(32L, await context.Database.LongAsync(Count(1)), "The full stack stays at 32");
        Check.Equal(0, p.World.Problems.Count, "Stack records parse cleanly");
        Console.WriteLine($"  Wooden Stake stacked to 2; Code Bit stack full at 32, 33rd in slot {slot}");
    }
}
