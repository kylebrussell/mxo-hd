using System.Text.Json;
using hds;

namespace hds.Tests;

/// <summary>The tactic-condition chance comes from research/combat/measure_tactic_conditions.py, not a guess.</summary>
public class TacticConditionOddsTests
{
    [Fact]
    public void TheChanceIsTheMeasuredRetailRate()
    {
        string root = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(root, "research", "combat", "tactic-conditions.json")))
            root = Path.GetDirectoryName(root)!;
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "research", "combat", "tactic-conditions.json")));
        Assert.Equal(doc.RootElement.GetProperty("per_mille").GetDouble(), CombatInterlock.ConditionChancePerMille, 0);
        Assert.True(doc.RootElement.GetProperty("landed_hits").GetInt32() >= 300, "enough retail hits to measure");
    }

    [Fact]
    public void RollConditionFiresAboutOnceInTwoHundredHits()
    {
        var rng = new Random(1);
        int hits = 0;
        for (int i = 0; i < 200_000; i++) if (CombatInterlock.RollCondition(rng)) hits++;
        Assert.InRange(hits, 850, 1150); // 0.5% of 200,000 = 1,000
    }
}
