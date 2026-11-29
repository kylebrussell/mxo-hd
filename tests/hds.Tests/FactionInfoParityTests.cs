using System;
using System.Collections.Generic;
using System.Text;
using hds;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

public class FactionInfoParityTests
{
    [Fact]
    public void ResolveAlignmentPrefersLeadingRank1CrewOrgAndFallsBackSafely()
    {
        var meroCrews = new List<Crew>
        {
            new Crew { crewId = 10, factionRank = 2, org = 1 },
            new Crew { crewId = 11, factionRank = 1, org = 3 }
        };
        Assert.Equal((ushort)3, Faction.ResolveAlignment(meroCrews));

        var machineCrews = new List<Crew>
        {
            new Crew { crewId = 20, factionRank = 1, org = 2 }
        };
        Assert.Equal((ushort)2, Faction.ResolveAlignment(machineCrews));

        var fallbackCrews = new List<Crew>
        {
            new Crew { crewId = 30, factionRank = 1, org = 0 },
            new Crew { crewId = 31, factionRank = 2, org = 2 }
        };
        Assert.Equal((ushort)2, Faction.ResolveAlignment(fallbackCrews));

        Assert.Equal(ServerPackets.FactionAlignmentDefault, Faction.ResolveAlignment(new List<Crew>()));
        Assert.Equal(ServerPackets.FactionAlignmentDefault, Faction.ResolveAlignment(null));
    }

    [Fact]
    public void BuildFactionInfoPacketEncodesMachineAndMerovingianAlignment()
    {
        byte[] machine = ServerPackets.BuildFactionInfoPacket(101, 500, 2, "MachineFac", 101, 1500);
        Assert.Equal((byte)0x7c, machine[0]);
        Assert.Equal((byte)2, machine[17]);

        byte[] mero = ServerPackets.BuildFactionInfoPacket(102, 501, 3, "MeroFac", 102, 2500);
        Assert.Equal((byte)0x7c, mero[0]);
        Assert.Equal((byte)3, mero[17]);
    }

    [Fact]
    public void BuildFactionCrewsPacketEncodesPerCrewLiveMasterOnlineFlag()
    {
        var faction = new Faction
        {
            factionId = 700,
            name = "LiveStatusFac",
            alignment = 3,
            crews = new List<Crew>
            {
                new Crew { crewId = 701, crewName = "LeadCrew", masterPlayerCharId = 110, characterMasterName = "CSR_Tester", masterIsOnline = 1, factionRank = 1, org = 3 },
                new Crew { crewId = 702, crewName = "OffCrew", masterPlayerCharId = 111, characterMasterName = "OfflineCap", masterIsOnline = 0, factionRank = 2, org = 3 }
            }
        };

        byte[] pkt = ServerPackets.BuildFactionCrewsPacket(110, faction);
        // Header is 17 bytes (7c + charId(4) + facId(4) + mode2(6) + len(2)), then 81 bytes per crew.
        // Inside each 81-byte crew record: crewId(4) + crewName(39) + masterCharId(4) + masterName(32) + masterOnline(1) + rank(1)
        Assert.Equal(17 + 2 * 81, pkt.Length);
        Assert.Equal((byte)1, pkt[17 + 79]);
        Assert.Equal((byte)1, pkt[17 + 80]);
        Assert.Equal((byte)0, pkt[17 + 81 + 79]);
        Assert.Equal((byte)2, pkt[17 + 81 + 80]);
    }

    [Fact]
    public void BuildFactionNamePacketWrites80F5IdAndFixedName()
    {
        byte[] pkt = ServerPackets.BuildFactionNamePacket(9241, "QAMeroFaction");
        Assert.Equal((byte)0x80, pkt[0]);
        Assert.Equal((byte)0xf5, pkt[1]);
        Assert.Equal(9241u, BitConverter.ToUInt32(pkt, 2));
        string decoded = Encoding.ASCII.GetString(pkt, 6, pkt.Length - 6).TrimEnd('\0');
        Assert.Equal("QAMeroFaction", decoded);
    }
}
