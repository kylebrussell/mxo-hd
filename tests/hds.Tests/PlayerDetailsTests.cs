using System;
using System.Collections;
using System.Text;
using hds;
using Xunit;

namespace hds.Tests;

public class PlayerDetailsTests
{
    private static byte[] Hex(string hex) => Convert.FromHexString(hex.Replace(" ", ""));

    private static string ReadSizedAt(byte[] packet, int offset)
    {
        Assert.True(offset >= 29 && offset + 3 <= packet.Length, $"Invalid string offset {offset} for {packet.Length}-byte packet");
        int size = BitConverter.ToUInt16(packet, offset);
        Assert.True(size >= 1 && offset + 2 + size <= packet.Length, $"Invalid sized string length {size} at {offset}");
        Assert.Equal(0, packet[offset + 2 + size - 1]);
        return Encoding.Latin1.GetString(packet, offset + 2, size - 1);
    }

    [Fact]
    public void BuildPlayerDetailsMatchesRetailNanoKShortCrewLongFactionByteForByte()
    {
        // Retail capture mxopackets1_luizoe_old_sniffer_Unknown.log.txt:84237 (NanoK: crew len 20, faction len 34, trait 303).
        byte[] expected = Hex(
            "81 93 83 71 05 00 1d 00 00 00 00 00 25 00 2c 00 2f 01 00 00 01 36 00 4d 00 42 00 00 00 " +
            "06 00 4e 61 6e 6f 4b 00 05 00 4e 61 6e 6f 00 08 00 4b 65 6e 73 68 6f 61 00 " +
            "15 00 48 76 43 46 54 20 4d 61 6e 75 61 27 73 20 4c 65 67 61 63 79 00 " +
            "23 00 45 20 50 6c 75 72 69 62 75 73 20 4e 65 6f 20 2d 20 7b 63 3a 46 46 44 34 32 44 7d 45 50 4e 7b 2f 63 7d 00");

        var data = new Hashtable
        {
            ["charId"] = 0x00057183u,
            ["handle"] = "NanoK",
            ["firstname"] = "Nano",
            ["lastname"] = "Kenshoa",
            ["trait_id"] = 303u,
            ["alignment"] = (ushort)1,
            ["crew_name"] = "HvCFT Manua's Legacy",
            ["faction_name"] = "E Pluribus Neo - {c:FFD42D}EPN{/c}",
            ["conquest_points"] = 66u
        };

        byte[] actual = ServerPackets.BuildPlayerDetails(data);
        Assert.Equal(expected, actual);
    }

    [Fact]
    public void BuildPlayerDetailsHandlesLongCrewShortFactionAndLegacyTrait()
    {
        var data = new Hashtable
        {
            ["charId"] = 222u,
            ["handle"] = "QAOther",
            ["firstname"] = "Cole",
            ["lastname"] = "Mercer",
            ["alignment"] = (ushort)2,
            ["crew_name"] = "QALongCrewNameTest",
            ["faction_name"] = "QAFac",
            ["conquest_points"] = 7u
        };

        byte[] packet = ServerPackets.BuildPlayerDetails(data);
        Assert.Equal(0x81, packet[0]);
        Assert.Equal(0x93, packet[1]);
        Assert.Equal(222u, BitConverter.ToUInt32(packet, 2));
        Assert.Equal(29, BitConverter.ToUInt16(packet, 6));
        Assert.Equal(0u, BitConverter.ToUInt32(packet, 8));
        Assert.Equal(CharacterPersonality.Legacy, BitConverter.ToUInt32(packet, 16));
        Assert.Equal(2, packet[20]);
        Assert.Equal(7u, BitConverter.ToUInt32(packet, 25));

        Assert.Equal("QAOther", ReadSizedAt(packet, BitConverter.ToUInt16(packet, 6)));
        Assert.Equal("Cole", ReadSizedAt(packet, BitConverter.ToUInt16(packet, 12)));
        Assert.Equal("Mercer", ReadSizedAt(packet, BitConverter.ToUInt16(packet, 14)));
        Assert.Equal("QALongCrewNameTest", ReadSizedAt(packet, BitConverter.ToUInt16(packet, 21)));
        Assert.Equal("QAFac", ReadSizedAt(packet, BitConverter.ToUInt16(packet, 23)));
    }

