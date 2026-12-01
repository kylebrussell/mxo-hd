using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class TeamLifecycleParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, FarX = 17120;
    private const int Y = 495, CsrZ = 2300, BackZ = 2420;
    private const uint Owner = 110;
    private const byte TeamGroup = 3;
    private const byte ChatTeam = 0x15;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";
    private const string Far = "QAFar";

    public override string Name => "team-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        CsrZ,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=0 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={CsrZ},rotation=192 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={BackZ},rotation=0 WHERE handle='{Other}';",
            $"UPDATE characters SET x={FarX},y={Y},z={BackZ},rotation=192 WHERE handle='{Far}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{CsrZ}) with {Friend}, {Other}, and {Far} online nearby.",
            $"Step 1 (4-member team + leader leave -> 75 03 promotion + Team Chat): Submit {{\"actor\":\"{Friend}\",\"action\":\"team-lifecycle\",\"step\":\"invite-csr\"}} -> click Accept and open Team Window. Submit {{\"actor\":\"{Friend}\",\"action\":\"team-lifecycle\",\"step\":\"add-others\"}} -> 4 rows ({Friend} leader at top, CSR, {Other}, {Far}). Submit {{\"actor\":\"{Friend}\",\"action\":\"team-lifecycle\",\"step\":\"leave\"}} -> expect '{Friend} has left the mission team.' AND 'You are now the leader of your mission team.', CSR promoted with Boot/Promote/Disband enabled. Select Team Chat from the chat-channel menu and send plain text 'after-leader-leave', then verify {Other}/{Far} heard it while {Friend} did not (and {Friend} chat returns refused=true).",
            $"Step 2 (New leader boots {Far} on 3->2 + Team Chat): Select {Far} in Team Window -> Boot -> Yes. Expect '{Far} has left the mission team.' and {Far} removed (CSR and {Other} remain). Send plain text 'after-boot-3to2' in Team Chat -> {Other} hears it, {Far} does not (and {Far} chat returns refused=true); submit {Other} chat -> CSR receives it in Team Chat.",
            $"Step 3 (2->1 teammate leave auto-disbands with 77 03): Submit {{\"actor\":\"{Other}\",\"action\":\"team-lifecycle\",\"step\":\"leave\"}} -> expect '{Other} has left the mission team.' AND 'Your mission team has been disbanded!', Team Window closes automatically, and sending plain text 'after-leave-disband' in Team Chat prints 'You are not on a mission team.'.",
            $"Step 4 (2->1 leader boot auto-disbands + Team Window Leave single-line check): Submit {Friend} invite-csr -> Accept -> submit {Friend} promote-csr -> expect 'You are now the leader of your mission team.'. Select {Friend} -> Boot -> Yes -> expect '{Friend} has left the mission team.' AND 'Your mission team has been disbanded!', Team Window closes, and sending plain text 'after-boot-disband' in Team Chat prints 'You are not on a mission team.'. Re-invite via {Friend} invite-csr -> Accept -> click Team Window > Leave > Yes -> expect 'Your mission team has been disbanded!' ONCE (NO second disband line and NO 'You are no longer in a Mission Team.'), Team Window closes, Team Chat via the chat-channel menu prints 'You are not on a mission team.', and {Friend} chat returns refused=true. 0 CRC drops."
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
            await Scenarios.ProveTeamLifecycleParityAsync(probe, friend, other, far);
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
            case "invite-csr":
                actor.SendRpc(BuildTeamInvite("CSR_Tester"));
                await Task.Delay(300);
                return new { actor = actor.Handle, invited = "CSR_Tester" };

            case "add-others":
            {
                if (!helpers.TryGetValue(Other, out var other) || !helpers.TryGetValue(Far, out var far))
                    throw new InvalidOperationException("QAOther and QAFar helpers must be connected.");
                foreach (var joiner in new[] { other, far })
                {
                    int start = joiner.World.RpcSnapshot().Count;
                    actor.SendRpc(BuildTeamInvite(joiner.Handle));
                    await joiner.WaitUntilAsync(() => joiner.World.RpcSnapshot().Skip(start)
                        .Any(r => r.Bytes.Length >= 4 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8f),
                        $"{joiner.Handle} receives team invite", TimeSpan.FromSeconds(8));
                    joiner.SendRpc(BuildInviteAccept(TeamGroup, actor.Handle));
                    await joiner.WaitUntilAsync(() => joiner.World.RpcSnapshot().Skip(start)
                        .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8e),
                        $"{joiner.Handle} joins team", TimeSpan.FromSeconds(8));
                }
                return new { actor = actor.Handle, added = new[] { Other, Far } };
            }

            case "leave":
            {
                int start = actor.World.RpcSnapshot().Count;
                byte[] expected = new byte[] { 0x77, TeamGroup };
                actor.SendRpc("71 03");
                await actor.WaitUntilAsync(() => actor.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= expected.Length && r.Bytes.AsSpan(0, expected.Length).SequenceEqual(expected)),
                    $"{actor.Handle} leaves team (77 03)", TimeSpan.FromSeconds(8));
                return new { actor = actor.Handle, left = true };
            }

            case "promote-csr":
            {
                int start = actor.World.RpcSnapshot().Count;
                byte[] rpc = new byte[] { 0x75, TeamGroup }.Concat(BitConverter.GetBytes(Owner)).ToArray();
                actor.SendRpc(rpc);
                await actor.WaitUntilAsync(() => actor.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= rpc.Length && r.Bytes.AsSpan(0, rpc.Length).SequenceEqual(rpc)),
                    $"{actor.Handle} promotes CSR_Tester", TimeSpan.FromSeconds(8));
                return new { actor = actor.Handle, promoted = "CSR_Tester" };
            }

            case "chat":
            {
                string text = request.TryGetProperty("text", out var t) && !string.IsNullOrEmpty(t.GetString())
                    ? t.GetString()!
                    : $"team-ping-from-{actor.Handle}";
                int start = actor.World.RpcSnapshot().Count;
                actor.SendChat(text, ChatTeam);
                await Task.Delay(500);
                bool refused = actor.World.RpcSnapshot().Skip(start)
                    .Any(r => System.Text.Encoding.ASCII.GetString(r.Bytes).Contains("not on a mission team", StringComparison.OrdinalIgnoreCase));
                return new { actor = actor.Handle, text, refused };
            }

            case "heard":
            {
                string text = request.GetProperty("text").GetString()
                    ?? throw new ArgumentException("heard requires text.");
                int count = actor.World.RpcSnapshot()
                    .Count(r => System.Text.Encoding.ASCII.GetString(r.Bytes).Contains(text, StringComparison.Ordinal));
                return new { actor = actor.Handle, text, heard = count > 0, count };
            }

            default:
                throw new ArgumentException("Use step invite-csr, add-others, leave, promote-csr, chat, or heard.");
        }
    }

    private static byte[] BuildTeamInvite(string inviteeHandle) =>
        new byte[] { 0x6e }.Concat(SocialRequests.BuildGroupInvite(TeamGroup, inviteeHandle, "")).ToArray();

    private static byte[] BuildInviteAccept(byte groupType, string inviterHandle)
    {
        byte[] handle = System.Text.Encoding.ASCII.GetBytes(inviterHandle);
        var bytes = new List<byte> { 0x6f, groupType, 0x08, 0x00, 0, 0, 0, 0 };
        bytes.AddRange(BitConverter.GetBytes((ushort)(handle.Length + 1)));
        bytes.AddRange(handle);
        bytes.Add(0);
        return bytes.ToArray();
    }
}
