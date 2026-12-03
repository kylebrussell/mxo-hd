using hds;
namespace hds.Tests;

/// <summary>Retail's hostile mission NPCs carried the mission's key, like its friendly ones (luizoe captures: Merovingian
/// Soldier 00 9a 02 02 with IsEnemy). client.dll's opponent test compares it with the player's own-view key.</summary>
public class MissionHostileKeyTests
{
    static Mob Npc(bool friendly, ushort instance, byte phase)
    {
        var mob = new Mob();
        mob.setName(friendly ? "Campbell" : "Merovingian Soldier");
        mob.setRsiHex("9b0000b4");
        mob.setHealthM(175); mob.setHealthC(175);
        mob.setXPos(58550); mob.setYPos(1095); mob.setZPos(12450);
        mob.isFriendly = friendly;
        mob.missionInstance = instance;
        mob.missionPhase = phase;
        return mob;
    }

    [Fact]
    public void HostileMissionNpcCarriesTheOwnersInstanceKeyWithIsEnemy()
    {
        var creation = (AttributeClass3827)Npc(false, 0x029a, 0).getCreationData();
        Assert.True(creation.MissionKey.isActive());
        Assert.Equal(new byte[] { 0x00, 0x9a, 0x02, 0x02 }, creation.MissionKey.getValue());
        Assert.Equal(new byte[] { 1 }, creation.IsEnemy.getValue());
        Assert.True(creation.IsEnemy.isActive());
        Assert.False(creation.DontAttack.isActive());
        Assert.False(creation.TalkDefaultable.isActive());
        // The key's instance bytes are the ones the owner's own view gets on accept (02 00 02 80 40 00 <instance> 02).
        Assert.Equal(ServerPackets.BuildMissionKeyUpdate(0x029a)[^3..], creation.MissionKey.getValue()[1..]);
    }

    [Fact]
    public void HostileKeyKeepsThePhaseByteLikeFriendlyMissionNpcs()
    {
        var hostile = (AttributeClass3827)Npc(false, 0x0047, 2).getCreationData();
        var friendly = (AttributeClass3827)Npc(true, 0x0047, 2).getCreationData();
        Assert.Equal(new byte[] { 2, 0x47, 0, 2 }, hostile.MissionKey.getValue());
        Assert.Equal(friendly.MissionKey.getValue(), hostile.MissionKey.getValue());
        Assert.True(friendly.DontAttack.isActive());
        Assert.False(friendly.IsEnemy.isActive());
    }

    [Fact]
    public void AmbientHostileStaysUnkeyed()
    {
        var creation = (AttributeClass3827)Npc(false, 0, 0).getCreationData();
        Assert.False(creation.MissionKey.isActive());
        Assert.Equal(new byte[] { 1 }, creation.IsEnemy.getValue());
    }
}
