using hds;
namespace hds.Tests;

public class ZeroFilledCostTests
{
    // Usable audit rows whose stored record ends before Ability/AbilityInnerStrengthCost (docs/ABILITY-ZERO-FILLED-COSTS.md).
    public static readonly ushort[] UsableRows =
    {
        9, 14, 15, 16, 17, 44, 101, 129, 132, 133, 142, 147, 156, 158, 186, 207, 208, 276, 277, 297, 363, 507, 512, 547,
        872, 969, 1008, 1022, 1023, 1024, 1025, 1111, 1112, 1114, 1137, 1180, 1181, 1182
    };

    [Fact]
    public void EveryUsableRowWithoutAStoredCostCostsNothing()
    {
        foreach (ushort id in UsableRows)
        {
            var entry = AbilityCatalog.Find(id);
            Assert.NotNull(entry);
            Assert.False(entry!.Has("Ability/AbilityInnerStrengthCost"));
            Assert.False(AbilityCosts.Retail.ContainsKey(id));
            Assert.True(AbilityCosts.ZeroFilled(id));
            Assert.Equal(0, AbilityCosts.Cost(id));
        }
    }

    [Theory]
    [InlineData((ushort)38, 14)]   // stored
    [InlineData((ushort)504, 45)]  // stored
    [InlineData((ushort)333, 24)]  // retail measurement wins over the stored 25
    public void StoredAndMeasuredCostsAreUnchanged(ushort id, int cost)
    {
        Assert.False(AbilityCosts.ZeroFilled(id));
        Assert.Equal(cost, AbilityCosts.Cost(id));
    }

    [Fact]
    public void OnlyAnIdWithNoTemplateKeepsTheFlatFallback()
    {
        ushort unknown = Enumerable.Range(1, 4095).Select(i => (ushort)i).First(i => AbilityCatalog.Find(i) == null);
        Assert.False(AbilityCosts.ZeroFilled(unknown));
        Assert.Equal(AbilityCosts.Default, AbilityCosts.Cost(unknown));
    }

    [Fact]
    public void NativeModeLoadsItsRowsWithinMemoryAndCastsNoStoredCost()
    {
        var plan = NativeQa.NativeQaModes.RequireKnown("ability-parity-zero-filled-costs").Plan;
        foreach (ushort id in new ushort[] { 156, 207 })
        {
            Assert.Contains(id, plan.Abilities);
            Assert.Equal(0, AbilityCosts.Cost(id));
        }
        foreach (ushort id in plan.Abilities)
            Assert.All(AbilityPrerequisites.Current.Closure(id).Keys, required => Assert.Contains(required, plan.Abilities));
        Assert.True(plan.Abilities.Sum(AbilityMemory.Cost) <= AbilityMemory.ForLevel(19));
    }
}
