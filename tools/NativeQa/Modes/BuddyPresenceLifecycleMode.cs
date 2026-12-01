using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class BuddyPresenceLifecycleMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string LaFriend = "QAOther";
    private const string OfflineFriend = "QAFar";

    private HeadlessPlayer? loadingAreaHelper;

    internal override bool HelperConnectionReady(HeadlessPlayer helper) =>
        ReferenceEquals(helper, loadingAreaHelper)
            ? !helper.World.CurrentOwnViewLife().OwnViewReady
            : base.HelperConnectionReady(helper);

    public override string Name => "buddy-presence-lifecycle";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=0 WHERE charId={Owner};",
            $"DELETE FROM buddylist WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={Z},rotation=0 WHERE handle='{LaFriend}';",
            $"DELETE FROM buddylist WHERE charId IN ({Owner}, (SELECT charId FROM characters WHERE handle='{Friend}'));",
            $"INSERT INTO buddylist (charId, friendId, is_ignored) SELECT {Owner}, charId, 0 FROM characters WHERE handle IN ('{Friend}','{LaFriend}','{OfflineFriend}');",
            $"INSERT INTO buddylist (charId, friendId, is_ignored) SELECT charId, {Owner}, 0 FROM characters WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}, rotation=0) facing Mara Central hardline booth 152, with {Friend} online in Mara ({FriendX},{Y},{Z}), {LaFriend} online in the Loading Area, and {OfflineFriend} offline.",
            $"Step 1 (Login snapshot & Loading Area buddy online): After login, verify NO spurious 'is in The Matrix.' chat spam on login. Open the Buddy List (B) -> under Online expect BOTH '{Friend}' and '{LaFriend}' (green/online icon, one row each); under Offline expect '{OfflineFriend}' (grey/offline icon, one row).",
            $"Step 2 (Helper LA round-trip): Keep the Buddy List open and submit {{\"actor\":\"{Friend}\",\"action\":\"buddy-presence\",\"step\":\"la-roundtrip\"}} -> {Friend} enters and leaves the Loading Area. Expect ZERO '{Friend} is offline.' / '{Friend} is in The Matrix.' chat lines and '{Friend}' stays cleanly under Online with no duplicate rows.",
            $"Step 3 (CSR in Loading Area receives live offline/online notices): Right-click booth 152 -> Loading Area -> Confirm. Submit {{\"actor\":\"{Friend}\",\"action\":\"buddy-presence\",\"step\":\"logout\"}} -> CSR in LA receives 80 df, prints '{Friend} is offline.' and moves '{Friend}' to Offline. Then submit {{\"actor\":\"{Friend}\",\"action\":\"buddy-presence\",\"step\":\"login\"}} -> CSR in LA receives 80 de, prints '{Friend} is in The Matrix.' and moves '{Friend}' back to Online.",
            $"Step 4 (Return to Mara & LA buddy quits): Pick Mara Central hardline 152 back to Mara -> Buddy List still shows Online: '{Friend}', '{LaFriend}' and Offline: '{OfflineFriend}' with NO duplicate rows and NO spurious chat. Then submit {{\"actor\":\"{LaFriend}\",\"action\":\"buddy-presence\",\"step\":\"logout-la\"}} -> CSR receives 80 df, prints '{LaFriend} is offline.' and moves '{LaFriend}' to Offline. 0 CRC drops."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        var laFriend = await HeadlessPlayer.LoginAsync(context.Address, LaFriend, LaFriend);
        context.Helpers.Add(LaFriend, laFriend);
        await laFriend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, laFriend);
        await Scenarios.EnterLoadingAreaViaMaraCentralBoothAsync(laFriend);
        loadingAreaHelper = laFriend;

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveBuddyPresenceLifecycleAsync(
                probe, friend, laFriend, OfflineFriend, context.Address, db, context.Helpers);
            // Restore LA helper for NativeQaReadiness check after StockProbe completes step 7.
            var restoredLa = await HeadlessPlayer.LoginAsync(context.Address, LaFriend, LaFriend);
            await restoredLa.EnterWorldAsync();
            await Scenarios.EnterLoadingAreaViaMaraCentralBoothAsync(restoredLa);
            context.Helpers[LaFriend] = restoredLa;
            loadingAreaHelper = restoredLa;
        }
        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(
        HeadlessPlayer actor,
        JsonElement request,
        ServerAddress address,
        Dictionary<string, HeadlessPlayer> helpers)
    {
        string? step = request.GetProperty("step").GetString();
        switch (step)
        {
            case "la-roundtrip":
                if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for la-roundtrip.");
                await Scenarios.EnterLoadingAreaViaMaraCentralBoothAsync(actor);
                await Scenarios.ReturnFromLoadingAreaToMaraCentralAsync(actor);
                return new { actor = Friend, laRoundTrip = true };
            case "logout":
                if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for logout.");
                actor.SendRpc("80 fc 00");
                await actor.WaitForRpcAsync("80 fd");
                actor.SendRpc("80 fe 00");
                actor.Dispose();
                await Task.Delay(TimeSpan.FromSeconds(1));
                return new { actor = Friend, loggedOut = true };
            case "login":
                if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for login.");
                var returned = await HeadlessPlayer.LoginAsync(address, Friend, Friend);
                await returned.EnterWorldAsync();
                helpers[Friend] = returned;
                return new { actor = Friend, loggedIn = true };
            case "logout-la":
                if (actor.Handle != LaFriend) throw new ArgumentException($"Use {LaFriend} for logout-la.");
                actor.SendRpc("80 fc 00");
                await actor.WaitForRpcAsync("80 fd");
                actor.SendRpc("80 fe 00");
                actor.Dispose();
                await Task.Delay(TimeSpan.FromSeconds(1));
                return new { actor = LaFriend, loggedOutFromLa = true };
            default:
                throw new ArgumentException("Use step la-roundtrip, logout, login, or logout-la.");
        }
    }
}
