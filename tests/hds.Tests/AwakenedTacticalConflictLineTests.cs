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

/// <summary>ability/general.py PreciseBlow_Test / EnergizedAttacks_Test: one 81 67 line, then a silent 80 ba reason 10.</summary>
[Collection("WorldState")]
public sealed class AwakenedTacticalConflictLineTests
{
    private static WorldClient Client(uint charId, string handle)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue(Encoding.ASCII.GetBytes(handle + "\0"));
        c.messageQueue = new MessageQueue();
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(c, long.MaxValue);
        return c;
    }

    private static List<byte[]> Drain(WorldClient c)
    {
        var list = c.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>().Select(m => m.content.Skip(1).ToArray()).ToList();
        c.messageQueue.RPCMessagesQueue.Clear();
        return list;
    }

    [Theory]
    // Precise Blow (15) refused while Energized Attacks runs: 0xc6001a9b "...when Energized Attacks is running."
    [InlineData((ushort)15, 0xc6001a9bu)]
    // Energized Attacks (9) refused while Precise Blow runs: 0xc6001a9f "...when Precise Blow is running."
    [InlineData((ushort)9, 0xc6001a9fu)]
    public void RefusalIsTheScriptLineThenSilentReason10(ushort refused, uint stringId)
    {
        var caster = Client(9301, "Tactician");
        AwakenedTacticalToggles.Refuse(caster, refused);
        var sent = Drain(caster);
        Assert.Equal(2, sent.Count);
        // Both shipped tests name EnergizedAttacksAbility (9), flag 1, type 08, [0].
        Assert.Equal(AbilityMessages.AboutAbility(stringId, true, 9, "Tactician", "Tactician", 0), sent[0]);
        Assert.Equal(AbilityRefusals.Encode(new AbilityRefusals.Record(refused, AbilityRefusals.NoClientMessage)), sent[1]);
        Assert.DoesNotContain(sent, b => b.Length > 1 && b[0] == 0x2e);
    }

    [Fact]
    public void StringIdsAreTheClientTables()
    {
        Assert.Equal(0xc6001a9bu, unchecked((uint)-973071717)); // ID_CLIENT_ABILITY_PRECISE_BLOW_FAIL
        Assert.Equal(0xc6001a9fu, unchecked((uint)-973071713)); // ID_CLIENT_ABILITY_ENERGIZED_ATTACKS_FAIL
        Assert.Equal(0xc6001a9bu, AwakenedTacticalToggles.PreciseBlowFail);
        Assert.Equal(0xc6001a9fu, AwakenedTacticalToggles.EnergizedAttacksFail);
    }
}
