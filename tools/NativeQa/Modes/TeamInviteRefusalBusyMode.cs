using System.Text;
using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class TeamInviteRefusalBusyMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, FarX = 17120;
    private const int Y = 495, CsrZ = 2300, BackZ = 2420;
    private const uint Owner = 110;
    private const byte TeamGroup = 3;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";
    private const string Far = "QAFar";

    private static int friendInvitesBeforeIgnore;
    private static int friendRpcBeforeInviteCsr;

    public override string Name => "team-invite-refusal-busy";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        CsrZ,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=0,cash=500 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={CsrZ},rotation=192,cash=500 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={BackZ},rotation=0,cash=500 WHERE handle='{Other}';",
            $"UPDATE characters SET x={FarX},y={Y},z={BackZ},rotation=192,cash=500 WHERE handle='{Far}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{CsrZ}) with {Friend}, {Other}, and {Far} online nearby. Note: each refused team invite starts the stock ~2 min per-target re-invite cooldown ('You need to wait N seconds before inviting X again'), so wait ~2 min between repeated '/invite {Friend}' attempts across Steps 2-4.",
            $"Step 1 (Already on another team -> 0x0d000030): Submit {{\"actor\":\"{Other}\",\"action\":\"team-invite-refusal\",\"step\":\"team-other-far\"}}. Type '/invite {Other}' (or right-click -> Invite to Team). Expect stock dialog '{Other} is already a member of another mission team.' and NO 'Mission team created.' / NO Team Window on CSR.",
            $"Step 2 (Considering another invite -> 0x0d00002f): Submit {{\"actor\":\"{Other}\",\"action\":\"team-invite-refusal\",\"step\":\"hold-pending\"}}. Type '/invite {Friend}'. Expect stock dialog '{Friend} is considering joining another team already.' and NO phantom team created on CSR. Then submit {{\"actor\":\"{Friend}\",\"action\":\"team-invite-refusal\",\"step\":\"decline-pending\"}}.",
            $"Step 3 (Target busy trading -> 0x0d000038 + notice): Wait ~2 min for the stock re-invite cooldown on {Friend}, then submit {{\"actor\":\"{Friend}\",\"action\":\"team-invite-refusal\",\"step\":\"start-trade\"}}. Type '/invite {Friend}'. Expect stock dialog '{Friend} is not allowed to join mission teams.' AND broadcast notice 'That player is busy trading and cannot accept a mission team invitation right now.' with NO phantom team created. Then submit {{\"actor\":\"{Friend}\",\"action\":\"team-invite-refusal\",\"step\":\"cancel-trade\"}}.",
            $"Step 4 (Ignore blocks Team Invite + /ignore cancels pending Team Invite): Wait ~2 min for the stock re-invite cooldown on {Friend}, then submit {{\"actor\":\"{Friend}\",\"action\":\"team-invite-refusal\",\"step\":\"ignore-csr\"}}. Type '/invite {Friend}' -> expect '{Friend} has declined to join the mission team.' with NO phantom team created. Submit {{\"actor\":\"{Friend}\",\"action\":\"team-invite-refusal\",\"step\":\"unignore-csr\"}} (verify invitesWhileIgnored=0). Submit {{\"actor\":\"{Friend}\",\"action\":\"team-invite-refusal\",\"step\":\"invite-csr\"}} -> CSR receives Team Invite popup -> type '/ignore {Friend}' -> submit {{\"actor\":\"{Friend}\",\"action\":\"team-invite-refusal\",\"step\":\"check-declined\"}} (expect declined=true). Un-ignore {Friend} via '/ignore {Friend}' (toggle) or Buddy List -> Ignore -> right-click {Friend} -> Un-Ignore (7.6005 has no '/unignore' command), wait ~2 min for the stock re-invite cooldown, then type '/invite {Friend}' and submit {{\"actor\":\"{Friend}\",\"action\":\"team-invite-refusal\",\"step\":\"accept-csr\"}} -> Team Window opens cleanly with CSR and {Friend}. 0 CRC drops."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, CsrZ), (FriendX, CsrZ), (OtherX, BackZ), (FarX, BackZ) })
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

        var far = await HeadlessPlayer.LoginAsync(context.Address, Far, Far);
        context.Helpers.Add(Far, far);
        await far.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, far);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveTeamInviteRefusalBusyAsync(probe, friend, other, far);
        }

        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(
        HeadlessPlayer actor,
        JsonElement request,
        Dictionary<string, HeadlessPlayer> helpers)
    {
        string? step = request.GetProperty("step").GetString();
        switch (step)
        {
            case "team-other-far":
            {
                var other = helpers[Other];
                var far = helpers[Far];
                int start = far.World.RpcSnapshot().Count;
                other.SendRpc(BuildTeamInvite(far.Handle));
                await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8f),
                    "QAFar receives QAOther invite", TimeSpan.FromSeconds(8));
                far.SendRpc(BuildInviteAnswer(TeamGroup, 0, other.Handle));
                await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8e),
                    "QAFar joins QAOther team", TimeSpan.FromSeconds(8));
                return new { teamed = new[] { Other, Far } };
            }

            case "hold-pending":
            {
                var other = helpers[Other];
                var friend = helpers[Friend];
                int start = friend.World.RpcSnapshot().Count;
                other.SendRpc(BuildTeamInvite(friend.Handle));
                await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8f),
                    "QAFriend receives pending invite from QAOther", TimeSpan.FromSeconds(8));
                return new { pendingOn = Friend, from = Other };
            }

            case "decline-pending":
            {
                var friend = helpers[Friend];
                var other = helpers[Other];
                var far = helpers[Far];
                int oStart = other.World.RpcSnapshot().Count;
                friend.SendRpc(BuildInviteAnswer(TeamGroup, 0x0d00002eu, other.Handle));
                await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(oStart)
                    .Any(r => r.Bytes.Length >= 8 && r.Bytes[0] == 0x6f && r.Bytes[1] == TeamGroup),
                    "QAOther receives QAFriend decline", TimeSpan.FromSeconds(8));
                int farStart = far.World.RpcSnapshot().Count;
                other.SendRpc("77 03");
                await far.WaitUntilAsync(() => far.World.RpcSnapshot().Skip(farStart)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x77 && r.Bytes[1] == TeamGroup),
                    "QAOther disbands team", TimeSpan.FromSeconds(8));
                return new { declined = true, disbanded = true };
            }

            case "start-trade":
            {
                var friend = helpers[Friend];
                var other = helpers[Other];
                int oStart = other.World.RpcSnapshot().Count;
                await Scenarios.HelperOpenTradeAsync(friend, other.Handle, 50u);
                await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(oStart)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x84),
                    "Trade open between QAFriend and QAOther", TimeSpan.FromSeconds(8));
                return new { trading = new[] { Friend, Other } };
            }

            case "cancel-trade":
            {
                var friend = helpers[Friend];
                var other = helpers[Other];
                int oStart = other.World.RpcSnapshot().Count;
                await Scenarios.HelperCancelTradeAsync(friend);
                await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(oStart)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x87),
                    "Trade cancelled", TimeSpan.FromSeconds(8));
                return new { tradeCancelled = true };
            }

            case "ignore-csr":
            {
                var friend = helpers[Friend];
                int start = friend.World.RpcSnapshot().Count;
                friend.SendRpc(BuildIgnoreRpc(0xe0, "CSR_Tester"));
                await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe1),
                    "QAFriend ignores CSR_Tester", TimeSpan.FromSeconds(8));
                friendInvitesBeforeIgnore = friend.World.RpcSnapshot()
                    .Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8f);
                return new { actor = Friend, ignoring = "CSR_Tester" };
            }

            case "unignore-csr":
            {
                var friend = helpers[Friend];
                int invitesNow = friend.World.RpcSnapshot()
                    .Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8f);
                int start = friend.World.RpcSnapshot().Count;
                friend.SendRpc(BuildIgnoreRpc(0xe2, "CSR_Tester"));
                await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe3),
                    "QAFriend unignores CSR_Tester", TimeSpan.FromSeconds(8));
                return new { actor = Friend, unignored = "CSR_Tester", invitesWhileIgnored = invitesNow - friendInvitesBeforeIgnore };
            }

            case "invite-csr":
            {
                var friend = helpers[Friend];
                friendRpcBeforeInviteCsr = friend.World.RpcSnapshot().Count;
                friend.SendRpc(BuildTeamInvite("CSR_Tester"));
                await Task.Delay(300);
                return new { actor = Friend, invited = "CSR_Tester" };
            }

            case "check-declined":
            {
                var friend = helpers[Friend];
                byte[] declined = new byte[] { 0x6f, TeamGroup, 0x08, 0x00 }.Concat(BitConverter.GetBytes(0x0d00002eu)).ToArray();
                bool sawDeclined = friend.World.RpcSnapshot().Skip(friendRpcBeforeInviteCsr)
                    .Any(r => r.Bytes.Length >= declined.Length && r.Bytes.AsSpan(0, declined.Length).SequenceEqual(declined));
                // Clean up friend's solo team created by the valid invite.
                friend.SendRpc("77 03");
                await Task.Delay(200);
                return new { actor = Friend, declined = sawDeclined };
            }

            case "accept-csr":
            {
                var friend = helpers[Friend];
                int start = friend.World.RpcSnapshot().Count;
                friend.SendRpc(BuildInviteAnswer(TeamGroup, 0, "CSR_Tester"));
                await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8e),
                    "QAFriend joins CSR_Tester's team", TimeSpan.FromSeconds(8));
                return new { actor = Friend, joined = "CSR_Tester" };
            }

            default:
                throw new ArgumentException("Use step team-other-far, hold-pending, decline-pending, start-trade, cancel-trade, ignore-csr, unignore-csr, invite-csr, check-declined, or accept-csr.");
        }
    }

    private static byte[] BuildTeamInvite(string inviteeHandle) =>
        new byte[] { 0x6e }.Concat(SocialRequests.BuildGroupInvite(TeamGroup, inviteeHandle, "")).ToArray();

    private static byte[] BuildInviteAnswer(byte groupType, uint result, string inviterHandle)
    {
        byte[] handle = Encoding.ASCII.GetBytes(inviterHandle);
        var bytes = new List<byte> { 0x6f, groupType, 0x08, 0x00 };
        bytes.AddRange(BitConverter.GetBytes(result));
        bytes.AddRange(BitConverter.GetBytes((ushort)(handle.Length + 1)));
        bytes.AddRange(handle);
        bytes.Add(0);
        return bytes.ToArray();
    }

    private static byte[] BuildIgnoreRpc(byte subOpcode, string target)
    {
        byte[] name = Encoding.ASCII.GetBytes(target);
        var bytes = new List<byte> { 0x80, subOpcode, 0x04, 0x00 };
        bytes.AddRange(BitConverter.GetBytes((ushort)(name.Length + 1)));
        bytes.AddRange(name);
        bytes.Add(0);
        return bytes.ToArray();
    }
}
