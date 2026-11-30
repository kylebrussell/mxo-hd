using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class JackoutLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.JackoutLifecycleOwnerX;
    private const int FriendX = Scenarios.JackoutLifecycleFriendX;
    private const int Y = Scenarios.JackoutLifecycleY;
    private const int Z = Scenarios.JackoutLifecycleZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "jackout-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=500 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): {Friend} stands beside CSR at ({FriendX},{Y},{Z}).",
            $"Step 1 (emergency jackout aborts open Secure Trade and clears /sit): Type /sit on CSR -> CSR sits down. Submit {{\"actor\":\"{Friend}\",\"action\":\"jackout-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Press Esc -> Exit Game (sends 80 fc 02) -> CSR's Trade window closes immediately (81 87 1b 00 00 8e, 'Trade cancelled: you are jacking out.'), /sit clears, and CSR kneels into the 30 s jackout countdown (2e 07 0x2e000023).",
            $"Step 2 (verify partner saw trade abort + jackout kneel, then cancel jackout): Submit {{\"actor\":\"{Friend}\",\"action\":\"jackout-lifecycle\",\"step\":\"verify-aborted\"}} -> confirms {Friend} received 'Trade cancelled: your partner is jacking out.', 81 87 23 00 00 0e, and CSR's kneel update. Tap W on CSR to move -> jackout cancels cleanly (AbandonedState=0, 2e 07 0x2e000025).",
            $"Step 3 (control — Secure Trade reopens cleanly): Submit {{\"actor\":\"{Friend}\",\"action\":\"jackout-lifecycle\",\"step\":\"open-trade\"}} -> Trade window opens cleanly (81 84); click Cancel -> closes cleanly (81 87); 0 CRC."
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
            await Scenarios.ProveJackoutLifecycleParityAsync(probe, friend);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for jackout-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "verify-aborted" => Scenarios.HelperVerifyJackoutAbortedTradeAsync(actor, "CSR_Tester"),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade, verify-aborted, or cancel-trade.")
        };
    }
}
