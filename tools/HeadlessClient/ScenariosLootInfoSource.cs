using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// Corpse Info "from searching a body" (docs/LOOT-INFO.md): Take All on a killed NPC answers 80 e7 with exactly the
    /// window's Info and source 0x17, then 80 e4 with the new total and the same source, which the stock client prints
    /// as "You gained N information from searching a body." A second Take All credits nothing and sends no 80 e7.
    /// </summary>
    private static async Task LootInfoSource(ScenarioContext context)
    {
        var p = await context.AddPlayerAsync(new CharacterSeed("InfoSource")
        {
            Level = 50, X = 24499, Y = 495, Z = -1498, Health = 5000, MaxHealth = 5000, Info = 1000
        });
        await p.EnterWorldAsync();
        var target = await p.WaitForViewNamedAsync("WinterFrost");
        p.SkipReceived();
        await DefeatMissionNpc(p, target);
        var window = p.World.RpcSnapshot().Last(r => r.Bytes.Length >= 18 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x19);
        uint info = BitConverter.ToUInt32(window.Bytes, 8);
        Check.That(info > 0, "The level-50 corpse window shows Info");
        long before = await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}");

        // The stock client's sequence: a target clear, then Take All.
        p.SendRpc("81 51 00 00 00 00");
        int cursor = p.World.RpcSnapshot().Count;
        p.SendRpc("81 1f");
        await p.WaitForRpcAsync("81 20");
        var after = p.World.RpcSnapshot().Skip(cursor).ToList();
        var delta = after.Single(r => r.Bytes.Length == 14 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe7);
        Check.Equal((long)info, BitConverter.ToInt64(delta.Bytes, 2), "80 e7 credits exactly the window's Info");
        Check.Equal(ServerPackets.InfoReasonSearchBody, BitConverter.ToUInt32(delta.Bytes, 10), "80 e7 source 0x17, from searching a body");
        var total = after.Single(r => r.Bytes.Length == 10 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe4);
        Check.That(after.IndexOf(delta) < after.IndexOf(total), "80 e7 comes before 80 e4, as retail");
        Check.Equal((uint)(before + info), BitConverter.ToUInt32(total.Bytes, 2), "80 e4 carries the new total");
        Check.Equal(ServerPackets.InfoReasonSearchBody, BitConverter.ToUInt32(total.Bytes, 6), "80 e4 source 0x17");
        Check.Equal(before + info, await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}"),
            "The wallet holds the credit");

        cursor = p.World.RpcSnapshot().Count;
        p.SendRpc("81 1f");
        await p.WaitForRpcAsync("81 20");
        var again = p.World.RpcSnapshot().Skip(cursor).ToList();
        Check.Equal(0, again.Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe7), "A second Take All credits nothing");
        Check.Equal(0, p.World.Problems.Count, "The cash records decode");
        Console.WriteLine($"  Take All: +{info} Info from searching a body, total {before + info}");
    }
}
