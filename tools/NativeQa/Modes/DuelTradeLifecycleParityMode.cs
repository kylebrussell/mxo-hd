using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class DuelTradeLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.DuelTradeOwnerX;
    private const int FriendX = Scenarios.DuelTradeFriendX;
    private const int Y = Scenarios.DuelTradeY;
    private const int Z = Scenarios.DuelTradeZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "duel-trade-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=500 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot=1;",
            $"INSERT INTO inventory (charId,goid,slot,count,purity) VALUES ({Owner},{NpcLoot.CodeBit1},1,1,0);"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR has 500 Info and a Code Bit in bag slot 1; {Friend} stands beside CSR at ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks /duel): Submit {{\"actor\":\"{Friend}\",\"action\":\"duel-trade-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Select {Friend} and type /duel -> refused immediately (53 01, unavailable to duel), zero 51 popup sent to {Friend}, Trade window stays cleanly open.",
            $"Step 2 (active duel blocks Secure Trade before combat swings): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"duel-trade-lifecycle\",\"step\":\"cancel-trade\"}}). Select {Friend} and type /duel -> 54 sent; submit {{\"actor\":\"{Friend}\",\"action\":\"duel-trade-lifecycle\",\"step\":\"accept-duel\"}} -> 55 Duel begins. Without attacking, submit {{\"actor\":\"{Friend}\",\"action\":\"duel-trade-lifecycle\",\"step\":\"trade-during-duel\"}} (refused 81 83 0f 00 06 00 00 18 RequestInCombat, zero 81 84 on CSR) AND drag the Code Bit from bag slot 1 onto {Friend} -> refused immediately (81 83 0f 00 06 00 00 18 in-combat trade refusal, no Trade window opens).",
            $"Step 3 (control — /duel stop restores Secure Trade): Type /duel stop -> duel ends (56 02). Submit {{\"actor\":\"{Friend}\",\"action\":\"duel-trade-lifecycle\",\"step\":\"open-trade\"}} -> Trade window opens cleanly (81 84); click Cancel -> closes cleanly (81 87); 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveDuelTradeLifecycleParityAsync(probe, friend);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for duel-trade-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            "accept-duel" => Scenarios.HelperAcceptDuelAsync(actor, "CSR_Tester"),
            "trade-during-duel" => Scenarios.HelperTradeRefusedDuringDuelAsync(actor, "CSR_Tester"),
            _ => throw new ArgumentException("Use step open-trade, cancel-trade, accept-duel, or trade-during-duel.")
        };
    }
}
