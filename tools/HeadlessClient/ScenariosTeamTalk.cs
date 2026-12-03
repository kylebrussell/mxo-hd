namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>A teammate's Talk on the leader's mission NPC completes the leader's Talk goal (the mission belongs to the
    /// team, clientrules.py's MissionTeam.MissionKey); the teammate gets the conversation, the leader a notice and the
    /// completion and payment. An outsider's Talk completes nothing.</summary>
    private static async Task TeamHelperTalk(ScenarioContext context)
    {
        var seed = new CharacterSeed("TalkHolder") { Level = 50, Organization = 3, X = TeamMissionFixture.HolderX, Y = TeamMissionFixture.Y, Z = TeamMissionFixture.Z };
        var players = await context.AddPlayersInWorldAsync(seed, seed with { Handle = "TalkHelper", X = TeamMissionFixture.HelperX },
            seed with { Handle = "TalkOutsider", Z = TeamMissionFixture.Z + 70 });
        var owner = players[0]; var helper = players[1]; var outsider = players[2];
        int ownerStart = owner.World.RpcSnapshot().Count;
        owner.SendRpc("80 94 05 00 03");
        await owner.WaitForTextAsync("Team Talk Fixture");
        await owner.WaitForRpcAsync("80 97 05 00");
        owner.SendRpc("80 98 06 00 00 00 01 02 00");
        await owner.WaitForRpcAsync("80 99");
        owner.SendRpc("80 9b 07 00 01");
        await owner.WaitForRpcAsync("80 9c");

        int helperStart = helper.World.RpcSnapshot().Count;
        owner.SendRpc(GroupInvite(Team, helper.Handle, "")); await helper.WaitForRpcAsync("80 8f 0c 00");
        helper.SendRpc(InviteAnswer(Team, 0, owner.Handle)); await helper.WaitForRpcAsync("80 8e");
        await TeamHelperMissionFixture.SinceAsync(helper, helperStart, r => TeamHelperMissionFixture.Row(r, 1, 0), "teammate sees Talk to Team Informant");

        // An outsider's Talk is not the team's.
        var outsiderView = await outsider.WaitForViewNamedAsync("Team Informant");
        outsider.SendRpc($"80 c7 {MissionNpcId(outsiderView)} 09 00");
        await Task.Delay(TimeSpan.FromSeconds(1.5));
        Check.Equal(0, TeamHelperMissionFixture.Count(owner, ownerStart, r => TeamHelperMissionFixture.Row(r, 1, 1)), "An outsider's Talk completes nothing");

        var informant = await helper.WaitForViewNamedAsync("Team Informant");
        await Task.Delay(TimeSpan.FromSeconds(0.6));
        int talkStart = helper.World.RpcSnapshot().Count;
        helper.SendRpc($"80 c7 {MissionNpcId(informant)} 09 00");
        await TeamHelperMissionFixture.SinceAsync(helper, talkStart, r => Contains(r.Bytes, "You're with TalkHelper's crew? Then listen closely."),
            "the teammate hears the informant, with their own name");
        await TeamHelperMissionFixture.SinceAsync(owner, ownerStart, r => TeamHelperMissionFixture.Row(r, 1, 1), "holder goal 1 done");
        await owner.WaitForTextAsync("TalkHelper talked to Team Informant for your team.");
        await TeamHelperMissionFixture.SinceAsync(owner, ownerStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2) && r.Bytes[2] == 0, "holder completion");
        var helperEnd = await TeamHelperMissionFixture.SinceAsync(helper, talkStart, r => TeamHelperMissionFixture.Is(r, 0x80, 0xa2), "teammate completion");
        Check.Equal((byte)0, helperEnd.Bytes[2], "The teammate sees completion");
        Check.Equal(1L, await context.Database.LongAsync($"SELECT COUNT(*) FROM char_missions WHERE charId={owner.CharId} AND missionId=399915"), "One receipt, the leader's");
        Check.Equal(0L, await context.Database.LongAsync($"SELECT COUNT(*) FROM char_missions WHERE charId IN ({helper.CharId},{outsider.CharId}) AND missionId=399915"), "No helper or outsider receipt");
        Check.Equal(0, owner.World.Problems.Count + helper.World.Problems.Count + outsider.World.Problems.Count, "Clean records");
    }
}
