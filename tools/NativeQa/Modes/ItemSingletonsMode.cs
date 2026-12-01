namespace NativeQa.Modes;

/// <summary>Singleton items (docs/ITEM-SINGLETONS.md): one Training Mission Ticket, never two.</summary>
public sealed class ItemSingletonsMode : NativeQaMode
{
    private const int X = 17000, Z = 2300;

    public override string Name => "item-singletons";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2, 17 }, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            "UPDATE characters SET cash=2000000 WHERE charId=110; DELETE FROM inventory WHERE charId=110 AND goid=45877"
        }, DevCommands: true,
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            "CSR has 2,000,000 information and no Training Mission Ticket.",
            "1. Type ?clientactions vendor 1263536001. The ticket vendor's window opens. Buy the Training Mission Ticket: it appears in the bag.",
            "2. Buy it again. Expect 'You already have one of that Singleton item.' and still one ticket in the bag; information unchanged. Note whether the client refused locally (no 81 0e in the PacketLog) or the server did ([VENDOR] refusal and 81 10).",
            "3. Type ?additem 45877. Expect the same line and still one ticket. Record PASS/FAIL with the chat lines, PacketLog and the full head."
        });
}
