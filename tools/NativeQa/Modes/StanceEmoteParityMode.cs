using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class StanceEmoteParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, Y = 495, Z = 2300, OtherZ = 2420;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";

    public override string Name => "stance-emote-parity";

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
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={OtherZ},rotation=128 WHERE handle='{Other}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) near {Friend} ({FriendX},{Y},{Z}, pre-seeded /sit) and {Other} ({OtherX},{Y},{OtherZ}, pre-seeded /dance3).",
            $"On world entry (before doing anything), confirm {Friend} is already sitting on the ground (01 2a .. 40 0a) and {Other} is already dancing (01 2a .. 40 13).",
            $"Target {Friend} and type /hug -> expect refusal (cannot perform while sitting). Submit {{\"actor\":\"{Friend}\",\"action\":\"stance-parity\",\"step\":\"hug-while-sitting\"}} -> confirm 32 04 refusal on helper and ZERO Interactive Emote popup on CSR.",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"stance-parity\",\"step\":\"stand-and-hug\"}} -> confirm {Friend} stands up and CSR receives the Interactive Emote Yes/No popup (31) for /hug; click Yes to complete the hug."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z), (OtherX, OtherZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        var other = await HeadlessPlayer.LoginAsync(context.Address, Other, Other);
        context.Helpers.Add(Other, other);
        await other.EnterWorldAsync();

        // Enter stances BEFORE CSR logs in so stock login proves late-join stance replay.
        friend.SendRpc("34 0a");
        await friend.WaitForViewUpdateAsync(2, "03 28 ?? 40 0a 00 00 10");
        other.SendRpc("34 13");
        await other.WaitForViewUpdateAsync(2, "01 28 ?? 40 13 00 00 10");

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveStanceEmoteParityAsync(probe, friend, other);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for stance-parity actions.");
        string? step = request.GetProperty("step").GetString();
        bool standFirst = step switch
        {
            "hug-while-sitting" => false,
            "stand-and-hug" => true,
            _ => throw new ArgumentException("Use step hug-while-sitting or stand-and-hug.")
        };
        return Scenarios.ProbeStancePairedEmoteAsync(actor, "CSR_Tester", standFirst);
    }
}
