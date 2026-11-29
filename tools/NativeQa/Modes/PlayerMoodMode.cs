using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class PlayerMoodMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "player-mood";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[] { $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};" },
        new[] { $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';" },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing {Friend} ({FriendX},{Y},{Z}). No movement or dev commands needed.",
            $"Type /mood angry (or pick any non-neutral mood from /mood). Expect client 35 <id> -> own view 02 00 01 01 00 <id> (not the old broken 02 00 02 02 ...), and CSR's idle posture/expression updates. Run {{\"actor\":\"{Friend}\",\"action\":\"mood\",\"step\":\"verify-csr\"}} to confirm {Friend} received CSR's observer mood update.",
            $"Run {{\"actor\":\"{Friend}\",\"action\":\"mood\",\"step\":\"set\",\"mood\":13}} and observe {Friend} adopt the mood posture (expect <{Friend}View> 01 01 00 0d in CSR's stream). Then run {{\"actor\":\"{Friend}\",\"action\":\"mood\",\"step\":\"set\",\"mood\":0}} and confirm {Friend} returns to neutral (01 01 00 00), and type /mood neutral on CSR."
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
            await Scenarios.ProvePlayerMoodAsync(probe, friend);
        }
        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for mood actions.");
        string? step = request.GetProperty("step").GetString();
        switch (step)
        {
            case "verify-csr":
            {
                var csrView = await actor.WaitForViewNamedAsync("CSR_Tester");
                byte[] seen = Scenarios.FindObservedMoodUpdates(actor, csrView.ViewId);
                Check.That(seen.Any(m => m != 0), "QAFriend observed a non-zero mood update on CSR_Tester");
                return new { csrView = csrView.ViewId, observedMoods = seen.Select(m => (int)m).ToArray() };
            }
            case "set":
            {
                byte mood = (byte)request.GetProperty("mood").GetInt32();
                actor.SendRpc($"35 {mood:x2}");
                await actor.WaitForViewUpdateAsync(2, $"01 01 00 {mood:x2}");
                return $"QAFriend set mood {mood} (0x{mood:x2})";
            }
            default:
                throw new ArgumentException("Use step verify-csr or set.");
        }
    }
}
