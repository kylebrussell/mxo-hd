using System.Text.Json;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>CSR_Tester110 is the teammate: QAFriend leads the team and holds Team Talk Fixture (399915). CSR talks to
/// Team Informant, which completes QAFriend's Talk goal and the mission; the conversation is CSR's own.</summary>
public sealed class TeamHelperTalkMode : NativeQaMode
{
    private const string Holder = "QAFriend", Csr = "CSR_Tester";
    private const int Mission = 399915;
    private const string Title = "Team Talk Fixture", Informant = "Team Informant";

    public override string Name => "team-helper-talk";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, TeamMissionFixture.HolderX, TeamMissionFixture.Z,
        Array.Empty<string>(), Array.Empty<string>(),
        new[] { $"""
            UPDATE characters SET y={TeamMissionFixture.Y},alignment=3,pvpflag=0 WHERE charId=110;
            UPDATE characters SET x={TeamMissionFixture.HelperX},y={TeamMissionFixture.Y},z={TeamMissionFixture.Z},
                alignment=3,pvpflag=0 WHERE handle IN ('{Holder}','QAEnemy');
            UPDATE characters SET x={TeamMissionFixture.HolderX},y={TeamMissionFixture.Y},z={TeamMissionFixture.Z},
                alignment=3,pvpflag=0 WHERE handle='QAOther';
            """ },
        missionFixture: "team-talk.xml",
        environmentOverrides: new() { ["MXO_MOBS"] = "test", ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "QAFriend already holds Team Talk Fixture. Team Informant stands about 1 m east of CSR. Submit {\"actor\":\"QAFriend\",\"action\":\"team-helper-talk\",\"step\":\"invite\"} and accept QAFriend's team invitation. Your Mission HUD shows Team Talk Fixture with 'Talk to Team Informant' and the System line 'Team mission: Team Talk Fixture (held by QAFriend).'",
            "Right-click Team Informant > Talk (80 c7 <view> <spawn> 09 00). Expect his line in your dialog with your own name: 'You're with CSR_Tester's crew? Then listen closely.' DebugLog '[MISSION] Teammate 110 Talk for holder <QAFriend id> goal 1 done=True'. Goal 1 completes on your HUD, then the Mission Completed screen with no payment (80 a2 00, 0 info / 0 XP). QAFriend gets 'CSR_Tester talked to Team Informant for your team.', the receipt and the payment. Before this change the Talk did nothing.",
            "Optional: submit step accept for a second run." });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var server = context.ActualServer ?? throw new InvalidOperationException("Team talk QA requires an isolated server.");
        var db = context.OwnedDatabase ?? throw new InvalidOperationException("Team talk QA requires a disposable database.");

        // Bootstrap proof on a separate pair, the same path the native run uses.
        using (var holder = await HeadlessPlayer.LoginAsync(context.Address, "QAOther", "QAOther"))
        using (var mate = await HeadlessPlayer.LoginAsync(context.Address, "QAEnemy", "QAEnemy"))
        {
            await holder.EnterWorldAsync();
            await mate.EnterWorldAsync();
            await AcceptAsync(holder);
            int mateStart = mate.World.RpcSnapshot().Count;
            await TeamBreadthMode.InviteAsync(holder, mate);
            await TeamHelperMissionFixture.SinceAsync(mate, mateStart, r => TeamHelperMissionFixture.Row(r, 1, 0), "teammate Talk goal row");
            var informant = await mate.WaitForViewNamedAsync(Informant);
            await Task.Delay(TimeSpan.FromSeconds(0.6));
            int talkStart = mate.World.RpcSnapshot().Count;
            mate.SendRpc($"80 c7 {View(informant)} 09 00");
            await holder.WaitForRpcAsync("80 a2 00", TimeSpan.FromSeconds(15));
            var end = await TeamHelperMissionFixture.SinceAsync(mate, talkStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2), "teammate completion");
            Check.Equal((byte)0, end.Bytes[2], "The teammate's HUD shows completion");
            Check.Equal(1L, await db.LongAsync($"SELECT completions FROM char_missions WHERE charId={holder.CharId} AND missionId={Mission}"),
                "The leader receives one receipt");
            Check.Equal(0, holder.World.Problems.Count + mate.World.Problems.Count, "Team talk probe packets decode cleanly");
        }

        Check.Equal(0L, await db.LongAsync("SELECT COUNT(*) FROM char_active_missions WHERE charId=110 AND payload IS NOT NULL"),
            "CSR starts without an own active mission");
        var partner = await HeadlessPlayer.LoginAsync(context.Address, Holder, Holder);
        context.Helpers.Add(Holder, partner);
        await partner.EnterWorldAsync();
        await AcceptAsync(partner);
        await partner.WaitForViewNamedAsync(Informant);
        NativeQaReadiness.RequireNoAmbientAggro(server, partner);
        return Array.Empty<byte>();
    }

    private static async Task AcceptAsync(HeadlessPlayer holder)
    {
        holder.SendRpc("80 94 05 00 03");
        await holder.WaitForTextAsync(Title);
        await holder.WaitForRpcAsync("80 97 05 00");
        holder.SendRpc("80 98 06 00 00 00 01 02 00");
        await holder.WaitForRpcAsync("80 99");
        holder.SendRpc("80 9b 07 00 01");
        await holder.WaitForRpcAsync("80 9c");
    }

    public static async Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Holder) throw new ArgumentException("Select QAFriend for the team talk fixture.");
        switch (request.GetProperty("step").GetString())
        {
            case "invite":
                TeamBreadthMode.SendInvite(actor, Csr);
                return "QAFriend invited CSR_Tester to the mission team.";
            case "accept":
                await AcceptAsync(actor);
                return "QAFriend accepted Team Talk Fixture again.";
            default:
                throw new ArgumentException("Use invite or accept for the team talk fixture.");
        }
    }

    private static string View(ViewCreation view) =>
        $"{WireFormat.ToHex(BitConverter.GetBytes(view.ViewId))} {view.SpawnId:x2} 00";
}
