using System;
using System.Collections;
using hds;
using Xunit;

namespace hds.Tests;

public class ServerSettingsParityTests
{
    private static string Hex(byte[] bytes) => BitConverter.ToString(bytes).Replace("-", " ").ToLowerInvariant();

    [Fact]
    public void BuildServerSettingUInt16_MatchesRetailFixedBinkIDOverrideCapture()
    {
        // Exact retail capture (204 occurrences in packet-research-summary.md:1781):
        // 3a 05 00 1b 00 14 00 "FixedBinkIDOverride\0" 02 00 20 00
        byte[] actual = ServerPackets.BuildServerSettingUInt16("FixedBinkIDOverride", 32);
        Assert.Equal(
            "3a 05 00 1b 00 14 00 46 69 78 65 64 42 69 6e 6b 49 44 4f 76 65 72 72 69 64 65 00 02 00 20 00",
            Hex(actual));
    }

    [Fact]
    public void BuildServerSettingString_MatchesRetailNonEmptyAndEmptyCaptures()
    {
        // Retail WR_RezEvents = "SatiSky" (35 captures, packet-research-summary.md:1785)
        Assert.Equal(
            "3a 05 00 14 00 0d 00 57 52 5f 52 65 7a 45 76 65 6e 74 73 00 08 00 53 61 74 69 53 6b 79 00",
            Hex(ServerPackets.BuildServerSettingString("WR_RezEvents", "SatiSky")));

        // Retail EventSlot2_Effect = "flyman_idle3" (207 captures, packet-research-summary.md:1779)
        Assert.Equal(
            "3a 05 00 19 00 12 00 45 76 65 6e 74 53 6c 6f 74 32 5f 45 66 66 65 63 74 00 0d 00 66 6c 79 6d 61 6e 5f 69 64 6c 65 33 00",
            Hex(ServerPackets.BuildServerSettingString("EventSlot2_Effect", "flyman_idle3")));

        // Retail EventSlot1_Effect = "" (210 captures, packet-research-summary.md:1777): empty Data array (00 00)
        Assert.Equal(
            "3a 05 00 19 00 12 00 45 76 65 6e 74 53 6c 6f 74 31 5f 45 66 66 65 63 74 00 00 00",
            Hex(ServerPackets.BuildServerSettingString("EventSlot1_Effect", "")));
    }

    [Fact]
    public void BuildFlashTraffic_MatchesRetail182CapturePayload()
    {
        // Retail 81 a9 (182 captures, packet-research-summary.md:1769):
        // length includes NUL terminator (0x3f = 63 for 62-char URL + NUL).
        byte[] actual = ServerPackets.BuildFlashTraffic("http://thematrixonline.station.sony.com/processFlashTraffic.vm");
        Assert.Equal(72, actual.Length);
        Assert.Equal(new byte[] { 0x81, 0xa9, 0x00, 0x00, 0x07, 0x00, 0x05, 0x3f, 0x00 }, actual[..9]);
        Assert.Equal((byte)0x00, actual[^1]);
    }

    [Fact]
    public void ApplyEnvironmentEventOverrides_AddsOverwritesAndSupportsEmptyValues()
    {
        var table = new Hashtable { ["weather"] = "bluesky2" };
        WorldConfig.ApplyEnvironmentEventOverrides(table, "WR_RezEvents=SatiSky;EventSlot1_Effect=;weather=Massive;InvalidEntry;=MissingKey");

        Assert.Equal("SatiSky", table["WR_RezEvents"]);
        Assert.Equal("", table["EventSlot1_Effect"]);
        Assert.Equal("Massive", table["weather"]);
        Assert.Equal(3, table.Count);
    }
}
