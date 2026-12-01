using hds;
namespace hds.Tests;

/// <summary>Corpse Take All's cash records (docs/LOOT-INFO.md): 80 e7 +Info then 80 e4 total, source 0x17.</summary>
public class LootInfoSourceTests
{
    [Fact]
    public void CreditedInfoMatchesTheRetailRecords()
    {
        // actions_combat_marketplace_abilitychangecoder.log 10:28:50, Take All of a corpse holding 15,860 Info:
        // 0e 80 e7 f4 3d 00 00 00 00 00 00 17 00 00 00, then 0a 80 e4 7a 8d 78 00 17 00 00 00 (7,900,538).
        var records = ServerPackets.BuildCorpseInfo(15860, 7900538);
        Assert.Equal("80e47a8d780017000000", Convert.ToHexString(records[1]).ToLowerInvariant());
        Assert.Equal("80e7f43d00000000000017000000", Convert.ToHexString(records[0]).ToLowerInvariant());
        Assert.Equal(2, records.Count);
    }

    [Fact]
    public void NothingCreditedSendsOnlyTheTotal()
    {
        // Vector_abilityloadoutchange.log: a Take All that credited no Info sent 0a 80 e4 d3 0a 34 00 17 00 00 00 alone.
        var records = ServerPackets.BuildCorpseInfo(0, 0x340ad3);
        Assert.Equal("80e4d30a340017000000", Convert.ToHexString(Assert.Single(records)).ToLowerInvariant());
    }

    [Fact]
    public void TheClientWordsSource0x17AsSearchingABody() => Assert.Equal(0x17u, ServerPackets.InfoReasonSearchBody);
}
