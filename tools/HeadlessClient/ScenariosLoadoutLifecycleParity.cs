using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int LoadoutOwnerX = 16967;
    public const int LoadoutFriendX = 17090;
    public const int LoadoutY = 495;
    public const int LoadoutZ = 2248;
    public const ushort LoadoutWriteCodeAbility = 37;
    public const ushort LoadoutWriteCodeLevel = 14;

    private static byte[] BuildLoadoutRpc(ushort ability, ushort slot, ushort level, bool unload)
    {
        byte[] packet = new byte[21];
        packet[0] = 0x80;
        packet[1] = 0xae;
        packet[2 + (unload ? 4 : 6)] = 10;
        packet[10] = 1;
        packet[13] = (byte)slot;
        packet[14] = (byte)(slot >> 8);
        packet[15] = (byte)ability;
        packet[16] = (byte)(ability >> 8);
        packet[19] = (byte)level;
        packet[20] = (byte)(level >> 8);
        return packet;
    }

    public static async Task ProveLoadoutLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        ushort slot = AbilityTrainingFixture.Slot(LoadoutWriteCodeAbility);
        Check.Equal(0L, await db.LongAsync(
            $"SELECT is_loaded FROM char_abilities WHERE char_id={owner.CharId} AND slot={slot}"),
            "Owner starts with Write Code archived (unloaded)");

        // 1. Partner opens a live trade window with owner -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, loading Write Code (80 ae) is refused with 5f 08 02 00 cursor release without emitting 80 b2 or changing DB.
        owner.SkipReceived();
        int cursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc(BuildLoadoutRpc(LoadoutWriteCodeAbility, slot, LoadoutWriteCodeLevel, unload: false));
        await owner.WaitForRpcAsync("5f 08 02 00");
        await owner.WaitForTextAsync("You cannot change loaded abilities while trading.");
        var loadRefused = owner.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!loadRefused.Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && (r.Bytes[1] == 0xb2 || r.Bytes[1] == 0xb3)),
            "Refused load emits no 80 b2/b3 records");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT is_loaded FROM char_abilities WHERE char_id={owner.CharId} AND slot={slot}"),
            "Write Code stays unloaded while trading");

        // 3. Cancel trade -> loading Write Code succeeds cleanly (80 b2).
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc(BuildLoadoutRpc(LoadoutWriteCodeAbility, slot, LoadoutWriteCodeLevel, unload: false));
        await owner.WaitForRpcAsync($"80 b2 {Le(LoadoutWriteCodeAbility)} {Le(LoadoutWriteCodeLevel)} {Le(slot)}");
        Check.Equal(1L, await db.LongAsync(
            $"SELECT is_loaded FROM char_abilities WHERE char_id={owner.CharId} AND slot={slot}"),
            "Write Code loaded cleanly after trade ended");

        // 4. Reopen trade -> unloading Write Code is refused with 5f 08 02 00 cursor release without emitting 80 b3 or changing DB.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        owner.SkipReceived();
        cursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc(BuildLoadoutRpc(LoadoutWriteCodeAbility, slot, LoadoutWriteCodeLevel, unload: true));
        await owner.WaitForRpcAsync("5f 08 02 00");
        await owner.WaitForTextAsync("You cannot change loaded abilities while trading.");
        var unloadRefused = owner.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!unloadRefused.Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && (r.Bytes[1] == 0xb2 || r.Bytes[1] == 0xb3)),
            "Refused unload emits no 80 b2/b3 records");
        Check.Equal(1L, await db.LongAsync(
            $"SELECT is_loaded FROM char_abilities WHERE char_id={owner.CharId} AND slot={slot}"),
            "Write Code stays loaded while trading");

        // 5. Cancel trade -> unloading Write Code succeeds cleanly (80 b3).
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc(BuildLoadoutRpc(LoadoutWriteCodeAbility, slot, LoadoutWriteCodeLevel, unload: true));
        await owner.WaitForRpcAsync($"80 b3 {Le(LoadoutWriteCodeAbility)}");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT is_loaded FROM char_abilities WHERE char_id={owner.CharId} AND slot={slot}"),
            "Write Code unloaded cleanly after trade ended");
        Check.Equal(0, owner.World.Problems.Count, "Owner loadout lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner loadout lifecycle framing clean");
    }

    private static async Task LoadoutLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            District = "sl", DistrictId = 1,
            X = LoadoutFriendX, Y = LoadoutY, Z = LoadoutZ,
            Info = 500
        });
        var owner = await context.AddPlayerAsync(new CharacterSeed("LoadoutOwner")
        {
            District = "sl", DistrictId = 1,
            X = LoadoutOwnerX, Y = LoadoutY, Z = LoadoutZ,
            Level = 50,
            Experience = (int)PlayerProgression.ExperienceForLevel(50),
            Info = 1000
        });
        await context.Database.ExecuteAsync(AbilityTrainingFixture.Seed(owner.CharId));
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveLoadoutLifecycleParityAsync(owner, partner, context.Database);
    }
}
