using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

/// <summary>
/// Stock 81 67 lines for Recall Team Member's recipient refusals (ability/hacker/misc.py RecallTeamMember_DirectObject)
/// and every simulacrum summon (ability/hacker/simulacra.py *_Subject).
/// </summary>
[Collection("WorldState")]
public sealed class RecallSummonLineTests
{
    private static WorldClient Client(uint charId, string handle)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setEntityId(charId);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(true);
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue(Encoding.ASCII.GetBytes(handle + "\0"));
        c.playerInstance.Level.setValue((byte)50);
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(17000, 495, 2300));
        c.messageQueue = new MessageQueue();
        c.viewMan = new ViewManager();
        c.Alive = true;
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(c, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(c, long.MaxValue);
        return c;
    }

    private static List<byte[]> Drain(WorldClient c)
    {
        var list = c.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>().Select(m => m.content.Skip(1).ToArray()).ToList();
        c.messageQueue.RPCMessagesQueue.Clear();
        c.messageQueue.ObjectMessagesQueue.Clear();
        return list;
    }

    private static bool IsLine(byte[] b, uint stringId) =>
        b.Length >= 25 && b[0] == 0x81 && b[1] == 0x67 && BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(6)) == stringId;

    private static bool IsSystemChat(byte[] b) => b.Length > 2 && b[0] == 0x2e && b[1] == 0xc7;

    [Fact]
    public void RecallRecipientRefusalsAreStock8167LinesInScriptOrder()
    {
        var caster = Client(9201, "Recaller");
        var mate = Client(9202, "Busy");
        var groups = hds.world.Structures.SocialGroups.Instance;
        var team = groups.CreateTeam(9201, "Recaller");
        var combat = CombatManager.GetHandler(mate);
        try
        {
            groups.AddTeamMember(team.Id, 9202, "Busy");

            // In combat (checked before death): ID_CLIENT_TELEPORTING_INCOMBAT, naming 382, recipient as %3s, [0].
            combat.isCombatRunning = true;
            mate.playerData.isDead = true;
            Assert.Equal(UtilityAbilities.TeleportingInCombat, UtilityAbilities.RecallDirectObjectRefusal(caster, mate));
            UtilityAbilities.Land(caster, UtilityAbilities.RecallTeamMember, 0, recallRecipient: mate);
            var lines = Drain(caster);
            Assert.DoesNotContain(lines, IsSystemChat);
            Assert.Equal(AbilityMessages.AboutAbility(0xc6001aa2, true, 382, "Recaller", "Busy", 0),
                Assert.Single(lines, l => IsLine(l, 0xc6001aa2)));
            Assert.Empty(Drain(mate));

            // Dead: ID_CLIENT_TELEPORTING_DEAD.
            combat.isCombatRunning = false;
            Assert.Equal(UtilityAbilities.TeleportingDead, UtilityAbilities.RecallDirectObjectRefusal(caster, mate));
            UtilityAbilities.Land(caster, UtilityAbilities.RecallTeamMember, 0, recallRecipient: mate);
            lines = Drain(caster);
            Assert.DoesNotContain(lines, IsSystemChat);
            Assert.Equal(AbilityMessages.AboutAbility(0xc6001aa5, true, 382, "Recaller", "Busy", 0),
                Assert.Single(lines, l => IsLine(l, 0xc6001aa5)));

            // A different construct comes first in the script.
            mate.playerData.setDistrictId(2);
            Assert.Equal(UtilityAbilities.RecallAcrossConstructs, UtilityAbilities.RecallDirectObjectRefusal(caster, mate));
            mate.playerData.setDistrictId(1);
            mate.playerData.isDead = false;
            Assert.Null(UtilityAbilities.RecallDirectObjectRefusal(caster, mate));
        }
        finally
        {
            combat.isCombatRunning = false;
            CombatManager.RemoveClient(mate);
            CombatManager.RemoveClient(caster);
            groups.RemoveTeamMember(team.Id, 9201);
            groups.RemoveTeamMember(team.Id, 9202);
        }
    }

    [Fact]
    public void RecallRefusalTextIsTheClientTables()
    {
        Assert.Equal(0xc6001aa2u, unchecked((uint)-973071710)); // ID_CLIENT_TELEPORTING_INCOMBAT
        Assert.Equal(0xc6001aa5u, unchecked((uint)-973071707)); // ID_CLIENT_TELEPORTING_DEAD
        Assert.Equal(0xc6001aa2u, UtilityAbilities.TeleportingInCombat);
        Assert.Equal(0xc6001aa5u, UtilityAbilities.TeleportingDead);
    }

    [Theory]
    [InlineData((ushort)27)]
    [InlineData((ushort)594)]
    [InlineData((ushort)616)]
    [InlineData((ushort)617)]
    public void SummonLineIsCreateSimulacraCasterNamingTheSummon(ushort ability)
    {
        var owner = Client(9203, "Summoner");
        byte[] line = CoderPets.SummonLine(owner, ability);
        // 81 67 17 00 <name2 at> 1e 01 00 c6 01 <ability u32> 00000000 <values at> 00 08 ... 01 00 00000000
        Assert.Equal(new byte[] { 0x81, 0x67, 0x17, 0x00 }, line[..4]);
        Assert.Equal(0xc600011eu, BinaryPrimitives.ReadUInt32LittleEndian(line.AsSpan(6)));
        Assert.Equal(1, line[10]);
        Assert.Equal(ability, BinaryPrimitives.ReadUInt32LittleEndian(line.AsSpan(11)));
        Assert.Equal(0u, BinaryPrimitives.ReadUInt32LittleEndian(line.AsSpan(15)));
        Assert.Equal(AbilityMessages.TypeAbility, line[22]);
        Assert.Equal(AbilityMessages.AboutAbility(0xc600011e, true, ability, "Summoner", "Summoner", 0), line);
    }

    [Fact]
    public void EverySummonCallbackSendsTheSameLine()
    {
        // simulacra.py: LogicDaemon1-4 (22/601/611/616), PatchDaemon1-3 (602/612/617), RemoteProxy1-5 (27/28/29/586/594).
        Assert.Equal(new ushort[] { 22, 27, 28, 29, 586, 594, 601, 602, 611, 612, 616, 617 },
            CoderPets.Summons.Keys.Order().ToArray());
        Assert.Equal(0xc600011eu, CoderPets.CreateSimulacraCaster);
    }
}
