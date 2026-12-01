using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
using hds;
using Xunit;

namespace hds.Tests;

/// <summary>The toolbar's upgrade-buffer meter, 80 c1 &lt;CurVal u16&gt; &lt;MaxVal u16&gt; (AbilityBuffBuffer.Publish).</summary>
[Collection("DelayedActions")]
public class AbilityBufferMeterTests
{
    private static WorldClient Client(byte level, bool onWorld = true)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData(); c.playerInstance = new PlayerCharacter(); c.messageQueue = new MessageQueue();
        c.playerInstance.Level.setValue(level);
        c.playerInstance.MaxHealth.setValue((ushort)500); c.playerInstance.Health.setValue((ushort)500);
        c.playerInstance.InnerStrengthMax.setValue((ushort)200); c.playerInstance.InnerStrengthAvailable.setValue((ushort)200);
        typeof(WorldClient).GetField("lastFlushTick", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
            .SetValue(c, long.MaxValue);
        c.playerData.setOnWorld(onWorld);
        return c;
    }

    // Queued RPCs carry their one-byte length first.
    private static List<string> Meters(WorldClient c)
    {
        var meters = c.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => Convert.ToHexString(m.content.Skip(1).ToArray()).ToLowerInvariant())
            .Where(hex => hex.StartsWith("80c1")).ToList();
        c.messageQueue.RPCMessagesQueue.Clear();
        c.messageQueue.ObjectMessagesQueue.Clear();
        return meters;
    }

    private static string Meter(int current, int maximum) =>
        "80c1" + Convert.ToHexString(BitConverter.GetBytes((ushort)current)).ToLowerInvariant() +
        Convert.ToHexString(BitConverter.GetBytes((ushort)maximum)).ToLowerInvariant();

    [Theory]
    // AfterWhoruNeo July 29 (proxy_003 pvp, 110 / 973 / 9367): 0, Evade Combat 1, Upgrade Attacks 22, all of 200.
    [InlineData(0, 200, "80c10000c800")]
    [InlineData(1, 200, "80c10100c800")]
    [InlineData(22, 200, "80c11600c800")]
    // entilsar lastday2 7642: Hyper Speed 25 + Evade Combat 1 of 396; July 31 (proxy_020 142911): 22 of 276.
    [InlineData(26, 396, "80c11a008c01")]
    [InlineData(22, 276, "80c116001401")]
    public void TheRecordIsTheNativeSixByteCurValMaxValLayout(int current, int maximum, string retail)
    {
        byte[] packet = AbilityBuffBuffer.BuildMeter(current, maximum); // the queue adds the length byte
        Assert.Equal(retail, Convert.ToHexString(packet).ToLowerInvariant());
    }

    [Fact]
    public void AnUpgradeFillsTheMeterByItsBufferSizeAndEmptiesItWhenItEnds()
    {
        var c = Client(50);
        int max = AbilityBuffBuffer.Maximum(c);
        Assert.True(AbilityBuffs.Apply(c, AbilityBuffs.HyperSpeed)); // BufferSize 25
        Assert.Equal(new[] { Meter(25, max) }, Meters(c));
        Assert.True(AbilityBuffs.Remove(c, AbilityBuffs.HyperSpeed));
        Assert.Equal(new[] { Meter(0, max) }, Meters(c));
    }

    [Fact]
    public void RecastingTheSameUpgradeSendsOneUnchangedMeterOnlyOnce()
    {
        var c = Client(50);
        int max = AbilityBuffBuffer.Maximum(c);
        Assert.True(AbilityBuffs.Apply(c, AbilityBuffs.HyperSpeed));
        Assert.Equal(new[] { Meter(25, max) }, Meters(c));
        // The replacement's own removal leaves the meter to the new activation, which has the same values.
        Assert.True(AbilityBuffs.Apply(c, AbilityBuffs.HyperSpeed));
        Assert.Empty(Meters(c));
        AbilityBuffs.RemoveAll(c);
    }

    [Fact]
    public void BufferOverflowsReservationCountsInTheMeterUntilItEnds()
    {
        var c = Client(50);
        int max = AbilityBuffBuffer.Maximum(c);
        Assert.True(AbilityBuffs.Apply(c, AbilityBuffs.HyperSpeed));
        Meters(c);
        Assert.True(TempMods.TryGet(481, out var overflow)); // Buffer Overflow 2.0: reserves 150
        TimedEffects.Apply(TimedEffects.ForPlayer(c), overflow, TimeUtils.GetSimTimeSeconds(), c, "Source");
        Assert.Equal(new[] { Meter(25 + Math.Min(150, max - 25), max) }, Meters(c));
        Assert.True(TimedEffects.RemoveParent(TimedEffects.ForPlayer(c), 481));
        Assert.Equal(new[] { Meter(25, max) }, Meters(c));
        AbilityBuffs.RemoveAll(c);
    }

    [Fact]
    public void APassiveRefreshShowsTheMeterOnceAndALevelChangeMovesItsMaximum()
    {
        var c = Client(50);
        AbilityPassives.Refresh(c); // world entry: retail's first packet carried 80 c1 00 00 c8 00
        Assert.Equal(new[] { Meter(0, AbilityBuffBuffer.Maximum(c)) }, Meters(c));
        AbilityPassives.Refresh(c);
        Assert.Empty(Meters(c));
        c.playerInstance.Level.setValue((byte)51);
        AbilityPassives.Refresh(c);
        Assert.Equal(new[] { Meter(0, AbilityBuffBuffer.Maximum(c)) }, Meters(c));
    }

    [Fact]
    public void NothingIsSentBeforeTheCharacterIsInAWorld()
    {
        var c = Client(50, onWorld: false);
        Assert.True(AbilityBuffs.Apply(c, AbilityBuffs.HyperSpeed));
        AbilityPassives.Refresh(c);
        Assert.Empty(Meters(c));
        AbilityBuffs.RemoveAll(c);
    }

    [Fact]
    public void ALaterRequestThatAlreadyPublishedWinsOverAnEarlierOneFinishingLate()
    {
        var c = Client(50);
        int max = AbilityBuffBuffer.Maximum(c);
        AbilityBuffBuffer.Publish(c);
        Assert.Equal(new[] { Meter(0, max) }, Meters(c));
        // A request numbered before the last published one is dropped without sending.
        c.playerData.bufferMeter.Published = c.playerData.bufferMeter.Requested + 5;
        Assert.True(AbilityBuffs.Apply(c, AbilityBuffs.HyperSpeed));
        Assert.Empty(Meters(c));
        AbilityBuffs.RemoveAll(c);
    }
}
