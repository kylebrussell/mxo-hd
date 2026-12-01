using hds;
namespace hds.Tests;

/// <summary>Mission completion's cash records (docs/MISSION-INFO.md): 80 e7 +Info then 80 e4 total, source 2.</summary>
public class MissionInfoSourceTests
{
    [Fact]
    public void CreditedInfoMatchesTheRetailRecords()
    {
        // luizoe Recursion.log 19:53:54, mission 1201 completed: ... 0e 80 e7 0c 7b 00 00 00 00 00 00 02 00 00 00
        // (+31,500) then 0a 80 e4 b2 d9 00 00 02 00 00 00 (55,730).
        var records = ServerPackets.BuildInfoCredit(31500, 55730, MissionRuntime.MissionRewardInfoReason);
        Assert.Equal(new[] { "80e70c7b00000000000002000000", "80e4b2d9000002000000" },
            records.Select(r => Convert.ToHexString(r).ToLowerInvariant()).ToArray());
    }

    [Fact]
    public void NothingCreditedSendsOnlyTheTotal()
    {
        // A capped wallet credits nothing: the client gets the total with no "You gained" line.
        var records = ServerPackets.BuildInfoCredit(0, 2147483647, MissionRuntime.MissionRewardInfoReason);
        Assert.Equal("80e4ffffff7f02000000", Convert.ToHexString(Assert.Single(records)).ToLowerInvariant());
    }

    [Fact]
    public void CorpseRecordsAreTheSameShapeWithSource0x17() =>
        Assert.Equal(ServerPackets.BuildInfoCredit(15860, 7900538, 0x17).Select(Convert.ToHexString),
            ServerPackets.BuildCorpseInfo(15860, 7900538).Select(Convert.ToHexString));
}
