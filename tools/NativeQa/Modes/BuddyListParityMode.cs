using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class BuddyListParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "buddy-list-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};",
            $"DELETE FROM buddylist WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing {Friend} ({FriendX},{Y},{Z}). No movement or dev commands needed.",
            $"Type /friend qafriend (lowercase!) in chat. Expect 80 d6 -> 80 d7 success (0x8e000084) with canonical '{Friend}' + 80 de online notice. Open the Buddy List and confirm '{Friend}' appears online with canonical capitalization.",
            $"Type /friend CSR_Tester (self-add). Expect 80 d7 refusal (0x0e000041) and CSR_Tester is NOT added to the Buddy List. Then submit {{\"actor\":\"{Friend}\",\"action\":\"buddy-check\",\"step\":\"relog\"}} and confirm CSR receives 80 df ({Friend} offline) followed by 80 de ({Friend} online)."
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
            await Scenarios.ProveBuddyListParityAsync(probe, friend, context.OwnedDatabase!);
            probe.SkipReceived();
            await SendActionAsync(
                friend,
                JsonDocument.Parse("{\"step\":\"relog\"}").RootElement,
                context.Address,
                context.Helpers);
            await probe.WaitForRpcAsync("80 df 04 00");
            await probe.WaitForRpcAsync("80 de 05 00 00");
        }
        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(
        HeadlessPlayer actor,
        JsonElement request,
        ServerAddress address,
        Dictionary<string, HeadlessPlayer> helpers)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for buddy-check actions.");
        string? step = request.GetProperty("step").GetString();
        if (step != "relog") throw new ArgumentException("Use step relog.");

        actor.SendRpc("80 fc 00");
        await actor.WaitForRpcAsync("80 fd");
        actor.SendRpc("80 fe 00");
        actor.Dispose();
        await Task.Delay(TimeSpan.FromSeconds(1));

        var returned = await HeadlessPlayer.LoginAsync(address, Friend, Friend);
        await returned.EnterWorldAsync();
        helpers[Friend] = returned;
        return new { actor = Friend, relogged = true };
    }
}
