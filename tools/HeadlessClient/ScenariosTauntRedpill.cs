using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// Taunt (647) next to PvP-hostile players: tempmods.py TauntAggro's human branch sends the caster "Redpills are immune
    /// to taunt!" (0x600000f5) and each hostile player inside the 4 m radius "%2s taunts you." (0xc6001950). Players outside
    /// the radius or on the caster's side get nothing.
    /// </summary>
    private static async Task TauntRedpillLines(ScenarioContext context)
    {
        int memory = TauntRedpillFixture.Abilities.Sum(AbilityMemory.Cost);
        Check.That(memory <= AbilityMemory.ForLevel(TauntRedpillFixture.Level), $"Taunt profile fits memory ({memory})");
        CharacterSeed Seed(string handle, int org, double x) => new(handle)
        {
            X = x, Z = PvpOpponentsFixture.Z, Level = TauntRedpillFixture.Level, Organization = org,
            Experience = (int)PlayerProgression.ExperienceForLevel(TauntRedpillFixture.Level), Health = 5000, MaxHealth = 5000
        };
        var caster = await context.AddPlayerAsync(Seed("Taunter", 1, PvpOpponentsFixture.X) with
        {
            InnerStrength = 500, MaxInnerStrength = 500,
            OwnedLoadedAbilities = TauntRedpillFixture.Abilities.Select(a => (a, (ushort)TauntRedpillFixture.Level)).ToArray()
        });
        var near = await context.AddPlayerAsync(Seed("NearFoe", 2, PvpOpponentsFixture.X + 200));
        var far = await context.AddPlayerAsync(Seed("FarFoe", 2, PvpOpponentsFixture.X + 600));
        var ally = await context.AddPlayerAsync(Seed("Ally", 1, PvpOpponentsFixture.X - 200));
        foreach (var p in new[] { caster, near, far, ally }) await PvpOpponentsFixture.EnterAsync(p);
        await caster.WaitForViewNamedAsync(near.Handle);
        await caster.WaitForViewNamedAsync(far.Handle);

        caster.SkipReceived();
        Cast(caster, TauntRedpillFixture.Taunt);
        await caster.WaitForRpcAsync(r => TauntRedpillFixture.IsLine(r, TauntRedpillFixture.CasterLine, caster.Handle, near.Handle),
            "Caster: 'Redpills are immune to taunt!' (81 67 0x600000f5, 647)");
        await near.WaitForRpcAsync(r => TauntRedpillFixture.IsLine(r, TauntRedpillFixture.TargetLine, caster.Handle, near.Handle),
            "Hostile player in 4 m: 'Taunter taunts you.' (81 67 0xc6001950, 647)");
        caster.SendRpc("81 48");
        await caster.WaitForRpcAsync("81 49");
        Check.Equal(1, caster.World.RpcSnapshot().Count(r => TauntRedpillFixture.IsLine(r, TauntRedpillFixture.CasterLine, caster.Handle, near.Handle)),
            "One caster line per hostile player in the radius");
        Check.That(!caster.World.RpcSnapshot().Any(r => r.Bytes.Length > 10 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x67 &&
            BitConverter.ToUInt32(r.Bytes, 6) == TauntRedpillFixture.CasterLine &&
            (System.Text.Encoding.ASCII.GetString(r.Bytes).Contains("FarFoe\0") || System.Text.Encoding.ASCII.GetString(r.Bytes).Contains("Ally\0"))),
            "No line for a hostile player beyond 4 m or a same-side player");
        foreach (var other in new[] { far, ally })
        {
            other.SendRpc("81 48");
            await other.WaitForRpcAsync("81 49");
            Check.That(!other.World.RpcSnapshot().Any(r => r.Bytes.Length > 10 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x67 &&
                BitConverter.ToUInt32(r.Bytes, 6) == TauntRedpillFixture.TargetLine), $"{other.Handle} is not taunted");
        }
        Check.Equal(0, caster.World.Problems.Count + near.World.Problems.Count, "Taunt line protocol");
        Console.WriteLine("TAUNT REDPILL LINES PASS: 0x600000f5 to the caster, 0xc6001950 to the hostile player in 4 m only.");
    }
}
