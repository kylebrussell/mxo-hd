using System;
using System.Runtime.CompilerServices;
using hds;
using Xunit;

namespace hds.Tests;

public class StanceEmoteParityTests
{
    private static WorldClient MakePlayer(uint charId, bool isBot = false)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        if (isBot)
        {
            typeof(WorldClient).GetProperty(nameof(WorldClient.IsBot))!.SetValue(client, true);
        }
        client.playerData = new ClientData();
        client.messageQueue = new MessageQueue();
        client.playerData.setCharID(charId);
        client.playerData.setOnWorld(true);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue("TestPlayer" + charId);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(17000, 495, 2300));
        return client;
    }

    [Fact]
    public void LateSpawnStanceUpdate_ReplaysSittingAndDancingAndSkipsStandingStealthOrCorpse()
    {
        var observer = MakePlayer(1);
        var botObserver = MakePlayer(2, isBot: true);
        var target = MakePlayer(3);
        target.playerData.emoteCounter = 5;

        // Standing -> no replay needed.
        Assert.Null(EmoteHandler.LateSpawnStanceUpdate(observer, target, 0x0007));

        // Sitting -> replays 07 00 01 2a 05 40 0a 00 00 10 00 <pos> without advancing counter.
        target.playerData.stance = AnimationPackets.StanceSitting;
        byte[] sitUpdate = EmoteHandler.LateSpawnStanceUpdate(observer, target, 0x0007);
        Assert.NotNull(sitUpdate);
        Assert.Equal(new byte[] { 0x07, 0x00, 0x01, 0x2a, 0x05, 0x40, 0x0a, 0x00, 0x00, 0x10, 0x00 }, sitUpdate[..11]);
        Assert.Equal((byte)5, target.playerData.emoteCounter);

        // Dancing (/dance3 = 0x13) -> replays dance stance.
        target.playerData.stance = 0x13;
        byte[] danceUpdate = EmoteHandler.LateSpawnStanceUpdate(observer, target, 0x0009);
        Assert.NotNull(danceUpdate);
        Assert.Equal(new byte[] { 0x09, 0x00, 0x01, 0x2a, 0x05, 0x40, 0x13, 0x00, 0x00, 0x10, 0x00 }, danceUpdate[..11]);

        // Bot observer -> skipped.
        Assert.Null(EmoteHandler.LateSpawnStanceUpdate(botObserver, target, 0x0009));

        // Corpse -> skipped even if stance field wasn't cleared yet.
        target.playerData.isDead = true;
        Assert.Null(EmoteHandler.LateSpawnStanceUpdate(observer, target, 0x0009));
        target.playerData.isDead = false;
        target.playerData.duelDeath = true;
        Assert.Null(EmoteHandler.LateSpawnStanceUpdate(observer, target, 0x0009));
        target.playerData.duelDeath = false;

        // Stealth stances -> handled by Stealth.AfterSpawn, skipped here.
        target.playerData.stance = AnimationPackets.StanceSneaking;
        Assert.Null(EmoteHandler.LateSpawnStanceUpdate(observer, target, 0x0009));
        target.playerData.stance = AnimationPackets.StanceInvisible;
        Assert.Null(EmoteHandler.LateSpawnStanceUpdate(observer, target, 0x0009));
    }

    [Fact]
    public void ProcessStanceStart_RejectsStealthSpoofingAndDeadPlayers()
    {
        var player = MakePlayer(10, isBot: true);

        // Stealth stances cannot be requested directly via RPC 34.
        EmoteHandler.ProcessStanceStart(player, new byte[] { AnimationPackets.StanceSneaking });
        Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(player));
        EmoteHandler.ProcessStanceStart(player, new byte[] { AnimationPackets.StanceInvisible });
        Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(player));

        // Dead / duelDeath / worldChangePending cannot enter /dance or /sit.
        player.playerData.isDead = true;
        EmoteHandler.ProcessStanceStart(player, new byte[] { 0x13 });
        Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(player));
        player.playerData.isDead = false;

        player.playerData.duelDeath = true;
        EmoteHandler.ProcessStanceStart(player, new byte[] { AnimationPackets.StanceSitting });
        Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(player));
        player.playerData.duelDeath = false;

        player.playerData.worldChangePending = true;
        EmoteHandler.ProcessStanceStart(player, new byte[] { 0x11 });
        Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(player));
    }

    [Fact]
    public void ClearEmoteStance_ClearsSittingAndDancingButPreservesStealthStances()
    {
        var player = MakePlayer(20, isBot: true);

        // Sitting clears stance and SittingFlag.
        EmoteHandler.SetStance(player, AnimationPackets.StanceSitting, playAnimation: false);
        Assert.Equal(AnimationPackets.StanceSitting, EmoteHandler.Stance(player));
        Assert.NotEqual(0u, player.playerData.conditionStateFlags & AnimationPackets.SittingFlag);
        EmoteHandler.ClearEmoteStance(player);
        Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(player));
        Assert.Equal(0u, player.playerData.conditionStateFlags & AnimationPackets.SittingFlag);

        // Dancing clears back to standing.
        EmoteHandler.SetStance(player, 0x13, playAnimation: false);
        Assert.Equal((byte)0x13, EmoteHandler.Stance(player));
        EmoteHandler.ClearEmoteStance(player);
        Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(player));

        // Stealth stances are left for Stealth lifecycle.
        player.playerData.stance = AnimationPackets.StanceSneaking;
        EmoteHandler.ClearEmoteStance(player);
        Assert.Equal(AnimationPackets.StanceSneaking, EmoteHandler.Stance(player));
    }
}
