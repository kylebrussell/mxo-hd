using System.Text;
using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class IgnoreListLifecycleMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000;
    private const int Y = 495, CsrZ = 2300, OtherZ = 2420;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";
    private const string CsrHandle = "CSR_Tester";

    private static byte tellCounter = 0x30;

    public override string Name => "ignore-list-lifecycle";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        CsrZ,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=0 WHERE charId={Owner};",
            $"CREATE TABLE IF NOT EXISTS ignorelist (charId INT UNSIGNED NOT NULL, handle VARCHAR(64) NOT NULL, PRIMARY KEY (charId, handle)) ENGINE=InnoDB DEFAULT CHARSET=latin1;",
            $"DELETE FROM ignorelist WHERE charId={Owner};",
            $"DELETE FROM buddylist WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={CsrZ},rotation=192 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={OtherZ},rotation=0 WHERE handle='{Other}';",
            $"INSERT INTO buddylist (charId, friendId, is_ignored) SELECT {Owner}, charId, 0 FROM characters WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{CsrZ}) with buddy {Friend} ({FriendX},{Y},{CsrZ}) and non-buddy {Other} ({OtherX},{Y},{OtherZ}) online nearby.",
            $"Step 1 (Buddy List UI Ignore + /ignore + local checks): Open Buddy List (B) -> '{Friend}' is under Online. Right-click '{Friend}' -> Ignore -> expect chat line 'Ignoring {Friend}.' and '{Friend}' moves to the Ignore section (red text). Type '/ignore qaother' (lowercase) -> expect 'Ignoring {Other}.' and canonical '{Other}' appears under Ignore (red text). Type '/ignore {CsrHandle}' -> expect \"You can't ignore yourself!\". Type '/ignore {Other} on' -> expect '{Other} is already on ignore list.'. Type '/tell {Friend} blocked' -> expect 'You are currently blocking communication with this user.  Check your ignore list or your chat options.'.",
            $"Step 2 (Blocked Tells + Area/Say + Shout + Emote): Submit {{\"actor\":\"{Friend}\",\"action\":\"ignore-lifecycle\",\"step\":\"send-blocked\"}} and {{\"actor\":\"{Other}\",\"action\":\"ignore-lifecycle\",\"step\":\"send-blocked\"}}. Both helpers verify tell refusal (2c 0x0e000054) and broadcast area/say, shout, and /me emote. Confirm NONE of their tells, area/say lines, shouts, or /me emotes appear in CSR's chat.",
            $"Step 3 (Relog Persistence — one row only): Log CSR out to Character Select (or restart client) and log back in. Expect ZERO 'Ignoring ...' spam on login (silent 80 e1 0x8e00003d; ignored buddy omitted from login 80 d7/80 de). Open Buddy List (B) -> confirm BOTH '{Friend}' and '{Other}' appear ONCE ONLY under Ignore (red text), with NO duplicate '{Friend}' row under Online or Offline. Submit {{\"actor\":\"{Friend}\",\"action\":\"ignore-lifecycle\",\"step\":\"send-blocked-relog\"}} and {{\"actor\":\"{Other}\",\"action\":\"ignore-lifecycle\",\"step\":\"send-blocked-relog\"}} -> confirm NONE of their tells or area/say lines reach CSR after relog.",
            $"Step 4 (Un-Ignore via Buddy List UI + /ignore toggle + delivery resumes): In Buddy List -> Ignore, right-click '{Friend}' -> Un-Ignore -> expect 'Un-ignoring {Friend}.' (no 'Added ...' spam) and '{Friend}' appears ONCE under Online (green text) and is gone from Ignore. Type '/ignore {Other}' (toggle; 7.6005 has no /unignore command) -> expect 'Un-ignoring {Other}.' and '{Other}' is removed from Ignore. Type '/ignore {Other} off' -> expect '{Other} is not on in your ignore list.'. Submit {{\"actor\":\"{Friend}\",\"action\":\"ignore-lifecycle\",\"step\":\"send-allowed\"}} and {{\"actor\":\"{Other}\",\"action\":\"ignore-lifecycle\",\"step\":\"send-allowed\"}} -> confirm CSR receives BOTH tells AND BOTH area/say lines cleanly. Relog once more -> Buddy List shows Ignore empty and '{Friend}' once under Online (green). 0 CRC drops."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, CsrZ), (FriendX, CsrZ), (OtherX, OtherZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        var other = await HeadlessPlayer.LoginAsync(context.Address, Other, Other);
        context.Helpers.Add(Other, other);
        await other.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, other);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await friend.WaitForViewNamedAsync(probe.Handle);
            await other.WaitForViewNamedAsync(probe.Handle);
            await Scenarios.ProveIgnoreListLifecycleAsync(
                probe, friend, other, context.OwnedDatabase!, "CSR_AbilityQA", context.Address);
        }
        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(
        HeadlessPlayer actor,
        JsonElement request,
        Dictionary<string, HeadlessPlayer> helpers,
        ThrowawayDatabase db)
    {
        if (actor.Handle is not (Friend or Other))
            throw new ArgumentException($"Use {Friend} or {Other} for ignore-lifecycle actions.");

        string? step = request.GetProperty("step").GetString();
        string witnessName = actor.Handle == Friend ? Other : Friend;
        HeadlessPlayer witness = helpers[witnessName];
        string prefix = "SOE+MXO+" + await db.ScalarAsync("SELECT name FROM worlds ORDER BY worldId LIMIT 1") + "+";
        byte counter = unchecked(++tellCounter);

        switch (step)
        {
            case "send-blocked":
            case "send-blocked-relog":
            {
                string phase = step == "send-blocked-relog" ? "relog" : "live";
                string tellText = $"Blocked {phase} tell from {actor.Handle}";
                string sayText = $"Blocked {phase} say from {actor.Handle}";
                string shoutText = $"Blocked {phase} shout from {actor.Handle}";
                string emoteText = $"waves blocked {phase} from {actor.Handle}";

                int witnessCursor = witness.World.RpcSnapshot().Count;
                actor.SkipReceived();
                actor.SendRpc(BuildTellRpc(prefix + CsrHandle, tellText, counter));
                await actor.WaitForRpcAsync($"2c {counter:x2} 54 00 00 0e");

                actor.SendRpc(Scenarios.BuildChatRpc(0x10, false, sayText));
                actor.SendRpc(Scenarios.BuildChatRpc(0x10, true, shoutText));
                actor.SendRpc(Scenarios.BuildChatRpc(0x20, false, emoteText));

                await witness.WaitUntilAsync(() =>
                    witness.World.RpcSnapshot().Skip(witnessCursor).Any(r => ContainsAscii(r.Bytes, sayText)) &&
                    witness.World.RpcSnapshot().Skip(witnessCursor).Any(r => ContainsAscii(r.Bytes, shoutText)) &&
                    witness.World.RpcSnapshot().Skip(witnessCursor).Any(r => ContainsAscii(r.Bytes, emoteText)),
                    $"Witness {witness.Handle} received blocked-phase chat from {actor.Handle}", TimeSpan.FromSeconds(8));

                return new { actor = actor.Handle, step, tellRefusedIgnoring = true, areaSayBroadcast = true, shoutBroadcast = true, emoteBroadcast = true };
            }

            case "send-allowed":
            {
                string tellText = $"Allowed tell from {actor.Handle}";
                string sayText = $"Allowed say from {actor.Handle}";

                int witnessCursor = witness.World.RpcSnapshot().Count;
                actor.SkipReceived();
                actor.SendRpc(BuildTellRpc(prefix + CsrHandle, tellText, counter));
                await actor.WaitForRpcAsync($"2c {counter:x2} 84 00 00 8e");

                actor.SendRpc(Scenarios.BuildChatRpc(0x10, false, sayText));
                await witness.WaitUntilAsync(() =>
                    witness.World.RpcSnapshot().Skip(witnessCursor).Any(r => ContainsAscii(r.Bytes, sayText)),
                    $"Witness {witness.Handle} received allowed area say from {actor.Handle}", TimeSpan.FromSeconds(8));

                return new { actor = actor.Handle, step, tellDelivered = true, areaSayDelivered = true };
            }

            default:
                throw new ArgumentException("Use step send-blocked, send-blocked-relog, or send-allowed.");
        }
    }

    private static bool ContainsAscii(byte[] haystack, string needle) =>
        Encoding.Latin1.GetString(haystack).Contains(needle, StringComparison.Ordinal);

    private static byte[] BuildTellRpc(string targetAddress, string text, byte counter)
    {
        byte[] name = Sized(targetAddress);
        byte[] body = Sized(text);
        ushort nameAt = 7;
        ushort textAt = (ushort)(nameAt + name.Length);
        return new byte[] { 0x29 }
            .Concat(BitConverter.GetBytes(nameAt))
            .Concat(BitConverter.GetBytes(textAt))
            .Concat(new byte[] { 0, counter })
            .Concat(name)
            .Concat(body)
            .ToArray();
    }

    private static byte[] Sized(string text)
    {
        byte[] bytes = Encoding.ASCII.GetBytes(text);
        return BitConverter.GetBytes((ushort)(bytes.Length + 1)).Concat(bytes).Append((byte)0).ToArray();
    }
}
