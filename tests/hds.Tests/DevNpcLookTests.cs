using hds;
namespace hds.Tests;

public class DevNpcLookTests
{
    [Theory]
    [InlineData("8f080058", true)]
    [InlineData("8F080058", true)]
    [InlineData("6801004e", true)]
    [InlineData("8f08005", false)]
    [InlineData("8f0800589", false)]
    [InlineData("zz080058", false)]
    public void LookMustBeEightHexDigits(string value, bool ok)
    {
        Assert.Equal(ok, DevNpcLook.TryParseLook(value, out string rsi));
        if (ok) Assert.Equal(value.ToLowerInvariant(), rsi);
    }

    [Fact]
    public void TheLookNpcIsAPassiveNonMissionHostileWearingOnlyThatLook()
    {
        var mob = DevNpcLook.Create("8f080058", "Robot Look", 1, "slums", 28600, 1295, 14250);
        Assert.Equal("8f080058", mob.getRsiHex());
        Assert.Equal(MobAggroKind.Passive, mob.aggroKind);
        Assert.Equal(0, mob.missionInstance);
        Assert.False(mob.isFriendly);
        Assert.False(MobAggro.WouldAttack(mob, 10, 50));
        var creation = (AttributeClass3827)mob.getCreationData();
        Assert.Equal(Convert.FromHexString("8f080058"), creation.Description.getValue());
        Assert.False(creation.MissionKey.isActive());
        Assert.Equal(new byte[] { 1 }, creation.IsEnemy.getValue());
    }

    [Fact]
    public void AWeaponIsCarriedAsTheEquippedItemLikeMissionNpcs()
    {
        var armed = (AttributeClass3827)DevNpcLook.Create("8f080058", "Robot Rifle", 1, "slums", 0, 0, 0, 2568).getCreationData();
        Assert.True(armed.EquippedItemID.isActive());
        Assert.Equal(BitConverter.GetBytes(2568u), armed.EquippedItemID.getValue());
        var bare = (AttributeClass3827)DevNpcLook.Create("8f080058", "Robot Bare", 1, "slums", 0, 0, 0).getCreationData();
        Assert.False(bare.EquippedItemID.isActive());
    }

    [Theory]
    [InlineData("2568", true)]
    [InlineData("39523", true)]
    [InlineData("0", false)]
    [InlineData("abc", false)]
    public void TheWeaponMustBeAGun(string value, bool ok) => Assert.Equal(ok, DevNpcLook.TryParseWeapon(value, out _));
}
