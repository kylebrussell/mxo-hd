using System.Text;
using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// Live native check of stock 80 95 mission list refusals (pending team invite 0x0d00003b, not team leader
/// 0x0d000039, dueling 0x0d00003c, busy on mission 0x0d000034, and wrong district 0x0d000035) with one online
/// helper (QAFriend) beside CSR_Tester on verified outdoor Mara Central NAV.
/// </summary>
public sealed class MissionListRefusalsMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const byte TeamGroup = 3;
    private const string Friend = "QAFriend";

    public override string Name => "mission-list-refusals";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17, 45, 1006, 77 },
        CsrX, Z,
        Array.Empty<string>(),
        new[]
        {
            "DELETE FROM char_missions WHERE charId=110 AND missionId<>986",
            "DELETE FROM inventory WHERE charId=110",
            $"UPDATE characters SET level=50,exp={PlayerProgression.ExperienceForLevel(50)},y={Y},rotation=0,alignment=1 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';"
        },
        DevCommands: true,
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Outdoor Mara Central NAV ({CsrX},{Y},{Z}) with {Friend} beside CSR_Tester.",
            $"Step 1 (Dueling 0x0d00003c): While both are solo, target {Friend} and type '/duel', then submit {{\"actor\":\"{Friend}\",\"action\":\"mission-list-refusals\",\"step\":\"accept-duel\"}}. While dueling, open Contacts -> Call Tyndall. Expect: 'You cannot be part of a mission while dueling.' Then type '/duel stop'.",
            $"Step 2 (Pending team invite 0x0d00003b): Submit {{\"actor\":\"{Friend}\",\"action\":\"mission-list-refusals\",\"step\":\"invite-csr\"}}. Without answering the Team Invite popup, open Contacts -> Call Tyndall. Expect: 'You need to respond to existing team invites before searching for other missions.'",
            $"Step 3 (Not team leader 0x0d000039): Click Accept on {Friend}'s Team Invite (CSR is now a non-leader). Call Tyndall. Expect: 'I only talk to the leader.' Then leave the team (Team Window -> Leave).",
            "Step 4 (Busy 0x0d000034): Call Tyndall -> mission list opens normally -> Accept 'Welcome to the Matrix'. While active, call Tyndall (or Agent Gray / Flood). Expect: 'You seem busy. Come back when you're not on another mission.' and Mission Status keeps 'Welcome to the Matrix'. Abort it in Mission Status.",
            "Step 5 (No missions in district 0x0d000035): Type '/stuck' to enter the Loading Area, select any Downtown hardline, then call Tyndall in Downtown. Expect: 'Sorry, I don't have any missions for you in this district.'"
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
        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(
        HeadlessPlayer actor,
        JsonElement request,
        Dictionary<string, HeadlessPlayer> helpers)
    {
        var friend = helpers[Friend];
        string? step = request.GetProperty("step").GetString();
        switch (step)
        {
            case "invite-csr":
            {
                byte[] rpc = new byte[] { 0x6e }.Concat(SocialRequests.BuildGroupInvite(TeamGroup, "CSR_Tester", "")).ToArray();
                friend.SendRpc(rpc);
                await Task.Delay(300);
                return new { actor = Friend, invited = "CSR_Tester" };
            }

            case "accept-duel":
            {
                var csrView = await friend.WaitForViewNamedAsync("CSR_Tester", TimeSpan.FromSeconds(10));
                int start = friend.World.RpcSnapshot().Count;
                byte[] handle = BitConverter.GetBytes((uint)csrView.ViewId | ((uint)csrView.SpawnId << 16));
                byte[] reply = new byte[] { 0x52, handle[0], handle[1], handle[2], handle[3], 0x01, 0x00 };
                friend.SendRpc(reply);
                await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 1 && r.Bytes[0] == 0x55),
                    "Duel started with CSR_Tester", TimeSpan.FromSeconds(8));
                return new { actor = Friend, duelingWith = "CSR_Tester" };
            }

            default:
                throw new ArgumentException("Use step invite-csr or accept-duel.");
        }
    }
}
