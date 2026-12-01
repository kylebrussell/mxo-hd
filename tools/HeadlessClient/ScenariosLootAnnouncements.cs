using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private const uint AnnouncementFiller = 2568, TrainingTicket = 45877, Revolver0 = 2565;
    /// <summary>The NativeQa loot-announcements fixture's corpse lifetime; the default 30 s ran out while the native tester
    /// typed ?lootitems, and Take All on the unspawned corpse answered an empty 81 20 (PR1509 native run).</summary>
    private const string LootAnnouncementsCorpseSeconds = "300";

    /// <summary>
    /// Take All's loot lines (docs/LOOT-ANNOUNCEMENTS.md). The bag holds 92 rifles and a Training Mission Ticket (a
    /// singleton), leaving slots 94-96 free. ?lootitems loads Code Bit 1, a Wooden Stake, a second ticket and three
    /// Revolvers into a killed NPC's corpse window. Take All answers the 81 20 with one 81 8a per row left behind (the
    /// ticket, two Revolvers) and then one 81 89 per taken row, naming the player's own character id. A second Take All
    /// takes nothing and repeats only the 81 8a lines. No invented system-chat refusal is sent.
    /// </summary>
    private static async Task LootAnnouncements(ScenarioContext context)
    {
        var items = Enumerable.Range(1, 92).Select(slot => (slot, AnnouncementFiller, 1)).ToList();
        items.Add((93, TrainingTicket, 1));
        var p = await context.AddPlayerAsync(new CharacterSeed("LootLines")
        {
            Level = 50, X = 24499, Y = 495, Z = -1498, Health = 5000, MaxHealth = 5000, Info = 1000, Items = items.ToArray()
        });
        await p.EnterWorldAsync();
        var target = await p.WaitForViewNamedAsync("WinterFrost");
        p.SkipReceived();
        await DefeatMissionNpc(p, target);

        p.SkipReceived();
        p.SendChat($"?lootitems 7332 2504 {TrainingTicket} {Revolver0} {Revolver0} {Revolver0}");
        await p.WaitForTextAsync("Put 6 items into your open corpse window");
        // The ordinary re-presentation: 81 1a, the stock client's own 81 1a echo, then the new 81 19.
        await p.WaitUntilAsync(() => p.Received("81 1a").Count > 0, "The server closes the old window first", TimeSpan.FromSeconds(10));
        int cursor = p.World.RpcSnapshot().Count;
        p.SendRpc("81 1a");
        await p.WaitForRpcAsync("81 19");
        var window = p.World.RpcSnapshot().Skip(cursor).Last(r => r.Bytes.Length >= 18 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x19);
        Check.Equal((ushort)6, BitConverter.ToUInt16(window.Bytes, 16), "The corpse window lists the six loaded rows");

        // The stock client's own sequence from the native run: after the 81 1a echo it clears its target (0x151,
        // 81 51 00 00 00 00), and the tester's Take All came over 30 s after the kill, past the default corpse lifetime.
        p.SendRpc("81 51 00 00 00 00");
        await Task.Delay(TimeSpan.FromSeconds(35));
        cursor = p.World.RpcSnapshot().Count;
        p.SendRpc("81 1f");
        await p.WaitForRpcAsync("81 20");
        await p.WaitUntilAsync(() => p.World.RpcSnapshot().Skip(cursor).Count(IsLootLine) >= 6, "Six loot lines follow Take All",
            TimeSpan.FromSeconds(10));
        var after = p.World.RpcSnapshot().Skip(cursor).ToList();
        var accepted = after.First(r => r.Bytes.Length >= 14 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x20);
        var taken = Enumerable.Range(0, BitConverter.ToUInt16(accepted.Bytes, 12))
            .Select(k => BitConverter.ToUInt32(accepted.Bytes, 18 + 8 * k)).ToList();
        Check.Equal("7332,2504,2565", string.Join(",", taken), "81 20 lists the three rows that fit");

        var lines = after.SkipWhile(r => !ReferenceEquals(r, accepted)).Where(IsLootLine).Select(r => r.Bytes).ToList();
        string Hex(byte[] b) => Convert.ToHexString(b).ToLowerInvariant();
        string id = Hex(BitConverter.GetBytes(p.CharId));
        Check.Equal(string.Join(" ", new[]
        {
            "818a" + Hex(BitConverter.GetBytes(TrainingTicket)) + "00",
            "818a" + Hex(BitConverter.GetBytes(Revolver0)) + "00",
            "818a" + Hex(BitConverter.GetBytes(Revolver0)) + "00",
            "8189" + id + Hex(BitConverter.GetBytes(7332u)),
            "8189" + id + Hex(BitConverter.GetBytes(2504u)),
            "8189" + id + Hex(BitConverter.GetBytes(Revolver0)),
        }), string.Join(" ", lines.Select(Hex)), "After the 81 20: 81 8a per row left behind, then 81 89 per taken row");
        Check.That(!after.Any(r => Contains(r.Bytes, "inventory is full") || Contains(r.Bytes, "Singleton")),
            "No system-chat refusal; the client words each 81 8a itself");
        Check.Equal(1L, await context.Database.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={p.CharId} AND goid={TrainingTicket}"),
            "The bag still holds one ticket");
        Check.Equal(0L, await context.Database.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={p.CharId} AND slot BETWEEN 1 AND 96 AND goid=0"),
            "No empty rows");
        Check.Equal(96L, await context.Database.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={p.CharId} AND slot BETWEEN 1 AND 96"),
            "The three free slots are filled");

        cursor = p.World.RpcSnapshot().Count;
        p.SendRpc("81 1f");
        await p.WaitForRpcAsync("81 20");
        await p.WaitUntilAsync(() => p.World.RpcSnapshot().Skip(cursor).Count(IsLootLine) >= 3, "Three lines follow the second Take All",
            TimeSpan.FromSeconds(10));
        var again = p.World.RpcSnapshot().Skip(cursor).ToList();
        var second = again.First(r => r.Bytes.Length >= 14 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x20);
        Check.Equal((ushort)0, BitConverter.ToUInt16(second.Bytes, 12), "A full bag takes nothing");
        Check.Equal(0, again.Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x89), "Nothing was received");
        Check.Equal(3, again.Count(r => r.Bytes.Length == 7 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x8a && r.Bytes[6] == 0),
            "Each row still in the window gets a solo (Team 0) 81 8a");
        Check.Equal(0, p.World.Problems.Count, "The loot lines decode");
        Console.WriteLine($"  Take All: {taken.Count} received, {lines.Count - taken.Count} left behind; repeat: 3 left behind");

        static bool IsLootLine(RpcRecord r) => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && (r.Bytes[1] == 0x89 || r.Bytes[1] == 0x8a);
        static bool Contains(byte[] bytes, string text) => System.Text.Encoding.Latin1.GetString(bytes).Contains(text);
    }
}
