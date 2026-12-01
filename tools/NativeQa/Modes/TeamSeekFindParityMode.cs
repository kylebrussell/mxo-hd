using System.Text;
using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class TeamSeekFindParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, FarX = 17120;
    private const int Y = 495, CsrZ = 2300, BackZ = 2420;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";
    private const string Far = "QAFar";

    public override string Name => "team-seek-find-parity";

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
            Scenarios.TeamSeekFindSeedSql(Owner, "CSR_Tester", Friend, Other, Far),
            $"UPDATE characters SET x={FriendX},y={Y},z={CsrZ},rotation=192,cash=500 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={BackZ},rotation=0,cash=500 WHERE handle='{Other}';",
            $"UPDATE characters SET x={FarX},y={Y},z={BackZ},rotation=192,cash=500 WHERE handle='{Far}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR (lvl {Scenarios.TeamSeekCsrLevel}, org Zion, faction '{Scenarios.TeamSeekFactionName}') with {Friend} (lvl {Scenarios.TeamSeekFriendLevel}, same faction '{Scenarios.TeamSeekFactionName}'), {Other} (lvl {Scenarios.TeamSeekOtherLevel}, org Machine, unaffiliated), and {Far} (lvl {Scenarios.TeamSeekFarLevel}, org Merovingian, unaffiliated) online nearby.",
            $"Step 1 (Team Window Seek toggle & empty Find): Open Mission Team window -> click Seek ON (expect chat line 'You flag yourself as looking for team.') -> click Seek OFF (expect 'You are no longer flagged as looking for a team.'). Click Find (opens Find Team Members) -> expect 'No matching players could be found!' with an empty list.",
            $"Step 2 (Basic Find lvl+/-5 & Faction badge Image_Faction): Submit {{\"actor\":\"{Friend}\",\"action\":\"team-seek-find\",\"step\":\"helpers-seek-on\"}}. Close and re-open Find (basic lvl {Scenarios.TeamSeekCsrLevel - 5}..{Scenarios.TeamSeekCsrLevel + 5}) -> expect 2 rows: {Other} (lvl {Scenarios.TeamSeekOtherLevel}, NO faction badge icon) and {Friend} (lvl {Scenarios.TeamSeekFriendLevel}, WITH faction badge icon visible), and NOT lvl-{Scenarios.TeamSeekFarLevel} {Far}.",
            $"Step 3 (Advanced Search & Ignore filtering): Click Advanced in Find Team Members -> check My Faction Only and Search -> expect ONLY {Friend} (with faction icon). Open Advanced again -> uncheck My Faction Only, set Min Level 30, Max Level 40, Search -> expect ONLY {Far} (lvl {Scenarios.TeamSeekFarLevel}, no faction icon). Type '/ignore {Other}', then re-open Find (basic 15..25) -> {Other} is hidden (only {Friend} shown). Type '/ignore {Other}' again to un-ignore (7.6005 has no '/unignore'), then re-open Find -> {Other} reappears alongside {Friend}.",
            $"Step 4 (Joining a team auto-removes seeker): Invite {Friend} (select {Friend} in Find Team Members -> Invite, or type '/invite {Friend}'), then submit {{\"actor\":\"{Friend}\",\"action\":\"team-seek-find\",\"step\":\"friend-accept-team\"}} -> Team Window opens with CSR and {Friend}. Now click Find (basic 15..25) -> {Friend} is automatically removed from Find Team Members (only {Other} remains). 0 CRC drops."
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
            await Scenarios.ProveTeamSeekFindParityAsync(probe, friend, other, far);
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
            case "helpers-seek-on":
            {
                helpers[Friend].SendRpc(Scenarios.BuildSeekTeamRpc(false,
                    extraDisciplines: new uint[] { Scenarios.TeamSeekOtherDiscipline },
                    orgs: new byte[] { 1 }));
                helpers[Other].SendRpc(Scenarios.BuildSeekTeamRpc(false, orgs: new byte[] { 2 }));
                helpers[Far].SendRpc(Scenarios.BuildSeekTeamRpc(false, orgs: new byte[] { 3 }));
                await Task.Delay(250);
                return new { seeking = new[] { Friend, Other, Far } };
            }

            case "helpers-seek-off":
            {
                helpers[Friend].SendRpc(Scenarios.BuildSeekTeamRpc(true));
                helpers[Other].SendRpc(Scenarios.BuildSeekTeamRpc(true));
                helpers[Far].SendRpc(Scenarios.BuildSeekTeamRpc(true));
                await Task.Delay(250);
                return new { seeking = Array.Empty<string>() };
            }

            case "other-ignore-csr":
            {
                var other = helpers[Other];
                int start = other.World.RpcSnapshot().Count;
                other.SendRpc(BuildIgnoreRpc(0xe0, "CSR_Tester"));
                await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe1),
                    "QAOther ignores CSR_Tester", TimeSpan.FromSeconds(8));
                return new { actor = Other, ignoring = "CSR_Tester" };
            }

            case "other-unignore-csr":
            {
                var other = helpers[Other];
                int start = other.World.RpcSnapshot().Count;
                other.SendRpc(BuildIgnoreRpc(0xe2, "CSR_Tester"));
                await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe3),
                    "QAOther unignores CSR_Tester", TimeSpan.FromSeconds(8));
                return new { actor = Other, unignored = "CSR_Tester" };
            }

            case "friend-accept-team":
            {
                var friend = helpers[Friend];
                int start = friend.World.RpcSnapshot().Count;
                friend.SendRpc(BuildTeamReplyRpc(0, "CSR_Tester"));
                await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(start)
                    .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8e),
                    "QAFriend joins CSR_Tester team", TimeSpan.FromSeconds(8));
                return new { actor = Friend, joined = "CSR_Tester" };
            }

            default:
                throw new ArgumentException("Use step helpers-seek-on, helpers-seek-off, other-ignore-csr, other-unignore-csr, or friend-accept-team.");
        }
    }

    private static byte[] BuildIgnoreRpc(byte subOpcode, string handle)
    {
        byte[] ascii = Encoding.ASCII.GetBytes(handle);
        var buf = new List<byte> { 0x80, subOpcode, 0x04, 0x00 };
        buf.AddRange(BitConverter.GetBytes((ushort)(ascii.Length + 1)));
        buf.AddRange(ascii);
        buf.Add(0);
        return buf.ToArray();
    }

    private static byte[] BuildTeamReplyRpc(uint status, string inviterHandle)
    {
        byte[] ascii = Encoding.ASCII.GetBytes(inviterHandle);
        var buf = new List<byte> { 0x6f, 3, 0x08, 0x00 };
        buf.AddRange(BitConverter.GetBytes(status));
        buf.AddRange(BitConverter.GetBytes((ushort)(ascii.Length + 1)));
        buf.AddRange(ascii);
        buf.Add(0);
        return buf.ToArray();
    }
}
