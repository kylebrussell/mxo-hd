using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class EmergencyJackoutParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "emergency-jackout-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) near watcher {Friend} ({FriendX},{Y},{Z}).",
            "Press Esc (or open System Menu) -> click Exit Game (away from any hardline, sends 80 fc 02) -> confirm CSR kneels (02 00 03 28 .. c0 00 74 00 10 .. 10 01), chat prints the 30-second jackout countdown notice (2e 07 0x2e000023), and the jackout countdown appears.",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"jackout-watch\",\"step\":\"observe-start\"}} -> confirms nearby watcher {Friend} received CSR's kneel animation (01 2a .. c0 00 74 00 10 00).",
            "Tap W briefly to move -> confirm CSR receives AbandonedState=0 (02 00 02 80 80 80 80 80 80 10 00), chat prints jackout cancelled (2e 07 0x2e000025), CSR stands up, and remains connected cleanly.",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"jackout-watch\",\"step\":\"trigger-helper-jackout\"}} -> confirm {Friend} visually kneels on CSR's screen; then submit step \"cancel-helper-jackout\" to cancel {Friend}'s jackout."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveEmergencyJackoutParityAsync(probe, friend);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for jackout-watch actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "observe-start" => Scenarios.ObserveWatcherJackoutStartAsync(actor, "CSR_Tester"),
            "trigger-helper-jackout" => Scenarios.TriggerHelperJackoutAsync(actor, cancelByMoving: false),
            "cancel-helper-jackout" => Scenarios.TriggerHelperJackoutAsync(actor, cancelByMoving: true),
            _ => throw new ArgumentException("Use step observe-start, trigger-helper-jackout, or cancel-helper-jackout.")
        };
    }
}
