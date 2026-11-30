using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class DuelChallengeParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, FarX = 17000, Y = 495, Z = 2300, FarZ = 6400;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "duel-challenge-parity";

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
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing {Friend} ({FriendX},{Y},{Z}); out-of-range point ({FarX},{Y},{FarZ}, 41 m south, inside 50 m view radius).",
            $"Step 1 (out-of-range accept refusal): Submit {{\"actor\":\"{Friend}\",\"action\":\"duel-parity\",\"step\":\"challenge-then-move-far\"}} -> {Friend} challenges CSR (51 popup appears) and moves 41 m south. Click Yes on the duel dialog -> confirm server refuses with 53 02 00 ('too far away') and NO 55 DuelBegin / NO DuelID lock.",
            $"Step 2 (stance clear + duel start): Submit {{\"actor\":\"{Friend}\",\"action\":\"duel-parity\",\"step\":\"return-near\"}} -> {Friend} returns in front of CSR. Type /sit on CSR, then submit {{\"actor\":\"{Friend}\",\"action\":\"duel-parity\",\"step\":\"challenge-near\"}} -> click Yes on the duel dialog -> confirm CSR automatically stands out of /sit (stance 0) and enters the duel (55 + paired DuelIDs).",
            $"Step 3 (clean surrender): Type /duel stop -> confirm 56 02 surrender notice and DuelID cleared to 0, 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach ((int x, int z) in new[] { (CsrX, Z), (FriendX, Z), (FarX, FarZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveDuelChallengeParityAsync(probe, friend, FriendX, FarX, Y, Z, FarZ);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for duel-parity actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "challenge-then-move-far" => Scenarios.HelperDuelChallengeAndMoveFarAsync(actor, "CSR_Tester", FarX, Y, FarZ),
            "return-near" => Scenarios.HelperDuelMoveAsync(actor, FriendX, Y, Z, "return-near"),
            "challenge-near" => Scenarios.HelperDuelReturnAndChallengeAsync(actor, "CSR_Tester", FriendX, Y, Z),
            _ => throw new ArgumentException("Use step challenge-then-move-far, return-near, or challenge-near.")
        };
    }
}
