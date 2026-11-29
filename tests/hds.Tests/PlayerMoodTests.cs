using System.Runtime.CompilerServices;
using hds;
using Xunit;

namespace hds.Tests;

public class PlayerMoodTests
{
    [Fact]
    public void BuildMoodSelfUpdateMatchesRetailCaptureBytes()
    {
        // Retail ProxyM2_m2_packets.log.txt:179143 (after 35 0d -> 02 03 02 00 01 01 00 0d)
        // and 466954 (after 35 00 -> 02 03 02 00 01 01 00 00).
        Assert.Equal(new byte[] { 0x02, 0x00, 0x01, 0x01, 0x00, 0x0d }, ServerPackets.BuildMoodSelfUpdate(0x0d));
        Assert.Equal(new byte[] { 0x02, 0x00, 0x01, 0x01, 0x00, 0x00 }, ServerPackets.BuildMoodSelfUpdate(0x00));
        Assert.Equal(new byte[] { 0x02, 0x00, 0x01, 0x01, 0x00, 0x13 }, ServerPackets.BuildMoodSelfUpdate(0x13));
    }

    [Fact]
    public void BuildMoodOtherUpdateMatchesRetailOtherViewBytes()
    {
        // Retail other-view mood updates carry 01 01 00 <mood> after the 2-byte view ID.
        Assert.Equal(new byte[] { 0x01, 0x01, 0x00, 0x0a }, ServerPackets.BuildMoodOtherUpdate(0x0a));
        Assert.Equal(new byte[] { 0x01, 0x01, 0x00, 0x0d }, ServerPackets.BuildMoodOtherUpdate(0x0d));
        Assert.Equal(new byte[] { 0x01, 0x01, 0x00, 0x00 }, ServerPackets.BuildMoodOtherUpdate(0x00));
    }

    [Fact]
    public void ApplyMoodRejectsMalformedOrOffWorldRequests()
    {
        Assert.False(PlayerHandler.ApplyMood(null, new byte[] { 0x0d }));
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.playerData = new ClientData();
        client.playerInstance = new PlayerCharacter();
        client.playerData.setOnWorld(false);
        Assert.False(PlayerHandler.ApplyMood(client, new byte[] { 0x0d }));

        client.playerData.setOnWorld(true);
        Assert.False(PlayerHandler.ApplyMood(client, null));
        Assert.False(PlayerHandler.ApplyMood(client, new byte[0]));
        Assert.False(PlayerHandler.ApplyMood(client, new byte[] { 0x0d, 0x00 }));
    }
}