    [Fact]
    public void BuildPlayerDetailsOmitsOffsetsWhenCrewOrFactionAbsent()
    {
        var unaffiliated = new Hashtable
        {
            ["charId"] = 10u,
            ["handle"] = "Solo",
            ["firstname"] = "First",
            ["lastname"] = "Last",
            ["trait_id"] = 308u,
            ["alignment"] = (ushort)0,
            ["conquest_points"] = 0u
        };
        byte[] packet = ServerPackets.BuildPlayerDetails(unaffiliated);
        Assert.Equal(308u, BitConverter.ToUInt32(packet, 16));
        Assert.Equal((ushort)0, BitConverter.ToUInt16(packet, 21));
        Assert.Equal((ushort)0, BitConverter.ToUInt16(packet, 23));

        var crewOnly = new Hashtable(unaffiliated) { ["crew_name"] = "OnlyCrew", ["faction_name"] = "" };
        byte[] crewPacket = ServerPackets.BuildPlayerDetails(crewOnly);
        Assert.Equal("OnlyCrew", ReadSizedAt(crewPacket, BitConverter.ToUInt16(crewPacket, 21)));
        Assert.Equal((ushort)0, BitConverter.ToUInt16(crewPacket, 23));
    }

    [Fact]
    public void BuildPlayerDetailsNotFoundMatchesRetailEmptyLookupCapture()
    {
        // Retail capture mxopackets1_luizoe_old_sniffer_Unknown.log.txt:118775.
        byte[] expected = Hex(
            "81 93 00 00 00 00 1d 00 f6 01 00 0c 00 00 00 00 00 10 00 00 00 00 00 00 00 00 00 00 00 01 00 00");
        Assert.Equal(expected, ServerPackets.BuildPlayerDetailsNotFound(""));

        byte[] named = ServerPackets.BuildPlayerDetailsNotFound("MissingOne");
        Assert.Equal(ServerPackets.PlayerDetailsNotFound, BitConverter.ToUInt32(named, 8));
        Assert.Equal("MissingOne", ReadSizedAt(named, BitConverter.ToUInt16(named, 6)));
    }

    [Fact]
    public void TryParsePlayerDetailsRequestHandlesValidAndMalformedShapes()
    {
        Assert.True(PlayerHandler.TryParsePlayerDetailsRequest(
            Hex("00 00 00 00 08 00 06 00 4e 61 6e 6f 4b 00"), out uint cid1, out string h1));
        Assert.Equal(0u, cid1);
        Assert.Equal("NanoK", h1);

        Assert.True(PlayerHandler.TryParsePlayerDetailsRequest(
            Hex("6e 00 00 00 00 00"), out uint cid2, out string h2));
        Assert.Equal(110u, cid2);
        Assert.Equal("", h2);

        Assert.True(PlayerHandler.TryParsePlayerDetailsRequest(
            Hex("00 00 00 00 08 00 01 00 00"), out uint cid3, out string h3));
        Assert.Equal(0u, cid3);
        Assert.Equal("", h3);

        foreach (string bad in new[]
        {
            "",
            "00 00 00",
            "00 00 00 00 00 00 99",
            "00 00 00 00 09 00 01 00 00",
            "00 00 00 00 08 00 00 00",
            "00 00 00 00 08 00 02 00 41",
            "00 00 00 00 08 00 03 00 41 00 00",
            "00 00 00 00 08 00 01 00 00 99"
        })
        {
            Assert.False(PlayerHandler.TryParsePlayerDetailsRequest(Hex(bad), out _, out _), $"Should reject {bad}");
        }
    }
}
