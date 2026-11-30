using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class TrainingLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.TrainingOwnerX;
    private const int FriendX = Scenarios.TrainingFriendX;
    private const int Y = Scenarios.TrainingY;
    private const int Z = Scenarios.TrainingZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "training-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17, 52 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            AbilityTrainingFixture.Seed(Owner),
            $"UPDATE characters SET district='sl',districtId=1,level=50,exp={PlayerProgression.ExperienceForLevel(50)},x={CsrX},y={Y},z={Z},rotation=64,cash={Scenarios.TrainingStartingInfo} WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR is level 50 with 1,000,000 Info and Hacker (52) loaded at level 49; {Friend} is beside CSR at ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks ability training): Submit {{\"actor\":\"{Friend}\",\"action\":\"training-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open Character (C) -> Upgrade tab, select Hacker (49 -> 50, cost 500,000 Info), and click Upgrade -> refused immediately ('You cannot train abilities while trading.', 80 b8 34 00 00 00 0c 00 00 18); Hacker stays level 49 and Info stays 1,000,000.",
            $"Step 2 (cancel trade -> ability training succeeds): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"training-lifecycle\",\"step\":\"cancel-trade\"}}). Click Upgrade on Hacker (49 -> 50) -> succeeds cleanly (80 b8 34 00 32 00 00 00 00 00), Hacker becomes level 50, Info drops 1,000,000 -> 500,000; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        ushort slot = AbilityTrainingFixture.Slot(Scenarios.TrainingHackerAbility);
        Check.Equal(49L, await db.LongAsync(
            $"SELECT level FROM char_abilities WHERE char_id={Owner} AND slot={slot}"),
            "CSR starts with Hacker at level 49");
        Check.Equal(Scenarios.TrainingStartingInfo, await db.LongAsync(
            $"SELECT cash FROM characters WHERE charId={Owner}"),
            "CSR starts with 1,000,000 Info");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveTrainingLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for training-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
