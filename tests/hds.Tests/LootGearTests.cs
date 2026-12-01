using hds;
namespace hds.Tests;

public class LootGearTests
{
    [Theory]
    // Retail loot rows: 0x14 0x18 0x24 0x28 0x34 0x38 0x44 (client getInstDataFromPurity/Stability bit positions).
    [InlineData(0x14, 1, 1)] [InlineData(0x18, 2, 1)] [InlineData(0x24, 1, 2)] [InlineData(0x28, 2, 2)]
    [InlineData(0x34, 1, 3)] [InlineData(0x38, 2, 3)] [InlineData(0x44, 1, 4)] [InlineData(0x0c, 3, 0)]
    public void InstanceByteHoldsPurityAndStabilityWhereTheClientReadsThem(int instance, int purity, int stability)
    {
        Assert.Equal(purity, LootGear.Purity((byte)instance));
        Assert.Equal(stability, LootGear.Stability((byte)instance));
        if (stability > 0) Assert.Equal((byte)instance, LootGear.Instance(purity, stability));
    }

    [Fact]
    public void RolledQualityMatchesTheFittedRetailWeights()
    {
        var random = new Random(3);
        var rolls = Enumerable.Range(0, 20000).Select(_ => LootGear.RollQuality(random)).ToList();
        Assert.All(rolls, b => Assert.True(LootGear.Purity(b) is 1 or 2 && LootGear.Stability(b) is >= 1 and <= 4));
        Assert.InRange(rolls.Count(b => LootGear.Purity(b) == 2) / 20000.0, 0.53, 0.57);
        Assert.InRange(rolls.Count(b => LootGear.Stability(b) == 1) / 20000.0, 0.38, 0.42);
        Assert.InRange(rolls.Count(b => LootGear.Stability(b) == 4) / 20000.0, 0.04, 0.06);
    }

    [Fact]
    public void WeaponPoolFollowsTheLevelBandOfTheBaseSeries()
    {
        Assert.Contains(LootGear.WeaponPool(1), w => w.Name == "Revolver0");
        Assert.All(LootGear.WeaponPool(1), w => Assert.True(w.ReqLevel <= 1));
        var high = LootGear.WeaponPool(79);
        Assert.Contains(high, w => w.Name == "SemiAutoPistol10");
        Assert.All(high, w => Assert.InRange(w.ReqLevel, high.Max(x => x.ReqLevel) - 10, 79));
        Assert.DoesNotContain(LootGear.Weapons, w => w.Name.Contains('_') || w.Name.StartsWith("PartyGrrl"));
    }

    [Fact]
    public void PoolsComeFromTheShippedDataAndFragmentsFollowTheLevelBand()
    {
        Assert.True(LootGear.Clothing.Count > 1000);
        Assert.True(LootGear.Tools.Count > 500);
        Assert.Equal("VariableFrag_R01", LootGear.NameOf(LootGear.Fragment(1)));
        Assert.Equal("VariableFrag_R06", LootGear.NameOf(LootGear.Fragment(50)));
    }

    [Fact]
    public void AllFamiliesTogetherReproduceRetailsShares()
    {
        var tally = NpcLootTally.Roll(20000, 30, new Random(5));
        double Share(string family) => tally.Families.GetValueOrDefault(family) / 20000.0;
        Assert.InRange(Share("code bit"), 0.45, 0.49);
        Assert.InRange(Share("weapon"), 0.14, 0.18);
        Assert.InRange(Share("clothing"), 0.13, 0.17);
        Assert.InRange(Share("tool"), 0.04, 0.06);
        Assert.InRange(Share("fragment"), 0.03, 0.05);
        Assert.InRange(tally.Empty / 20000.0, 0.24, 0.30);       // retail 20%
        Assert.InRange(tally.Items / 20000.0, 0.98, 1.12);       // retail 1.07
        Assert.All(tally.Gear, g => Assert.NotEqual((byte)0, g.Instance));
    }

    [Fact]
    public void TakenEntryRepeatsThePresentedRowsInstanceData()
    {
        // Client 621cd6d0 removes a loot row only when goid and instance data both match the 81 20 entry.
        Assert.Equal(new byte[] { 0, 0, 0, 0x34 }, NpcLoot.TakenData(0x34));
        Assert.Equal(new byte[] { 0, 0, 0, 0 }, NpcLoot.TakenData(0));
        var accepted = ServerPackets.BuildLootAccepted(new[] { (NpcLoot.TakenData(0x28), 7880u) });
        Assert.Equal("00000028C81E0000", Convert.ToHexString(accepted, accepted.Length - 8, 8));
    }

    [Fact]
    public void CorpseKeepsEachItemsInstanceByteThroughRemoval()
    {
        var mob = new Mob();
        var corpse = new NpcLootCache.Corpse(mob, 10, 0, new uint[] { 7332, 7880, 905 }, new byte[] { 0, 0x44, 0x18 });
        Assert.Equal(new byte[] { 0, 0x44, 0x18 }, corpse.Instances);
        corpse.RemoveItemAt(0);
        Assert.Equal((byte)0x44, corpse.InstanceAt(0));
        Assert.Equal((byte)0x18, corpse.InstanceAt(1));
        var plain = new NpcLootCache.Corpse(mob, 10, 0, new uint[] { 7332, 2399 });
        Assert.Equal(new byte[] { 0, 0 }, plain.Instances);
    }
}
