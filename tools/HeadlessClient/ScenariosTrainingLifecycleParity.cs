using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int TrainingOwnerX = 17000;
    public const int TrainingFriendX = 17120;
    public const int TrainingY = 495;
    public const int TrainingZ = 2300;
    public const ushort TrainingHackerAbility = 52;
    public const long TrainingStartingInfo = 1_000_000L;
    public const long TrainingHackerCost = 500_000L;

    public static async Task ProveTrainingLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        ushort slot = AbilityTrainingFixture.Slot(TrainingHackerAbility);
        Check.Equal(49L, await db.LongAsync(
            $"SELECT level FROM char_abilities WHERE char_id={owner.CharId} AND slot={slot}"),
            "Owner starts with Hacker at level 49");
        Check.Equal(TrainingStartingInfo, await db.LongAsync(
            $"SELECT cash FROM characters WHERE charId={owner.CharId}"),
            "Owner starts with 1,000,000 Info");

        // 1. Partner opens a live trade window with owner -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, Upgrade (80 b7) is refused with 80 b8 FailureStatus + broadcast notice; no Info spent.
        owner.SkipReceived();
        int cursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc($"80 b7 {Le(TrainingHackerAbility)} {Le(slot)} 01");
        await owner.WaitForRpcAsync($"80 b8 {Le(TrainingHackerAbility)} 00 00 0c 00 00 18");
        await owner.WaitForTextAsync("You cannot train abilities while trading.");
        var refused = owner.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!refused.Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && (r.Bytes[1] == 0xe4 || r.Bytes[1] == 0xe7)),
            "Refused training emits no Info delta/current");
        Check.Equal(49L, await db.LongAsync(
            $"SELECT level FROM char_abilities WHERE char_id={owner.CharId} AND slot={slot}"),
            "Hacker remains level 49 while trading");
        Check.Equal(TrainingStartingInfo, await db.LongAsync(
            $"SELECT cash FROM characters WHERE charId={owner.CharId}"),
            "Info remains 1,000,000 while trading");

        // 3. Cancel trade -> Upgrade Hacker 49 -> 50 succeeds cleanly and charges 500,000 Info.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc($"80 b7 {Le(TrainingHackerAbility)} {Le(slot)} 01");
        await owner.WaitForRpcAsync($"80 b8 {Le(TrainingHackerAbility)} 32 00 00 00 00 00");
        Check.Equal(50L, await db.LongAsync(
            $"SELECT level FROM char_abilities WHERE char_id={owner.CharId} AND slot={slot}"),
            "Hacker upgraded to level 50 after trade ended");
        Check.Equal(TrainingStartingInfo - TrainingHackerCost, await db.LongAsync(
            $"SELECT cash FROM characters WHERE charId={owner.CharId}"),
            "Info deducted cleanly by 500,000 after trade ended");
        Check.Equal(0, owner.World.Problems.Count, "Owner training lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner training lifecycle framing clean");
    }

    private static async Task TrainingLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            District = "sl", DistrictId = 1,
            X = TrainingFriendX, Y = TrainingY, Z = TrainingZ,
            Info = 500
        });
        var owner = await context.AddPlayerAsync(new CharacterSeed("TrainOwner")
        {
            District = "sl", DistrictId = 1,
            X = TrainingOwnerX, Y = TrainingY, Z = TrainingZ,
            Level = 50,
            Experience = (int)PlayerProgression.ExperienceForLevel(50),
            Info = (int)TrainingStartingInfo
        });
        await context.Database.ExecuteAsync(AbilityTrainingFixture.Seed(owner.CharId));
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveTrainingLifecycleParityAsync(owner, partner, context.Database);
    }
}
