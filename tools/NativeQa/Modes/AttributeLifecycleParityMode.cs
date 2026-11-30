using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class AttributeLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.AttributeOwnerX;
    private const int FriendX = Scenarios.AttributeFriendX;
    private const int Y = Scenarios.AttributeY;
    private const int Z = Scenarios.AttributeZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "attribute-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            AttributeAllocationFixture.Seed(Owner),
            $"UPDATE characters SET district='sl',districtId=1,level=50,exp={PlayerProgression.ExperienceForLevel(50)},x={CsrX},y={Y},z={Z},rotation=64,cash=1000 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR is level 50 with all 5 base attributes and 49 available points; {Friend} is beside CSR at ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks attribute allocation): Submit {{\"actor\":\"{Friend}\",\"action\":\"attribute-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open Character (C) -> Upgrade -> Attributes, queue +1 Focus, and click Apply All -> refused immediately ('You cannot allocate attributes while trading.', 80 b6 08 00 0c 00 00 18 00 00); Focus stays at base and 49 points remain.",
            $"Step 2 (cancel trade -> attribute allocation succeeds): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"attribute-lifecycle\",\"step\":\"cancel-trade\"}}). Queue +1 Focus and click Apply All -> succeeds cleanly (80 b6 08 00 00 00 00 00 01 00 00 4e 00 00 00 09), Focus increases by +1 and 48 points remain; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        ushort focusSlot = CharacterAttributes.SlotOf(Scenarios.AttributeFocusId);
        Check.Equal((long)CharacterAttributes.BaseValue(Scenarios.AttributeFocusId), await db.LongAsync(
            $"SELECT level FROM char_abilities WHERE char_id={Owner} AND slot={focusSlot}"),
            "CSR starts with base Focus value");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveAttributeLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for attribute-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
