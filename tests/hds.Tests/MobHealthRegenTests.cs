using hds;

namespace hds.Tests;

public class MobHealthRegenTests
{
    private static Mob Wounded(ushort health, ushort max = 2025)
    {
        Mob mob = new Mob();
        mob.setName("Zombie Rot");
        mob.setHealthM(max);
        mob.setHealthC(health);
        return mob;
    }

    [Fact]
    public void OutOfAFightZombieRotGainsTenOrElevenATick()
    {
        // research: Zombie Rot (max 2025) rose +10/+11 a second out of a fight.
        double carry = 0;
        var steps = new List<int>();
        ushort health = 1000;
        for (int i = 0; i < 10; i++)
        {
            ushort next = MobHealthRegen.Next(health, 2025, false, 1, ref carry)!.Value;
            steps.Add(next - health);
            health = next;
        }
        Assert.All(steps, s => Assert.InRange(s, 10, 11));
        Assert.Equal(1101, health); // 10.125 a second, fractions carried
    }

    [Fact]
    public void InAFightTheStepIsAFifth()
    {
        double carry = 0;
        Assert.Equal((ushort)1002, MobHealthRegen.Next(1000, 2025, true, 1, ref carry)); // retail +2
        // Zombie Lurch (max 1350): +1/+2 a tick inside a fight, 1.35 a second.
        carry = 0;
        ushort health = 500;
        int total = 0;
        for (int i = 0; i < 10; i++)
        {
            ushort next = MobHealthRegen.Next(health, 1350, true, 1, ref carry)!.Value;
            Assert.InRange(next - health, 1, 2);
            total += next - health;
            health = next;
        }
        Assert.Equal(13, total);
    }

    [Fact]
    public void NothingAtFullHealthOrDeadAndCappedAtMaximum()
    {
        double carry = 0;
        Assert.Null(MobHealthRegen.Next(2025, 2025, false, 1, ref carry));
        Assert.Null(MobHealthRegen.Next(0, 2025, false, 1, ref carry));
        Assert.Null(MobHealthRegen.Next(10, 0, false, 1, ref carry));
        Assert.Equal((ushort)2025, MobHealthRegen.Next(2020, 2025, false, 1, ref carry));
    }

    [Fact]
    public void ALongGapIsCappedSoAStallDoesNotHealInOneJump()
    {
        double carry = 0;
        Assert.Equal((ushort)1050, MobHealthRegen.Next(1000, 2000, false, 60, ref carry)); // 5 s at most
    }

    [Fact]
    public void ATickHealsAWoundedNpcSlowlyWhileRecentlyHitThenFast()
    {
        MobHealthRegen.ResetForTests();
        Mob mob = Wounded(1000);
        Assert.True(MobHealthRegen.Track(mob, 100));

        MobHealthRegen.Tick(101); // hit one second ago: still the fight rate
        Assert.Equal(1002, mob.getHealthC());
        MobHealthRegen.Tick(102);
        MobHealthRegen.Tick(103); // three seconds after the hit: the out-of-fight rate
        Assert.InRange(mob.getHealthC() - 1004, 10, 11);
    }

    [Fact]
    public void ReachingFullHealthStopsTracking()
    {
        MobHealthRegen.ResetForTests();
        Mob mob = Wounded(2020);
        MobHealthRegen.Track(mob, 0);
        for (int t = 1; t <= 6; t++) MobHealthRegen.Tick(t);
        Assert.Equal(2025, mob.getHealthC());
        Assert.Equal(0, MobHealthRegen.WoundedCount);
    }

    [Fact]
    public void DeathOrRespawnEndsRegeneration()
    {
        MobHealthRegen.ResetForTests();
        Mob mob = Wounded(1000);
        MobHealthRegen.Track(mob, 0);
        mob.setIsDead(true);
        MobHealthRegen.Tick(5);
        Assert.Equal(1000, mob.getHealthC());
        Assert.Equal(0, MobHealthRegen.WoundedCount);
    }

    [Fact]
    public void PetsAndFixtureDummiesAreLeftAlone()
    {
        MobHealthRegen.ResetForTests();
        Mob dummy = Wounded(100);
        dummy.PassiveTarget = true;
        Assert.False(MobHealthRegen.Track(dummy, 0));
        Assert.Equal(0, MobHealthRegen.WoundedCount);
    }

    [Fact]
    public void ARiseIsRetailsHealthOnlyRecordAndLosesToAConcurrentHit()
    {
        Mob mob = Wounded(1000);
        Assert.Equal(new byte[] { 0x04, 0x80, 0x80, 0x80, 0x40, 0xf2, 0x03 }, mob.Regenerate(1000, 1010));
        Assert.Equal(1010, mob.getHealthC());
        Assert.Null(mob.Regenerate(1000, 1020)); // health moved since the step was computed
        Assert.Equal(1010, mob.getHealthC());
    }

    [Fact]
    public void NativeQaRunsWithRegenerationOnWhileHeadlessDefaultsOff()
    {
        Assert.Equal("1", NativeQa.NativeQaFixturePlan.EnvironmentFor("styles")["MXO_NPC_REGEN"]);
        Assert.Equal("1", NativeQa.NativeQaFixturePlan.EnvironmentFor("")["MXO_NPC_REGEN"]);
    }
}
