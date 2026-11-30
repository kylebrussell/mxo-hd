using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class LoadoutLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.LoadoutOwnerX;
    private const int FriendX = Scenarios.LoadoutFriendX;
    private const int Y = Scenarios.LoadoutY;
    private const int Z = Scenarios.LoadoutZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "loadout-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17, 52 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            AbilityTrainingFixture.Seed(Owner),
            $"UPDATE characters SET district='sl',districtId=1,level=50,exp={PlayerProgression.ExperienceForLevel(50)},x={CsrX},y={Y},z={Z},rotation=64,cash=1000 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central beside Mara NW Hardline booth ({CsrX},{Y},{Z}): CSR is level 50 with Write Code (37) archived (unloaded); {Friend} is beside CSR at ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks ability load): Click the Mara NW Hardline booth -> Abilities (Load/Unload Abilities window opens). Submit {{\"actor\":\"{Friend}\",\"action\":\"loadout-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Try to Load Write Code -> refused immediately ('You cannot change loaded abilities while trading.'); no 80 b2 emitted and Write Code stays archived.",
            $"Step 2 (cancel trade -> ability load succeeds): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"loadout-lifecycle\",\"step\":\"cancel-trade\"}}). Load Write Code -> loads cleanly (80 b2 25 00 0e 00 31 01).",
            $"Step 3 (active trade blocks ability unload, then cancel succeeds): Submit step 'open-trade' -> try to Unload Write Code -> refused ('You cannot change loaded abilities while trading.', 5f 08 02 00 clears the client wait state, no 80 b3). Cancel trade -> one double-click on Write Code unloads cleanly (80 b3 25 00); 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        ushort slot = AbilityTrainingFixture.Slot(Scenarios.LoadoutWriteCodeAbility);
        Check.Equal(0L, await db.LongAsync(
            $"SELECT is_loaded FROM char_abilities WHERE char_id={Owner} AND slot={slot}"),
            "CSR starts with Write Code archived");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveLoadoutLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for loadout-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
