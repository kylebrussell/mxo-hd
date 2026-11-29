using System;
using System.Collections.Generic;
using System.Linq;
using hds;
using Xunit;

namespace hds.Tests;

public class WhoCommandTests
{
    private static byte[] Hex(string s) => Convert.FromHexString(s.Replace(" ", ""));

    [Fact]
    public void BuildWhoResponseMatchesRetailZeroEntryCapture()
    {
        // Retail ProxyM2_m2_packets_5.log.txt:10338 (after 81 52 filter="ves")
        byte[] actual = ServerPackets.BuildWhoResponse(Array.Empty<WhoEntry>(), false);
        Assert.Equal(Hex("81 53 05 00 00 00 00"), actual);
    }

    [Fact]
    public void BuildWhoResponseMatchesRetailSingleUnaffiliatedCapture()
    {
        // Retail PacketsDoorsAloneInWhiteHalls.log.txt:784
        byte[] actual = ServerPackets.BuildWhoResponse(new[]
        {
            new WhoEntry("RajkoHaxor", "", 426, 50, false)
        }, false);
        byte[] expected = Hex(
            "81 53 05 00 00 01 00 " +
            "00 0b 00 18 00 aa 01 00 00 32 00 " +
            "0b 00 52 61 6a 6b 6f 48 61 78 6f 72 00 " +
            "01 00 00");
        Assert.Equal(expected, actual);
    }

    [Fact]
    public void BuildWhoResponseMatchesRetailTwoEntryMixedCapture()
    {
        // Retail PacketsWhiteHallwaysWarboyTeleportDoors.log.txt:5187
        byte[] actual = ServerPackets.BuildWhoResponse(new[]
        {
            new WhoEntry("RajkoHaxor", "", 426, 50, true),
            new WhoEntry("Warboy", "Opus Neo", 383, 50, true)
        }, false);
        byte[] expected = Hex(
            "81 53 05 00 00 02 00 " +
            "00 16 00 23 00 aa 01 00 00 32 01 " +
            "00 1b 00 24 00 7f 01 00 00 32 01 " +
            "0b 00 52 61 6a 6b 6f 48 61 78 6f 72 00 " +
            "01 00 00 " +
            "07 00 57 61 72 62 6f 79 00 " +
            "09 00 4f 70 75 73 20 4e 65 6f 00");
        Assert.Equal(expected, actual);
    }

    [Fact]
    public void BuildWhoResponseMatchesRetailAffiliatedCapture()
    {
        // Retail ProxyM2_m2_packets_5.log.txt:10373 (after 81 52 filter="rez")
        byte[] actual = ServerPackets.BuildWhoResponse(new[]
        {
            new WhoEntry("reznik", "Somnus Fraternitas - {c:0000FF}CYPH{/c}", 92, 99, true)
        }, false);
        byte[] expected = Hex(
            "81 53 05 00 00 01 00 " +
            "00 0b 00 14 00 5c 00 00 00 63 01 " +
            "07 00 72 65 7a 6e 69 6b 00 " +
            "28 00 53 6f 6d 6e 75 73 20 46 72 61 74 65 72 6e 69 74 61 73 20 2d 20 7b 63 3a 30 30 30 30 46 46 7d 43 59 50 48 7b 2f 63 7d 00");
        Assert.Equal(expected, actual);
    }

    [Fact]
    public void TryParseWhoRequestAcceptsRetailShapesAndRejectsMalformed()
    {
        // Retail empty filter: 81 52 | 04 00 01 00 00
        Assert.True(CommandHandler.TryParseWhoRequest(Hex("04 00 01 00 00"), out string empty));
        Assert.Equal("", empty);

        // Retail "mave" filter: 81 52 | 04 00 05 00 6d 61 76 65 00
        Assert.True(CommandHandler.TryParseWhoRequest(Hex("04 00 05 00 6d 61 76 65 00"), out string mave));
        Assert.Equal("mave", mave);

        // Offset 0 empty form
        Assert.True(CommandHandler.TryParseWhoRequest(Hex("00 00"), out string zeroOff));
        Assert.Equal("", zeroOff);

        // Malformed forms
        Assert.False(CommandHandler.TryParseWhoRequest(null, out _));
        Assert.False(CommandHandler.TryParseWhoRequest(Array.Empty<byte>(), out _));
        Assert.False(CommandHandler.TryParseWhoRequest(Hex("04 00"), out _));
        Assert.False(CommandHandler.TryParseWhoRequest(Hex("04 00 05 00 6d 61"), out _)); // truncated
        Assert.False(CommandHandler.TryParseWhoRequest(Hex("04 00 04 00 6d 61 76 65"), out _)); // missing NUL
        Assert.False(CommandHandler.TryParseWhoRequest(Hex("04 00 05 00 6d 00 76 65 00"), out _)); // embedded NUL
        Assert.False(CommandHandler.TryParseWhoRequest(Hex("04 00 01 00 00 ff"), out _)); // trailing garbage
    }

    [Fact]
    public void FilterAndCapMatchesHandleOrFactionAndEnforcesRetailCapOf25()
    {
        var entries = Enumerable.Range(1, 30)
            .Select(i => new WhoEntry($"Player{i:D2}", i == 17 ? "Opus Neo" : "", (uint)(100 + i), (byte)(10 + i), i % 2 == 0))
            .ToList();

        var all = CommandHandler.FilterAndCap(entries, "", out bool tooManyAll);
        Assert.True(tooManyAll);
        Assert.Equal(ServerPackets.MaxWhoEntries, all.Count);
        Assert.Equal("Player01", all[0].Handle);
        Assert.Equal("Player25", all[24].Handle);

        var exactCap = CommandHandler.FilterAndCap(entries.Take(25), "", out bool tooManyExact);
        Assert.False(tooManyExact);
        Assert.Equal(25, exactCap.Count);

        var byHandle = CommandHandler.FilterAndCap(entries, "player17", out bool tooManyHandle);
        Assert.False(tooManyHandle);
        Assert.Single(byHandle);
        Assert.Equal("Player17", byHandle[0].Handle);

        var byFaction = CommandHandler.FilterAndCap(entries, "opus", out bool tooManyFac);
        Assert.False(tooManyFac);
        Assert.Single(byFaction);
        Assert.Equal("Player17", byFaction[0].Handle);

        var none = CommandHandler.FilterAndCap(entries, "ves", out bool tooManyNone);
        Assert.False(tooManyNone);
        Assert.Empty(none);

        byte[] cappedWire = ServerPackets.BuildWhoResponse(all, tooManyAll);
        Assert.Equal(0x01, cappedWire[4]); // TooMany = 1
        Assert.Equal(25, BitConverter.ToUInt16(cappedWire, 5));
    }
}
