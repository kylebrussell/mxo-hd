using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public static async Task ProveLootLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db, string targetName, bool directCloseCombat = false)
    {
        var target = await owner.WaitForViewNamedAsync(targetName);
        long startCash = await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}");

        // 1. Defeat target -> loot window opens (81 19) with unclaimed Info/items.
        owner.SkipReceived();
        RpcRecord lootWindow;
        if (directCloseCombat)
        {
            string handleHex = WireFormat.ToHex(BitConverter.GetBytes(DuelPackets.Handle(target.ViewId, target.SpawnId)));
            owner.SendRpc($"40 {handleHex} 01 6b");
            lootWindow = await owner.WaitForRpcAsync("81 19", TimeSpan.FromSeconds(30));
        }
        else
        {
            await DefeatMissionNpc(owner, target);
            lootWindow = owner.Received("81 19").Last();
        }
        uint lootInfo = BitConverter.ToUInt32(lootWindow.Bytes, 8);
        Check.That(lootInfo > 0, $"Corpse loot window carries Info ({lootInfo})");

        // 2. Partner opens a live trade window with owner -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 3. While trading, Take All (81 1f) is refused: chat notice + window close/reopen, ZERO 81 20, wallet unchanged.
        owner.SkipReceived();
        int cursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc("81 1f");
        await owner.WaitForTextAsync("You cannot loot while trading.");
        await owner.WaitForRpcAsync("81 1a");
        owner.SendRpc("81 1a"); // stock client echoes 81 1a on server-driven close -> server reopens 81 19
        var reopened = await owner.WaitForRpcAsync("81 19");
        Check.Equal(lootInfo, BitConverter.ToUInt32(reopened.Bytes, 8), "Reopened loot window preserves corpse Info");
        Check.That(!owner.World.RpcSnapshot().Skip(cursor).Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x20),
            "Refused Take All emits no 81 20 acceptance");
        Check.Equal(startCash, await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}"),
            "Wallet Info unchanged while trading blocks loot");

        // 4. Close loot window locally while still trading -> manual Search (80 c7 ... 05 00) is also refused.
        owner.SendRpc("81 1a");
        owner.SkipReceived();
        int openCursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc($"80 c7 {MissionNpcId(target)} 05 00");
        await owner.WaitForTextAsync("You cannot loot while trading.");
        Check.That(!owner.World.RpcSnapshot().Skip(openCursor).Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x19),
            "Refused Search emits no 81 19 loot window");

        // 5. Cancel trade -> reopen corpse and Take All succeeds cleanly.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc($"80 c7 {MissionNpcId(target)} 05 00");
        var afterTradeWindow = await owner.WaitForRpcAsync("81 19");
        Check.Equal(lootInfo, BitConverter.ToUInt32(afterTradeWindow.Bytes, 8), "Corpse Info preserved after trade cancel");
        owner.SendRpc("81 1f");
        await owner.WaitForRpcAsync($"80 e4 {Le((uint)(startCash + lootInfo))}");
        await owner.WaitForRpcAsync("81 20");
        Check.Equal(startCash + lootInfo, await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}"),
            "Corpse Info credited once after trade ends");
        Check.Equal(0, owner.World.Problems.Count, "Owner loot lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner loot lifecycle framing clean");
    }

    private static async Task LootLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            Level = 50, X = 24399, Y = 495, Z = -1498, Health = 5000, MaxHealth = 5000, Info = 500
        });
        var owner = await context.AddPlayerAsync(new CharacterSeed("LootOwner")
        {
            Level = 50, X = 24499, Y = 495, Z = -1498, Health = 5000, MaxHealth = 5000, Info = 1000
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveLootLifecycleParityAsync(owner, partner, context.Database, "WinterFrost");
    }
}
