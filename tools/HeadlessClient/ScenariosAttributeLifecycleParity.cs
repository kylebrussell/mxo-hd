using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int AttributeOwnerX = 17000;
    public const int AttributeFriendX = 17120;
    public const int AttributeY = 495;
    public const int AttributeZ = 2300;
    public const byte AttributeFocusId = 78;

    public static async Task ProveAttributeLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        ushort focusSlot = CharacterAttributes.SlotOf(AttributeFocusId);
        long baseFocus = CharacterAttributes.BaseValue(AttributeFocusId);
        Check.Equal(baseFocus, await db.LongAsync(
            $"SELECT level FROM char_abilities WHERE char_id={owner.CharId} AND slot={focusSlot}"),
            "Owner starts with base Focus value");

        // 1. Partner opens a live trade window with owner -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, Allocate +1 Focus (80 b5) is refused with 80 b6 FailureStatus + broadcast notice.
        owner.SkipReceived();
        owner.SendRpc("80 b5 04 00 01 00 00 4e 00 00 00 01");
        await owner.WaitForRpcAsync("80 b6 08 00 0c 00 00 18 00 00");
        await owner.WaitForTextAsync("You cannot allocate attributes while trading.");
        Check.Equal(baseFocus, await db.LongAsync(
            $"SELECT level FROM char_abilities WHERE char_id={owner.CharId} AND slot={focusSlot}"),
            "Focus remains unchanged while trading");

        // 3. Cancel trade -> Allocate +1 Focus succeeds cleanly.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc("80 b5 04 00 01 00 00 4e 00 00 00 01");
        await owner.WaitForRpcAsync("80 b6 08 00 00 00 00 00 01 00 00 4e 00 00 00 09");
        Check.Equal(baseFocus + 1, await db.LongAsync(
            $"SELECT level FROM char_abilities WHERE char_id={owner.CharId} AND slot={focusSlot}"),
            "Focus raised by +1 after trade ended");
        Check.Equal(0, owner.World.Problems.Count, "Owner attribute lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner attribute lifecycle framing clean");
    }

    private static async Task AttributeLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            District = "sl", DistrictId = 1,
            X = AttributeFriendX, Y = AttributeY, Z = AttributeZ,
            Info = 500
        });
        var owner = await context.AddPlayerAsync(new CharacterSeed("AttrOwner")
        {
            District = "sl", DistrictId = 1,
            X = AttributeOwnerX, Y = AttributeY, Z = AttributeZ,
            Level = 50,
            Experience = (int)PlayerProgression.ExperienceForLevel(50),
            Info = 1000
        });
        await context.Database.ExecuteAsync(AttributeAllocationFixture.Seed(owner.CharId));
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveAttributeLifecycleParityAsync(owner, partner, context.Database);
    }
}
