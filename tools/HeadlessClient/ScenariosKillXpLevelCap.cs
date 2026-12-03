using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static IReadOnlyDictionary<string, string> KillXpLevelCapEnvironment => new Dictionary<string, string>(EarnedLaterLevelEnvironment)
    {
        [KillExperience.LevelCapVariable] = "2",
    };

    /// <summary>
    /// The kill-XP safeguard (KillExperience.Bounded, OURS, MXO_KILL_XP_LEVEL_CAP; on by default only with
    /// MXO_ENV=production, so this run sets it to the production 2). The level 79 rank 1 E Pluribus Neo Crusaders by the
    /// home spot are weakened by something unattributed (?weaken: the killer's ledger share is then the whole kill, the
    /// worst case) and a level 10 character lands the blows in real melee rounds: retail's formula pays 358,722,675
    /// (level 50, PR1688); capped it pays exactly what reaches level 12. Then a level 50 friend kills a level 79 rank 1 Lupine
    /// Scrapper nearby
    /// (?killtarget, the real death and KillShares path) with a level 10 teammate standing by: the teammate's team share
    /// is held to level 12 too, the level 50 friend's isn't. An equal-level kill still pays retail's amount.
    /// </summary>
    private static async Task KillXpLevelCap(ScenarioContext context)
    {
        long atTen = PlayerProgression.ExperienceForLevel(10);
        CharacterSeed At(string handle, int level) => new(handle)
        {
            Level = level, Experience = (int)PlayerProgression.ExperienceForLevel(level),
            Health = 30000, MaxHealth = 30000, InnerStrength = 500, MaxInnerStrength = 500,
        };
        var lowbie = await context.AddPlayerAsync(At("Lowbie", 10));
        await lowbie.EnterWorldAsync();

        ViewCreation? boss = null;
        double From(ViewCreation v) => Math.Abs(BitConverter.ToDouble(v.Attributes["Position"], 0) - 17020) + Math.Abs(BitConverter.ToDouble(v.Attributes["Position"], 16) - 2693);
        await lowbie.WaitUntilAsync(() => (boss = lowbie.ViewsOfGoid(599).Where(v => v.Name == "E Pluribus Neo Crusader" && v.Attributes.TryGetValue("Position", out var pos) && pos.Length == 24)
            .OrderBy(From).FirstOrDefault()) != null, "a level 79 E Pluribus Neo Crusader", TimeSpan.FromSeconds(20));
        Check.Equal((byte)1, boss!.Attributes["NPCRank"][0], "The Crusader is a captured rank 1 (boss)");

        uint retail = KillExperience.ForKill(79, 10, KillExperience.BossMultiplier);
        Check.Equal(358_722_675u, retail, "Retail's formula for this kill (PR1688)");
        uint capped = (uint)(PlayerProgression.ExperienceForLevel(12) - atTen);

        byte[] at = boss.Attributes["Position"];
        // The Crusaders stand on open street a few metres from the default spot: one metre short of it is in melee reach.
        await MoveForMissionTest(lowbie, BitConverter.ToDouble(at, 0), BitConverter.ToDouble(at, 8), BitConverter.ToDouble(at, 16) - 100);
        lowbie.SendChat("?weaken 4");
        lowbie.SendRpc("3d 01"); lowbie.SendRpc($"40 {Le(boss.ViewId)} {Le((ushort)boss.SpawnId)} 00 00 00 00 00 00 00");
        var gain = await lowbie.WaitForRpcAsync(r => r.Bytes.Length == 10 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe6, "the boss kill's XP", TimeSpan.FromSeconds(240));
        uint paid = BitConverter.ToUInt32(gain.Bytes, 2);
        Check.Equal(capped, paid, "A level 10 boss kill pays only what reaches level 12, not 358,722,675");
        Check.Equal(atTen + capped, await context.Database.LongAsync("SELECT exp FROM characters WHERE charId=" + lowbie.CharId), "Capped kill saved");
        await lowbie.WaitUntilAsync(() => context.Database.LongAsync("SELECT level FROM characters WHERE charId=" + lowbie.CharId).GetAwaiter().GetResult() == 12,
            "level 12 committed", TimeSpan.FromSeconds(10));
        Check.Equal(12L, await context.Database.LongAsync("SELECT level FROM characters WHERE charId=" + lowbie.CharId), "Level 12, not 50");

        // A level 50 friend kills a level 79 boss for a level 10 teammate (team share through KillShares.Pay).
        var friend = await context.AddPlayerAsync(At("Friend", 50));
        var mate = await context.AddPlayerAsync(At("Mate", 10));
        await friend.EnterWorldAsync();
        await mate.EnterWorldAsync();
        friend.SendRpc(GroupInvite(Team, "Mate", ""));
        await mate.WaitForRpcAsync("80 8f 0c 00");
        mate.SendRpc(InviteAnswer(Team, 0, "Friend"));
        await friend.WaitForRpcAsync($"70 03 {Le(mate.CharId)} 09 00");
        ViewCreation? other = null;
        await friend.WaitUntilAsync(() => (other = friend.ViewsOfGoid(599).Where(v => v.Name == "Lupine Scrapper" && v.Attributes.TryGetValue("Position", out var pos) && pos.Length == 24)
            .OrderBy(From).FirstOrDefault()) != null, "a level 79 Lupine Scrapper", TimeSpan.FromSeconds(20));
        Check.Equal((byte)1, other!.Attributes["NPCRank"][0], "The Lupine Scrapper is a captured rank 1 (boss)");
        uint friendShare = KillExperience.ForKill(79, 50, KillExperience.BossMultiplier, 1.2 / 2);
        Check.That(KillExperience.ForKill(79, 10, KillExperience.BossMultiplier, 1.2 / 2) > capped, "Uncapped, the teammate's share would pass level 12");
        friend.SendChat($"?killtarget {other!.ViewId}");
        await friend.WaitForRpcAsync(r => OpenWorldFirstLevelFixture.FightingGain(r.Bytes, friendShare), "the level 50 friend's uncapped share", TimeSpan.FromSeconds(10));
        await mate.WaitForRpcAsync(r => OpenWorldFirstLevelFixture.FightingGain(r.Bytes, capped), "the teammate's held share", TimeSpan.FromSeconds(10));
        Check.Equal(atTen + capped, await context.Database.LongAsync("SELECT exp FROM characters WHERE charId=" + mate.CharId), "Teammate's capped share saved");

        // Ordinary kills are untouched: an equal-level weakling at level 12 is retail's amount.
        uint ordinary = KillExperience.ForKill(12, 12, KillExperience.WeaklingMultiplier);
        lowbie.SendChat("?progression kill 12 3");
        await lowbie.WaitForTextAsync($"Kill XP for a level 12 weakling at level 12: {ordinary}.");
        foreach (var p in new[] { lowbie, friend, mate }) Check.Equal(0, p.World.Problems.Count, "Protocol parser clean");
    }
}
