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

/// <summary>
/// generic_free_attacks.py AbilityRangeFreeAttack / AbilityThrowFreeAttack: the caster's own 81 67 lines,
/// ID_ABILITY_RANGED_FREE_ATTACK_SUCCESS_CASTER (0x7a0002d5) and _FAILURE_CASTER (0x7a000217), replacing the BROADCAST notice.
/// </summary>
[Collection("WorldState")]
public sealed class RangedContestCasterLineTests : IDisposable
{
    public void Dispose() => PoisonKnifeContest.TestOutcome = null;

    private static WorldClient Client(uint charId, string handle)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue(Encoding.ASCII.GetBytes(handle + "\0"));
        c.playerInstance.Level.setValue((byte)50);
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
    [InlineData(true, 0x7a0002d5u)]   // "Your %1z affects %3s."
    [InlineData(false, 0x7a000217u)]  // "Your %1z misses %3s."
    public void CasterGetsTheScriptLineNotABroadcast(bool hit, uint stringId)
    {
        var caster = Client(9401, "Gunner");
        var mob = new Mob();
        mob.setName("Crusader");
        PoisonKnifeContest.TestOutcome = hit;
        Assert.Equal(hit, PoisonKnifeContest.Npc(caster, mob, CombatSpecials.HinderingShot));
        var sent = Drain(caster);
        Assert.DoesNotContain(sent, b => b.Length > 1 && b[0] == 0x2e);
        var line = Assert.Single(sent, b => b.Length > 10 && b[0] == 0x81 && b[1] == 0x67);
        Assert.Equal(stringId, BitConverter.ToUInt32(line, 6));
        Assert.Equal(1, line[10]);
        Assert.Equal((uint)CombatSpecials.HinderingShot, BitConverter.ToUInt32(line, 11));
        Assert.Equal(AbilityMessages.TypeAbility, line[22]);
        // [attackerTotal, atrBonusTotal(0), defenderTotal, defBonusTotal(0)], the recipient line's layout.
        int count = BitConverter.ToUInt16(line, line.Length - 18);
        Assert.Equal(4, count);
        Assert.Equal(0, BitConverter.ToInt32(line, line.Length - 12));
        Assert.Equal(0, BitConverter.ToInt32(line, line.Length - 4));
        Assert.Contains("Crusader\0", Encoding.ASCII.GetString(line));
    }

    [Fact]
    public void CasterLineMatchesTheRecipientEnvelopeExceptItsId()
    {
        var hit = new FreeCastViralContest.Result { Attack = 34, Defense = 32 };
        byte[] target = PoisonKnifeContest.Message("Korron", "AfterWhoruNeo", hit, CombatSpecials.DeadlyShot);
        byte[] caster = PoisonKnifeContest.CasterMessage("Korron", "AfterWhoruNeo", hit, CombatSpecials.DeadlyShot);
        Assert.Equal(0x7a0002d5u, BitConverter.ToUInt32(caster, 6));
        Array.Copy(BitConverter.GetBytes(0x7a0002d6u), 0, caster, 6, 4);
        Assert.Equal(target, caster);
        Assert.Equal(0x7a0002d5u, unchecked((uint)0x7a0002d5)); // ID_ABILITY_RANGED_FREE_ATTACK_SUCCESS_CASTER
        Assert.Equal(0x7a000217u, PoisonKnifeContest.CasterMissLine); // ID_ABILITY_RANGED_FREE_ATTACK_FAILURE_CASTER
    }
}
