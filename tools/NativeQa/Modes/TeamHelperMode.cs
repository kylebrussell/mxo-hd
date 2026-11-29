using System.Text.Json;
using HeadlessClient;
using hds;

namespace NativeQa.Modes;

/// <summary>CSR_Tester110 is the teammate: QAFriend leads the team and holds Team Helper Fixture. CSR sees the
/// leader's mission on its own HUD, gets the dossier from Team Courier for QAFriend, and watches QAFriend deliver it.</summary>
public sealed class TeamHelperMode : NativeQaMode
{
    private const string Holder = "QAFriend", Csr = "CSR_Tester";
    private const int Dossier = TeamHelperMissionFixture.Dossier, Mission = TeamHelperMissionFixture.Mission;

    public override string Name => "team-helper";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, TeamMissionFixture.HolderX, TeamMissionFixture.Z,
        new[] { $"DELETE FROM inventory WHERE goid={Dossier} AND charId IN (SELECT charId FROM characters WHERE charId=110 OR handle IN ('{Holder}','QAOther','QAEnemy'))" },
        Array.Empty<string>(),
        new[] { $"""
            UPDATE characters SET y={TeamMissionFixture.Y},alignment=3,pvpflag=0 WHERE charId=110;
            UPDATE characters SET x={TeamMissionFixture.HelperX},y={TeamMissionFixture.Y},z={TeamMissionFixture.Z},
                alignment=3,pvpflag=0 WHERE handle IN ('{Holder}','QAEnemy');
            UPDATE characters SET x={TeamMissionFixture.HolderX},y={TeamMissionFixture.Y},z={TeamMissionFixture.Z},
                alignment=3,pvpflag=0 WHERE handle='QAOther';
            """ },
        missionFixture: "team-helper.xml",
        environmentOverrides: new() { ["MXO_MOBS"] = "test", ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "QAFriend already holds Team Helper Fixture. Submit team-helper invite and accept QAFriend's team invitation. Your Mission HUD shows Team Helper Fixture with 'Get the dossier from Team Courier'.",
            "Right-click Team Courier > Get. Goal 1 completes on your HUD, 'Give the dossier to Team Receiver' appears, and chat says the dossier went to QAFriend's backpack. Your bag is unchanged.",
            "Submit team-helper give. QAFriend delivers the dossier; your HUD shows the mission completed with no payment.",
            "Submit team-helper accept. The mission returns to your HUD. Mission > Mission Status > Abort asks to leave your team; Yes clears your HUD and takes you off the team." });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var server = context.ActualServer ?? throw new InvalidOperationException("Team helper QA requires an isolated server.");
        var db = context.OwnedDatabase ?? throw new InvalidOperationException("Team helper QA requires a disposable database.");

        // Bootstrap proof on a separate pair, the same requests the native run uses.
        using (var holder = await HeadlessPlayer.LoginAsync(context.Address, "QAOther", "QAOther"))
        using (var mate = await HeadlessPlayer.LoginAsync(context.Address, "QAEnemy", "QAEnemy"))
        {
            await holder.EnterWorldAsync();
            await mate.EnterWorldAsync();
            await TeamHelperMissionFixture.AcceptAsync(holder);
            var receiver = await holder.WaitForViewNamedAsync(TeamHelperMissionFixture.Receiver);
            int mateStart = mate.World.RpcSnapshot().Count;
            await TeamBreadthMode.InviteAsync(holder, mate);
            await TeamHelperMissionFixture.SinceAsync(mate, mateStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0x9c), "teammate 809c");
            await TeamHelperMissionFixture.SinceAsync(mate, mateStart, r => TeamHelperMissionFixture.Row(r, 1, 0), "teammate goal 1 row");
            var courier = await mate.WaitForViewNamedAsync(TeamHelperMissionFixture.Courier);
            await Task.Delay(TimeSpan.FromSeconds(0.6));
            int getStart = mate.World.RpcSnapshot().Count;
            mate.SendRpc($"80 c7 {View(courier)} 0d 00");
            await holder.WaitForRpcAsync("80 a0 01 06 00 01");
            await TeamHelperMissionFixture.SinceAsync(mate, getStart, r => TeamHelperMissionFixture.Row(r, 1, 1), "teammate goal 1 done");
            await TeamHelperMissionFixture.SinceAsync(mate, getStart, r => TeamHelperMissionFixture.Row(r, 2, 0), "teammate goal 2 row");
            Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={holder.CharId} AND goid={Dossier}"),
                "The teammate's Get gives the leader the dossier");
            Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={mate.CharId} AND goid={Dossier}"),
                "The teammate's bag is unchanged");
            int giveStart = mate.World.RpcSnapshot().Count;
            holder.SendRpc($"80 c7 {View(receiver)} 0e 00");
            await holder.WaitForRpcAsync("80 a2 00");
            var end = await TeamHelperMissionFixture.SinceAsync(mate, giveStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2), "teammate completion");
            Check.Equal((byte)0, end.Bytes[2], "The teammate's HUD shows completion");
            Check.Equal(1L, await db.LongAsync($"SELECT completions FROM char_missions WHERE charId={holder.CharId} AND missionId={Mission}"),
                "The leader receives one receipt");
            Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM char_missions WHERE charId={mate.CharId} AND missionId={Mission}"),
                "The teammate receives no receipt");
            Check.Equal(0, holder.World.Problems.Count + mate.World.Problems.Count, "Team helper probe packets decode cleanly");
        }

        Check.Equal(0L, await db.LongAsync("SELECT COUNT(*) FROM char_active_missions WHERE charId=110 AND payload IS NOT NULL"),
            "CSR starts without an own active mission");
        var partner = await HeadlessPlayer.LoginAsync(context.Address, Holder, Holder);
        context.Helpers.Add(Holder, partner);
        await partner.EnterWorldAsync();
        await TeamHelperMissionFixture.AcceptAsync(partner);
        await partner.WaitForViewNamedAsync(TeamHelperMissionFixture.Courier);
        await partner.WaitForViewNamedAsync(TeamHelperMissionFixture.Receiver);
        NativeQaReadiness.RequireNoAmbientAggro(server, partner);
        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Holder) throw new ArgumentException("Select QAFriend for the team helper fixture.");
        switch (request.GetProperty("step").GetString())
        {
            case "invite":
                TeamBreadthMode.SendInvite(actor, Csr);
                return "QAFriend invited CSR_Tester to the mission team.";
            case "give":
            {
                var receiver = await actor.WaitForViewNamedAsync(TeamHelperMissionFixture.Receiver);
                int start = actor.World.RpcSnapshot().Count;
                actor.SendRpc($"80 c7 {View(receiver)} 0e 00");
                await TeamHelperMissionFixture.SinceAsync(actor, start, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2) && r.Bytes[2] == 0,
                    "QAFriend's mission completion", TimeSpan.FromSeconds(20));
                return "QAFriend gave the dossier to Team Receiver and completed Team Helper Fixture.";
            }
            case "accept":
                await TeamHelperMissionFixture.AcceptAsync(actor);
                return "QAFriend accepted Team Helper Fixture again.";
            default:
                throw new ArgumentException("Use invite, give or accept for the team helper fixture.");
        }
    }

    private static string View(ViewCreation view) =>
        $"{WireFormat.ToHex(BitConverter.GetBytes(view.ViewId))} {view.SpawnId:x2} 00";
}
