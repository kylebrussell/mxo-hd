using hds;
namespace hds.Tests;

/// <summary>Take All's loot lines (docs/LOOT-ANNOUNCEMENTS.md): 81 89 "You received" and 81 8a "would have received".</summary>
public class LootAnnouncementTests
{
    [Fact]
    public void ReceivedMatchesTheRetailRecord()
    {
        // actions_combat_marketplace_abilitychangecoder.log 10:28:50: 0a 81 89 75 d4 01 00 c9 09 00 00, character
        // 0x1d475 receiving item 2505 (Silver Bullet) after Take All.
        Assert.Equal(Convert.FromHexString("818975d40100c9090000"), ServerPackets.BuildLootReceived(0x1d475, 2505));
    }

    [Fact]
    public void NotReceivedMatchesTheRetailRecord()
    {
        // Same capture, 10:40:58: 07 81 8a 38 b6 00 00 00, item 46648 with Team 0 for a row the full bag could not take.
        Assert.Equal(Convert.FromHexString("818a38b6000000"), ServerPackets.BuildLootNotReceived(46648));
    }

    [Fact]
    public void LinesFollowTheRetailOrder()
    {
        // 10:41:33: after the 81 20, the two rows left behind (81 8a) and then the one taken row (81 89).
        var lines = ServerPackets.BuildLootAnnouncements(0x1d475, new uint[] { 2505 }, new uint[] { 47955, 7337 });
        Assert.Equal(new[] { "818a53bb000000", "818aa91c000000", "818975d40100c9090000" },
            lines.Select(Convert.ToHexString).Select(h => h.ToLowerInvariant()).ToArray());
    }

    [Fact]
    public void EveryTakenRowIsAnnouncedOnce()
    {
        var lines = ServerPackets.BuildLootAnnouncements(110, new uint[] { 7332, 7332, 2504 }, Array.Empty<uint>());
        Assert.Equal(3, lines.Count);
        Assert.All(lines, line => Assert.Equal(new byte[] { 0x81, 0x89, 110, 0, 0, 0 }, line.Take(6).ToArray()));
        Assert.Equal(new uint[] { 7332, 7332, 2504 }, lines.Select(l => BitConverter.ToUInt32(l, 6)).ToArray());
        Assert.Empty(ServerPackets.BuildLootAnnouncements(110, Array.Empty<uint>(), Array.Empty<uint>()));
    }

    [Fact]
    public void LoadedItemsStayWithinTheWindowLimit()
    {
        Assert.Equal(8, NpcLootTally.MaxLoadedItems);
        Assert.True(LootGear.IsKnown(45877)); // TrainingMissionTicket, a singleton
        Assert.True(LootGear.IsKnown(2565));  // Revolver0
        Assert.False(LootGear.IsKnown(0xfffffff0));
    }
}
