using System.Linq;
using hds;
using Xunit;

namespace hds.Tests;

/// <summary>
/// Access answers for the level-99 and tool-gated rows (docs/ABILITY-RETIRED-ACCESS.md). These pin the shipped
/// 7.6005 data that makes each template unusable by a retail player, and the one implicit parent path (7 under 15).
/// </summary>
public class RetiredAbilityAccessTests
{
    private const int RetailCap = 50;

    private static AbilityMemory.Row Owned(ushort id, ushort slot, ushort level = 1) =>
        new(slot, slot, AbilityMessages.AbilityGameObject(id), level, loaded: false);

    private static AbilityProgression.LoadoutEntry Request(AbilityMemory.Row row) =>
        new() { Slot = row.Slot, Ability = row.Ability, Level = row.Level };

    [Theory]
    [InlineData(7)]
    [InlineData(13)]
    [InlineData(366)]
    [InlineData(871)]
    [InlineData(947)]
    [InlineData(948)]
    public void StoredLevelNinetyNineRefusesADirectLoadAtEveryRetailLevel(ushort id)
    {
        Assert.Equal(99, AbilityCatalog.Find(id).Number("CharStatsPrerequisite/ReqCharLevel"));
        for (int level = 1; level <= RetailCap; level++)
            Assert.False(AbilityProgression.MeetsCharacterLevel(id, level));

        // Own the template and every stored parent at full training; a level-50 load is still refused.
        var ids = AbilityPrerequisites.Current.Closure(id).Keys.Append(id).Distinct().ToArray();
        var archive = ids.Select((ability, slot) => Owned(ability, (ushort)slot, RetailCap)).ToArray();
        var target = archive.Single(row => row.Ability == id);
        var plan = AbilityMemory.Plan(archive, new[] { Request(target) }, unload: false,
            PlayerProgression.ExperienceForLevel(RetailCap), RetailCap);
        Assert.DoesNotContain(plan.Loaded, row => row.Ability == id);
    }

    [Theory]
    [InlineData(13)]
    [InlineData(366)]
    [InlineData(871)]
    [InlineData(947)]
    [InlineData(948)]
    public void NoShippedTemplateGrantsOrRequiresTheRetiredRow(ushort id)
    {
        foreach (var entry in AbilityCatalog.All.Values)
        {
            Assert.DoesNotContain(id, AbilityProgression.GrantsOf(entry.Id));
            if (entry.Id == id) continue;
            // 872 is 871's internal health-callback child; it is refused as a direct cast and never loads 871.
            Assert.False(AbilityPrerequisites.Current.Closure(entry.Id).ContainsKey(id),
                $"{entry.Id} {entry.Name} requires {id}");
        }
    }

    [Fact]
    public void DetectVulnerabilityLoadsOnlyAsTheOwnedParentOfPreciseBlow()
    {
        const int level = 8;
        Assert.Contains((ushort)7, AbilityPrerequisites.Current.Closure(15).Keys);
        Assert.Empty(AbilityCatalog.Find(7).Modifiers);
        var closure = AbilityPrerequisites.Current.Closure(15);
        var ids = closure.Keys.Append((ushort)15).Distinct().ToArray();
        var archive = ids.Select((ability, slot) => Owned(ability, (ushort)slot,
            (ushort)System.Math.Max(1, closure.GetValueOrDefault(ability)))).ToArray();
        long experience = PlayerProgression.ExperienceForLevel(level);

        var alone = AbilityMemory.Plan(archive, new[] { Request(archive.Single(r => r.Ability == 7)) },
            unload: false, experience, level);
        Assert.DoesNotContain(alone.Loaded, row => row.Ability == 7);

        var withChild = AbilityMemory.Plan(archive, archive.Select(Request).ToArray(), unload: false, experience, level);
        Assert.Null(withChild.Refusal);
        Assert.Contains(withChild.Loaded, row => row.Ability == 7);
        Assert.Contains(withChild.Loaded, row => row.Ability == 15);
    }

    [Theory]
    // rshooks.VendorBuyback full-price list: retired abilities sell back at their whole VendorPrice.
    [InlineData(7, 10000u)]
    [InlineData(13, 612500u)]
    [InlineData(366, 1058000u)]
    [InlineData(871, 450000u)]
    public void RetiredAbilitiesSellBackAtTheirFullVendorPrice(ushort id, uint price)
    {
        Assert.Equal(price, (uint)AbilityCatalog.Find(id).Number("InvItem/VendorPrice"));
        Assert.Equal(price, VendorPricing.GetSellPrice(AbilityMessages.AbilityGameObject(id)));
    }

    [Theory]
    [InlineData(947)]
    [InlineData(948)]
    public void PacketLossHasNoVendorPriceOrRefund(ushort id)
    {
        Assert.False(AbilityCatalog.Find(id).Has("InvItem/VendorPrice"));
    }
}
