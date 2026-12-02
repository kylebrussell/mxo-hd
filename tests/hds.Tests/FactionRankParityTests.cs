using System;
using System.Collections.Generic;
using System.Linq;
using hds;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

public class FactionRankParityTests
{
    private static List<ushort> BuildRoster(params (ushort Rank, int Count)[] tiers)
    {
        var list = new List<ushort>();
        foreach (var (rank, count) in tiers)
        {
            for (int i = 0; i < count; i++)
                list.Add(rank);
        }
        return list;
    }

    [Theory]
    [InlineData(2, 2, false)] // counts[2] = 2 <= 2^(2-1)=2 -> illegal
    [InlineData(2, 3, true)]  // counts[2] = 3 > 2 -> legal
    [InlineData(3, 4, false)] // counts[3] = 4 <= 2^(3-1)=4 -> illegal
    [InlineData(3, 5, true)]  // counts[3] = 5 > 4 -> legal
    [InlineData(4, 8, false)] // counts[4] = 8 <= 2^(4-1)=8 -> illegal
    [InlineData(4, 9, true)]  // counts[4] = 9 > 8 -> legal
    public void DemoteRequiresStrictlyMoreThanTwoToTheRankMinusOneCrews(ushort targetRank, int countAtTarget, bool expectedOk)
    {
        // Even when targetRank IS the lowest rank in the faction, client.dll CanDemote (0x620b2160) has no lowestRank exemption.
        var roster = BuildRoster((1, 1), (targetRank, countAtTarget));
        uint status = FactionRanks.Change(1, targetRank, promote: false, roster, out ushort newRank);

        if (expectedOk)
        {
            Assert.Equal(SocialPackets.ResultOk, status);
            Assert.Equal((ushort)(targetRank + 1), newRank);
        }
        else
        {
            Assert.Equal(SocialPackets.FactionIllegalRanks, status);
            Assert.Equal(targetRank, newRank);
        }
    }

    [Theory]
    [InlineData(2, 2, false)] // counts[2] = 2 <= 2, rank 2 < lowestRank(3) -> illegal
    [InlineData(2, 3, true)]  // counts[2] = 3 > 2 -> legal even with rank 3 below
    [InlineData(3, 4, false)] // counts[3] = 4 <= 4, rank 3 < lowestRank(4) -> illegal
    [InlineData(3, 5, true)]  // counts[3] = 5 > 4 -> legal even with rank 4 below
    [InlineData(4, 8, false)] // counts[4] = 8 <= 8, rank 4 < lowestRank(5) -> illegal
    [InlineData(4, 9, true)]  // counts[4] = 9 > 8 -> legal even with rank 5 below
    public void PromoteAboveALowerRankRequiresStrictlyMoreThanTwoToTheRankMinusOneCrews(ushort targetRank, int countAtTarget, bool expectedOk)
    {
        var roster = BuildRoster((1, 1), (targetRank, countAtTarget), ((ushort)(targetRank + 1), 1));
        uint status = FactionRanks.Change(1, targetRank, promote: true, roster, out ushort newRank);

        if (expectedOk)
        {
            Assert.Equal(SocialPackets.ResultOk, status);
            Assert.Equal((ushort)(targetRank - 1), newRank);
        }
        else
        {
            Assert.Equal(SocialPackets.FactionIllegalRanks, status);
            Assert.Equal(targetRank, newRank);
        }
    }

    [Theory]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(5)]
    public void PromoteFromLowestPopulatedRankIsAllowedEvenWithSingleCrew(ushort lowestRank)
    {
        // Matches client.dll ViewFactionMore::CanPromote (0x620b212e): targetRank == lowestRank bypasses count threshold.
        var roster = BuildRoster((1, 1), (lowestRank, 1));
        uint status = FactionRanks.Change(1, lowestRank, promote: true, roster, out ushort newRank);

        Assert.Equal(SocialPackets.ResultOk, status);
        Assert.Equal((ushort)(lowestRank - 1), newRank);
    }

    [Fact]
    public void PromoterNotHigherTakesPrecedenceOverPyramidCheck()
    {
        var roster = BuildRoster((1, 1), (2, 2), (3, 1));

        // Peer Rank 2 trying to promote Rank 2 returns FactionPromoterNotHigher (0x0d000014), not FactionIllegalRanks.
        Assert.Equal(SocialPackets.FactionPromoterNotHigher, FactionRanks.Change(2, 2, promote: true, roster, out ushort r1));
        Assert.Equal((ushort)2, r1);

        // Rank 2 captain CAN promote Rank 3 (lowestRank=3, actorRank 2 < targetRank 3).
        Assert.Equal(SocialPackets.ResultOk, FactionRanks.Change(2, 3, promote: true, roster, out ushort r2));
        Assert.Equal((ushort)2, r2);
    }

    [Fact]
    public void RankFiveCannotBeDemotedEvenAboveThreshold()
    {
        var roster = BuildRoster((1, 1), (5, 17));
        Assert.Equal(SocialPackets.FactionIllegalRanks, FactionRanks.Change(1, 5, promote: false, roster, out ushort unchanged));
        Assert.Equal((ushort)5, unchanged);
    }

    [Fact]
    public void FactionRankWireRecordsMatchClientDllHandlers()
    {
        // 80 81 <crewId u32> <promote u8> <status u32> (FactionManager::OnRankFailed 0x621ba610)
        byte[] failed = SocialPackets.FactionRankFailed(9364u, promote: true, SocialPackets.FactionIllegalRanks);
        Assert.Equal(11, failed.Length);
        Assert.Equal(0x80, failed[0]);
        Assert.Equal(0x81, failed[1]);
        Assert.Equal(9364u, BitConverter.ToUInt32(failed, 2));
        Assert.Equal((byte)1, failed[6]);
        Assert.Equal(0x0d000015u, BitConverter.ToUInt32(failed, 7));

        // 7f <crewId u32> <rank u8> (FactionManager::OnRankChanged 0x621bbab0)
        byte[] changed = SocialPackets.FactionRank(9365u, 3);
        Assert.Equal(6, changed.Length);
        Assert.Equal(0x7f, changed[0]);
        Assert.Equal(9365u, BitConverter.ToUInt32(changed, 1));
        Assert.Equal((byte)3, changed[5]);
    }
}
