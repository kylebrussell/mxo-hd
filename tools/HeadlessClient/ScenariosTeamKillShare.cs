using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// experience.ComputeExperience/ComputeGroupBonus on a real open-world kill: Alice and Bob are a team of two, Alice
    /// kills a level 1 Chopper Runner alone and both receive 0.6 of the kill (the team's 1.2 split two ways) at their own
    /// level. Carol, nearby but not on the team, gets nothing. Then ?progression killshare pays a level 2 kill the same way.
    /// </summary>
    private static async Task TeamKillShare(ScenarioContext context)
    {
        CharacterSeed At(string handle) => OpenWorldFirstLevelFixture.Seed with
        {
            Handle = handle, Level = 2, Experience = 1000, Health = 200, MaxHealth = 200, InnerStrength = 103, MaxInnerStrength = 103
        };
        var players = await context.AddPlayersInWorldAsync(At("Alice"), At("Bob"), At("Carol"));
        HeadlessPlayer alice = players[0], bob = players[1], carol = players[2];

        alice.SendRpc(GroupInvite(Team, "Bob", ""));
        await bob.WaitForRpcAsync("80 8f 0c 00");
        bob.SendRpc(InviteAnswer(Team, 0, "Alice"));
        await alice.WaitForRpcAsync($"70 03 {Le(bob.CharId)} 09 00");

        // The nearest Chopper Runner to the fixture's first spawn. Bob's and Carol's views share Alice's list, so this reads
        // the creations directly rather than the single-player own-life stream.
        var source = OpenWorldFirstLevelFixture.Spawns[0]; ViewCreation? runner = null;
        double From(ViewCreation v) => Math.Abs(BitConverter.ToDouble(v.Attributes["Position"], 0) - source[0]) + Math.Abs(BitConverter.ToDouble(v.Attributes["Position"], 16) - source[2]);
        await alice.WaitUntilAsync(() => (runner = alice.ViewsOfGoid(599).Where(v => v.Name == "Chopper Runner" && v.Attributes.TryGetValue("Position", out var pos) && pos.Length == 24)
            .OrderBy(From).FirstOrDefault()) != null, "ordinary Chopper Runner", TimeSpan.FromSeconds(20));
        byte[] at = runner!.Attributes["Position"];
        var point = OpenWorldFirstLevelFixture.Approach(new[] { BitConverter.ToDouble(at, 0), BitConverter.ToDouble(at, 8), BitConverter.ToDouble(at, 16) });
        await MoveForMissionTest(alice, point.x, point.y, point.z);

        // A level 1 weakling at level 2 is 335 for a solo kill; the pair each get 0.6 of it.
        uint share = KillExperience.ForKill(1, 2, KillExperience.WeaklingMultiplier, 1.2 / 2);
        Check.Equal(200u, share, "Team-of-two share of a level 1 kill at level 2 (335 x 0.6 truncates, as int() does)");
        alice.SendRpc("3d 01"); alice.SendRpc($"40 {Le(runner.ViewId)} {Le((ushort)runner.SpawnId)} 00 00 00 00 00 00 00");
        await alice.WaitForRpcAsync(r => OpenWorldFirstLevelFixture.FightingGain(r.Bytes, share), "Alice's team share", TimeSpan.FromSeconds(120));
        await bob.WaitForRpcAsync(r => OpenWorldFirstLevelFixture.FightingGain(r.Bytes, share), "Bob's team share without a hit", TimeSpan.FromSeconds(10));
        Check.Equal(1000L + share, await context.Database.LongAsync("SELECT exp FROM characters WHERE charId=" + alice.CharId), "Alice's share saved");
        Check.Equal(1000L + share, await context.Database.LongAsync("SELECT exp FROM characters WHERE charId=" + bob.CharId), "Bob's share saved");
        Check.Equal(0, carol.Received("80 e6").Count, "Someone off the team gets nothing for a kill they didn't touch");
        Check.Equal(1000L, await context.Database.LongAsync("SELECT exp FROM characters WHERE charId=" + carol.CharId), "Carol's XP unchanged");

        // The fixture's killshare runs the same path for an equal-level weakling.
        uint fixtureShare = KillExperience.ForKill(2, 2, KillExperience.WeaklingMultiplier, 1.2 / 2);
        alice.SendChat("?progression killshare");
        await alice.WaitForTextAsync($"{alice.CharId}={fixtureShare}");
        await bob.WaitForRpcAsync(r => OpenWorldFirstLevelFixture.FightingGain(r.Bytes, fixtureShare), "Bob's fixture share", TimeSpan.FromSeconds(10));
        Check.Equal(1000L + share + fixtureShare, await context.Database.LongAsync("SELECT exp FROM characters WHERE charId=" + bob.CharId), "Bob's fixture share saved");
        foreach (var p in players) Check.Equal(0, p.World.Problems.Count, "Protocol parser clean");
    }
}
