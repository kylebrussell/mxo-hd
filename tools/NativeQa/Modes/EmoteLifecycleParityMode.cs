using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class EmoteLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.EmoteLifecycleOwnerX;
    private const int FriendX = Scenarios.EmoteLifecycleFriendX;
    private const int IgnoreX = Scenarios.EmoteLifecycleIgnoreX;
    private const int Y = Scenarios.EmoteLifecycleY;
    private const int Z = Scenarios.EmoteLifecycleZ;
    private const int IgnoreZ = Scenarios.EmoteLifecycleIgnoreZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string Ignorer = "QAOther";

    public override string Name => "emote-lifecycle-parity";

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
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';",
            $"UPDATE characters SET district='sl',districtId=1,x={IgnoreX},y={Y},z={IgnoreZ},rotation=128,cash=500 WHERE handle='{Ignorer}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): {Friend} stands beside CSR at ({FriendX},{Y},{Z}); {Ignorer} stands at ({IgnoreX},{Y},{IgnoreZ}) and already ignores CSR_Tester.",
            $"Step 1 (active trade blocks paired emote): Submit {{\"actor\":\"{Friend}\",\"action\":\"emote-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Select {Friend} and type /hug -> refused immediately (32 04, '{Friend} cannot perform an interactive emote with you.'), zero 31 sent to {Friend}, no beckon animation.",
            $"Step 2 (ignored target blocks paired emote): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"emote-lifecycle\",\"step\":\"cancel-trade\"}}). Select {Ignorer} and type /hug -> refused immediately (32 07, '{Ignorer} is ignoring you'), zero 31 sent to {Ignorer}, no beckon animation.",
            $"Step 3 (control — clear state /hug succeeds): Select {Friend} and type /hug -> CSR beckons, then submit {{\"actor\":\"{Friend}\",\"action\":\"emote-lifecycle\",\"step\":\"accept-hug\"}} -> {Friend} accepts (32 01), CSR prints '{Friend} agrees to a hug.' and plays the hug animation; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z), (IgnoreX, IgnoreZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        var ignorer = await HeadlessPlayer.LoginAsync(context.Address, Ignorer, Ignorer);
        context.Helpers.Add(Ignorer, ignorer);
        await ignorer.EnterWorldAsync();
        await Scenarios.HelperIgnorePlayerAsync(ignorer, "CSR_Tester");

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveEmoteLifecycleParityAsync(probe, friend, ignorer);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for emote-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            "accept-hug" => Scenarios.HelperAcceptHugAsync(actor, "CSR_Tester"),
            _ => throw new ArgumentException("Use step open-trade, cancel-trade, or accept-hug.")
        };
    }
}
