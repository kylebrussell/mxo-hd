using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

public class ShoutAndAreaChatTests
{
    private static byte[] Hex(string s) => Convert.FromHexString(s.Replace(" ", ""));

    private static WorldClient MakePlayer(uint charId, string handle, uint districtId, double x, double y, double z, bool onWorld = true, string district = "slums")
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(c, new WorldSendFence());
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setDistrictId(districtId);
        c.playerData.setDistrict(district);
        c.playerData.setOnWorld(onWorld);
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue(handle);
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, y, z));
        c.messageQueue = new MessageQueue();
        c.viewMan = new ViewManager();
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(c, long.MaxValue);
        return c;
    }

    [Fact]
    public void BuildAreaChatMessageMatchesRetailShoutCaptureBytes()
    {
        // Retail PacketsGotIntoHelAgain.log.txt:38466:
        // 2e 10 01 d3 a4 06 00 24 00 00 00 31 00 00 00 <21x 00> 0b 00 "codebulder\0" 16 00 "THIS PARTY IS BALLE'N\0"
        byte[] actual = ServerPackets.BuildAreaChatMessage(0x10, true, 0x0006a4d3, "codebulder", "THIS PARTY IS BALLE'N");
        byte[] expected = Hex(
            "2e 10 01 d3 a4 06 00 24 00 00 00 31 00 00 00 " +
            "00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 " +
            "0b 00 63 6f 64 65 62 75 6c 64 65 72 00 " +
            "16 00 54 48 49 53 20 50 41 52 54 59 20 49 53 20 42 41 4c 4c 45 27 4e 00");
        Assert.Equal(expected, actual);
    }

    [Fact]
    public void TryParseChatReadsBShoutFlagFromRetailRequests()
    {
        // Retail ProxyM2_m2_packets_5.log.txt:12639 (after 0x28): 10 01 08 00 00 00 00 1e 00 "Walrus, We will miss you too!\0"
        byte[] shoutRpc = Hex("10 01 08 00 00 00 00 1e 00 57 61 6c 72 75 73 2c 20 57 65 20 77 69 6c 6c 20 6d 69 73 73 20 79 6f 75 20 74 6f 6f 21 00");
        Assert.True(SocialRequests.TryParseChat(shoutRpc, out var shout));
        Assert.Equal(0x10, shout.Channel);
        Assert.True(shout.IsShout);
        Assert.Equal("Walrus, We will miss you too!", shout.Text);

        byte[] sayRpc = Hex("10 00 08 00 00 00 00 06 00 68 65 6c 6c 6f 00");
        Assert.True(SocialRequests.TryParseChat(sayRpc, out var say));
        Assert.Equal(0x10, say.Channel);
        Assert.False(say.IsShout);
        Assert.Equal("hello", say.Text);
    }

    [Fact]
    public void AreaChatAndShoutRespectDistrictLoadingAreaOnWorldAndRange()
    {
        var speaker = MakePlayer(1, "Speaker", 1, 17000, 495, 2300);
        var near = MakePlayer(2, "Near", 1, 17120, 495, 2300);
        var edge = MakePlayer(3, "Edge", 1, 22000, 495, 2300); // exact 5000 cm
        var far = MakePlayer(4, "Far", 1, 22001, 495, 2300);   // 5001 cm > 5000 cm
        var otherDistrict = MakePlayer(5, "Downtown", 2, 17120, 495, 2300, district: "dt");
        var loadingArea = MakePlayer(6, "InLA", (uint)MxOLocations.LA, 17120, 495, 2300, district: "la");
        var notOnWorld = MakePlayer(7, "Connecting", 1, 17120, 495, 2300, onWorld: false);

        // Non-shout area say: same district, on-world, non-LA, within 50 m
        Assert.False(ServerPackets.ShouldDeliverAreaChat(speaker, speaker, false));
        Assert.True(ServerPackets.ShouldDeliverAreaChat(speaker, near, false));
        Assert.True(ServerPackets.ShouldDeliverAreaChat(speaker, edge, false));
        Assert.False(ServerPackets.ShouldDeliverAreaChat(speaker, far, false));
        Assert.False(ServerPackets.ShouldDeliverAreaChat(speaker, otherDistrict, false));
        Assert.False(ServerPackets.ShouldDeliverAreaChat(speaker, loadingArea, false));
        Assert.False(ServerPackets.ShouldDeliverAreaChat(speaker, notOnWorld, false));

        // Shout: reaches far listeners in same district, still excludes other districts, LA, and off-world
        Assert.False(ServerPackets.ShouldDeliverAreaChat(speaker, speaker, true));
        Assert.True(ServerPackets.ShouldDeliverAreaChat(speaker, near, true));
        Assert.True(ServerPackets.ShouldDeliverAreaChat(speaker, far, true));
        Assert.False(ServerPackets.ShouldDeliverAreaChat(speaker, otherDistrict, true));
        Assert.False(ServerPackets.ShouldDeliverAreaChat(speaker, loadingArea, true));
        Assert.False(ServerPackets.ShouldDeliverAreaChat(speaker, notOnWorld, true));

        // Speaker in Loading Area cannot broadcast to world players
        Assert.False(ServerPackets.ShouldDeliverAreaChat(loadingArea, near, false));
        Assert.False(ServerPackets.ShouldDeliverAreaChat(loadingArea, near, true));
    }
}
