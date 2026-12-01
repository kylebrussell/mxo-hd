namespace HeadlessClient;
public static partial class Scenarios
{
    // A property, not a field: the scenario list in Scenarios.cs reads it before this file's static initialisers run.
    private static IReadOnlyDictionary<string, string> NpcRegenEnvironment =>
        StillNpcs.Concat(new Dictionary<string, string> { ["MXO_NPC_REGEN"] = "1" }).ToDictionary(p => p.Key, p => p.Value);

    /// <summary>
    /// research/combat/npc-regen-rates.json: a wounded retail NPC heals about once a second, 0.5% of MaxHealth out of a
    /// fight and 0.1% in one, in small steps with the health-only record. WinterFrost has 800: +4 a second, or +0.8.
    /// </summary>
    private static async Task NpcHealthRegen(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(NearNpc("RegenFighter") with { Level = 6, Health = 5000, MaxHealth = 5000 });
        await context.Database.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id={player.CharId}");
        await player.EnterWorldAsync();
        var mob = await player.WaitForViewNamedAsync("WinterFrost");
        player.SendRpc($"81 51 {Le(mob.ViewId)} {mob.SpawnId:x2}");
        player.SendChat("?combatdepth wound 50");
        await player.WaitForTextAsync("HP 400/800");

        // Recently "hit": the fight rate first, then the out-of-fight rate.
        await player.WaitUntilAsync(() => Health(player, mob).Last() >= 420, "Wounded NPC heals out of a fight", TimeSpan.FromSeconds(12));
        List<ushort> healed = Health(player, mob);
        int start = healed.LastIndexOf(400);
        Check.That(start >= 0, "Fixture wound is the health-only record");
        var steps = healed.Skip(start).Zip(healed.Skip(start + 1), (a, b) => b - a).ToList();
        Check.That(steps.All(s => s >= 1 && s <= 5), "Rises come in small steps, never a jump: " + string.Join(",", steps));
        Check.That(steps.First() <= 1, "Fight rate right after the hit (0.8 a second)");
        Check.That(steps.Count(s => s == 4) >= 3, "Out of a fight 0.5% a second: +4 for 800 MaxHealth");
        string log = context.Server.DebugLog();
        Check.That(log.Contains("[MOB-REGEN] WinterFrost 400->401/800 in a fight"), "Logged fight-rate start");
        Check.That(log.Contains("/800 out of a fight"), "Logged out-of-fight rate");

        // A real interlock: the rate drops while the fight lasts and comes back after the withdrawal.
        player.SendRpc($"40 {HandleOf(mob)} 00 6b");
        await WaitForCombatView(player);
        ushort before = Health(player, mob).Last();
        await player.WaitUntilAsync(() => Health(player, mob).Last() < before, "Fight damages the NPC", TimeSpan.FromSeconds(20));
        await player.WaitUntilAsync(() => context.Server.DebugLog().LastIndexOf("in a fight") > context.Server.DebugLog().LastIndexOf("out of a fight"),
            "Regeneration slows in close combat", TimeSpan.FromSeconds(10));
        player.SendRpc("44 00");
        await player.WaitUntilAsync(() => context.Server.DebugLog().Contains("Combat ended: AttackerFled"), "Player withdraws", TimeSpan.FromSeconds(30));
        int fightEnd = context.Server.DebugLog().LastIndexOf("Combat ended: AttackerFled");
        await player.WaitUntilAsync(() => context.Server.DebugLog().LastIndexOf("out of a fight") > fightEnd,
            "Out-of-fight rate resumes after the withdrawal", TimeSpan.FromSeconds(10));
        Check.That(Health(player, mob).Last() > 0, "NPC survived the short fight");
        Check.Equal(0, player.World.Problems.Count, "Regeneration protocol");
    }

    private static List<ushort> Health(HeadlessPlayer player, ViewCreation mob) => ViewUpdateValues(player, mob.ViewId, NpcHealthUpdate);
}
