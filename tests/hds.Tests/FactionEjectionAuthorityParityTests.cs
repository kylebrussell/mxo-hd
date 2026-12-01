using System;
using hds;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

public sealed class FactionEjectionAuthorityParityTests
{
    [Theory]
    [InlineData((ushort)1, (ushort)2, false, true)]
    [InlineData((ushort)1, (ushort)3, false, true)]
    [InlineData((ushort)1, (ushort)4, false, true)]
    [InlineData((ushort)1, (ushort)5, false, true)]
    [InlineData((ushort)1, (ushort)1, false, false)] // Equal Rank 1 peer cannot be ejected (client.dll 0x620b36c9)
    [InlineData((ushort)1, (ushort)1, true, false)]  // Founding leader crew cannot be ejected
    [InlineData((ushort)1, (ushort)5, true, false)]  // Faction leader crew is always protected from orphaning
    [InlineData((ushort)2, (ushort)5, false, false)] // Non-Rank-1 cannot eject (client.dll 0x620b36d2)
    [InlineData((ushort)3, (ushort)5, false, false)]
    [InlineData((ushort)5, (ushort)5, false, false)]
    public void CanEjectCrew_MatchesClientDllRankAndLeaderRules(
        ushort actorRank, ushort targetRank, bool targetLeadsFaction, bool expected)
    {
        Assert.Equal(expected, FactionRanks.CanEjectCrew(actorRank, targetRank, targetLeadsFaction));
    }

    [Fact]
    public void FactionRemoveFailed_MatchesClientDll74Layout()
    {
        // Stock client.dll 0x62178f61 -> 0x621b9600 reads 74 <crewId u32> <status u32>.
        byte[] packet = SocialPackets.FactionRemoveFailed(9771u, SocialPackets.FactionNotAuthorized);
        Assert.Equal(9, packet.Length);
        Assert.Equal((byte)0x74, packet[0]);
        Assert.Equal(9771u, BitConverter.ToUInt32(packet, 1));
        Assert.Equal(SocialPackets.FactionNotAuthorized, BitConverter.ToUInt32(packet, 5));
    }
}
