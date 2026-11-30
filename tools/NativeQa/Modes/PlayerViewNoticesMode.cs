using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class PlayerViewNoticesMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, FarX = 29000, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "player-view-notices";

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
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing {Friend} ({FriendX},{Y},{Z}).",
            $"On entering world, confirm {Friend} renders directly in front of CSR and chat does NOT print 'Player {Friend} with new View ID ... jacked in'.",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"player-view\",\"step\":\"leave-range\"}} -> {Friend} moves 120 m away (beyond 50 m view radius); confirm {Friend} disappears cleanly from CSR's view with ZERO 'Player {Friend} with View ID ... jacked out!' MODAL popup.",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"player-view\",\"step\":\"return-range\"}} -> {Friend} returns to ({FriendX},{Y},{Z}); confirm {Friend} reappears cleanly in front of CSR with ZERO 'with new View ID ... jacked in' chat spam."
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
            await Scenarios.ProvePlayerViewNoticesAsync(probe, friend);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for player-view actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "leave-range" => Scenarios.HelperMovePlayerViewAsync(actor, FarX, Y, Z, "leave-range"),
            "return-range" => Scenarios.HelperMovePlayerViewAsync(actor, FriendX, Y, Z, "return-range"),
            _ => throw new ArgumentException("Use step leave-range or return-range.")
        };
    }
}
