using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// Loot gear end to end (docs/NPC-LOOT.md): kill an NPC, ?lootroll 200 prints the tally and puts rolled gear in the
    /// open corpse window with each row's purity/stability byte, Take All stores the descriptor and sends it in the 5e,
    /// and after a relog the margin inventory carries the same byte.
    /// </summary>
    private static async Task LootGearRoll(ScenarioContext context)
    {
        var p = await context.AddPlayerAsync(new CharacterSeed("LootGear")
        {
            Level = 50, X = 24499, Y = 495, Z = -1498, Health = 5000, MaxHealth = 5000, Info = 1000
        });
        await p.EnterWorldAsync();
        var target = await p.WaitForViewNamedAsync("WinterFrost");
        p.SkipReceived();
        await DefeatMissionNpc(p, target);
        Check.That(p.Received("81 19").Count > 0, "The kill opened the corpse window");

        p.SkipReceived();
        p.SendChat("?lootroll 200 50");
        await p.WaitForTextAsync("Loot roll: 200 corpses at level 50");
        await p.WaitForTextAsync("sample gear items into your open corpse window");
        // The ordinary re-presentation closes the old window first; the stock client echoes 81 1a, then the new 81 19 opens.
        await p.WaitUntilAsync(() => p.Received("81 1a").Count > 0, "The server closes the old window first", TimeSpan.FromSeconds(10));
        int cursor = p.World.RpcSnapshot().Count;
        p.SendRpc("81 1a");
        await p.WaitForRpcAsync("81 19");
        var window = p.World.RpcSnapshot().Skip(cursor).Last(r => r.Bytes.Length >= 18 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x19);
        int count = BitConverter.ToUInt16(window.Bytes, 16);
        var rows = Enumerable.Range(0, count).Select(k => (Instance: window.Bytes[21 + 8 * k], Goid: BitConverter.ToUInt32(window.Bytes, 22 + 8 * k))).ToList();
        Check.That(rows.Count > 0 && rows.All(r => r.Instance != 0), "Every sample gear row carries its purity/stability byte");
        Check.That(rows.All(r => LootGear.Purity(r.Instance) is 1 or 2 && LootGear.Stability(r.Instance) is >= 1 and <= 4),
            "Sample gear quality stays in the retail purity 1-2 / stability 1-4 range");

        int addCursor = p.World.RpcSnapshot().Count;
        p.SendRpc("81 1f");
        var taken = await p.WaitForRpcAsync("81 20");
        // The client (621e2bb0 -> 621cd6d0) removes a window row only when goid AND instance data match, so each 81 20
        // entry must repeat its 81 19 row byte for byte: 00 00 00 <instance byte> <goid>.
        int takenCount = BitConverter.ToUInt16(taken.Bytes, 12);
        var takenRows = Enumerable.Range(0, takenCount).Select(k => Convert.ToHexString(taken.Bytes, 14 + 8 * k, 8)).ToHashSet();
        foreach (var row in rows)
        {
            string presented = Convert.ToHexString(new byte[] { 0, 0, 0, row.Instance }.Concat(BitConverter.GetBytes(row.Goid)).ToArray());
            Check.That(takenRows.Contains(presented), $"81 20 repeats the presented row {presented} of {row.Goid}");
        }
        var adds = p.World.RpcSnapshot().Skip(addCursor).Where(r => r.Bytes.Length >= 11 && r.Bytes[0] == 0x5e).ToList();
        foreach (var row in rows)
        {
            var add = adds.FirstOrDefault(a => BitConverter.ToUInt32(a.Bytes, 3) == row.Goid)
                ?? throw new ScenarioFailure($"No 5e for {row.Goid}");
            Check.Equal(row.Instance, add.Bytes[10], $"5e descriptor byte of {row.Goid}");
            long purity = await context.Database.LongAsync($"SELECT purity FROM inventory WHERE charId={p.CharId} AND goid={row.Goid} AND slot<97 LIMIT 1");
            Check.Equal((long)unchecked((int)((uint)row.Instance << 24)), purity, $"Stored descriptor of {row.Goid}");
        }

        p.SendChat("?iteminfo");
        foreach (var row in rows)
            await p.WaitForTextAsync($"({row.Goid}) descriptor 0x{row.Instance:x2}: purity {LootGear.Purity(row.Instance)} stability {LootGear.Stability(row.Instance)}");

        string username = await context.Database.ScalarAsync($"SELECT username FROM users JOIN characters USING(userId) WHERE charId={p.CharId}");
        p.SendRpc("80 fe 00");
        await p.WaitForRpcAsync("80 fd");
        p.Dispose();
        using var again = await HeadlessPlayer.LoginAsync(context.Server.Address, username, p.Handle);
        Check.That(again.CharacterData.TryGetValue(0x05, out var inventory), "Margin inventory after relog");
        foreach (var row in rows)
        {
            // Margin 05 records: slot u8, goid u32, descriptor 00 00 <amount> <instance byte>.
            int at = -1;
            for (int k = 0; k + 9 <= inventory!.Length; k += 9)
                if (BitConverter.ToUInt32(inventory, k + 1) == row.Goid) { at = k; break; }
            Check.That(at >= 0, $"Margin inventory lists {row.Goid}");
            Check.Equal(row.Instance, inventory![at + 8], $"Margin descriptor byte of {row.Goid}");
        }
        Console.WriteLine($"  ?lootroll 200: {rows.Count} gear rows with quality, stored and reloaded: " +
                          string.Join(", ", rows.Select(r => $"{r.Goid} P{LootGear.Purity(r.Instance)} S{LootGear.Stability(r.Instance)}")));
    }
}
