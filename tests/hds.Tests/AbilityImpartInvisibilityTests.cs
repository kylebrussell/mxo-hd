using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using hds.world.Structures;
using NativeQa.Modes;
using Xunit;

namespace hds.Tests;

[Collection("WorldServerSingleton")]
public sealed class AbilityImpartInvisibilityTests
{
    private sealed record Decoded8167(uint StringId, byte Flag, uint Ability, uint AbilityObject, byte Type,
        string Caster, string Target, int[] Values);

    private static WorldClient MakeClient(uint charId, string handle, double x, double y, double z,
        byte org = 1, bool pvp = true)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setEntityId(0x10000000UL + charId);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(true);
        c.playerData.setUDPSessionEstablished(true);
        c.playerData.pvpFlag = pvp;
        c.playerInstance = new PlayerCharacter();
        var nameBytes = new byte[32];
        Encoding.ASCII.GetBytes(handle).CopyTo(nameBytes, 0);
        c.playerInstance.CharacterName.setValue(nameBytes);
        c.playerInstance.Level.setValue((byte)50);
        c.playerInstance.OrganizationID.setValue(org);
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, y, z));
        c.playerInstance.YawInterval.setValue((byte)0);
        c.playerInstance.Health.setValue((ushort)5000);
        c.playerInstance.MaxHealth.setValue((ushort)5000);
        c.playerInstance.InnerStrengthAvailable.setValue((ushort)2000);
        c.playerInstance.InnerStrengthMax.setValue((ushort)2000);
        c.viewMan = new ViewManager();
        c.messageQueue = new MessageQueue();
        c.Alive = true;
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(c, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(c, long.MaxValue);
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(c, new WorldSendFence());
        return c;
    }

    private static void Track(WorldClient viewer, WorldClient other, ushort viewId, uint spawnId)
    {
        viewer.viewMan.views.Add(new ClientView(12, viewId, other.playerData.getEntityId())
        {
            spawnId = spawnId,
            viewCreated = true
        });
    }

    private static List<byte[]> DrainRpcs(WorldClient c)
    {
        var list = c.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => m.content.Skip(1).ToArray()).ToList();
        c.messageQueue.RPCMessagesQueue.Clear();
        return list;
    }

    private static Decoded8167 Decode8167(byte[] bytes)
    {
        Assert.True(bytes.Length >= 25 && bytes[0] == 0x81 && bytes[1] == 0x67, "Expected 81 67 packet");
        ushort n1At = BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(2));
        ushort n2At = BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(4));
        uint stringId = BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(6));
        byte flag = bytes[10];
        uint ability = BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(11));
        uint abilityObj = BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(15));
        ushort valAt = BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(19));
        byte type = bytes[22];

        static string ReadString(byte[] buf, ushort off)
        {
            ushort len = BinaryPrimitives.ReadUInt16LittleEndian(buf.AsSpan(off));
            return Encoding.ASCII.GetString(buf, off + 2, len - 1);
        }

        ushort count = BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(valAt));
        int[] values = new int[count];
        for (int i = 0; i < count; i++)
            values[i] = BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(valAt + 2 + i * 4));

        return new Decoded8167(stringId, flag, ability, abilityObj, type,
            ReadString(bytes, n1At), ReadString(bytes, n2At), values);
    }

    private static List<Decoded8167> LinesOf(IEnumerable<byte[]> rpcs) =>
        rpcs.Where(b => b.Length >= 25 && b[0] == 0x81 && b[1] == 0x67).Select(Decode8167).ToList();

    private static bool HasBroadcast(IEnumerable<byte[]> rpcs) =>
        rpcs.Any(b => b.Length > 2 && b[0] == 0x2e && Encoding.ASCII.GetString(b).Contains("BROADCAST", StringComparison.Ordinal));

    private static void SendRequest(AbilityHandler handler, ushort abilityId, ushort targetView, ushort spawnId = 0)
    {
        byte[] pak = new byte[41];
        BinaryPrimitives.WriteUInt16LittleEndian(pak.AsSpan(0), abilityId);
        BinaryPrimitives.WriteUInt16LittleEndian(pak.AsSpan(2), targetView);
        BinaryPrimitives.WriteUInt16LittleEndian(pak.AsSpan(4), spawnId);
        handler.ProcessAbility(ref pak);
    }

    [Fact]
    public void ImpartInvisibilityRefusesNonTeammatesWithNotGroupTargetAndNoBroadcast()
    {
        _ = AbilityCatalog.Find(Stealth.ImpartInvisibilityAbility);
        var prevClients = WorldServer.Clients;
        var prevCurrent = Store.currentClient;
        var caster = MakeClient(9201, "SpyCaster", 17000, 495, 6650, org: 3, pvp: true);
        var enemy = MakeClient(9202, "QAEnemy", 17000, 495, 6400, org: 1, pvp: true);
        var outsider = MakeClient(9203, "QAOther", 16750, 495, 6650, org: 3, pvp: false);
        WorldServer.Clients = new Dictionary<string, WorldClient>
        {
            ["c"] = caster, ["e"] = enemy, ["o"] = outsider
        };
        try
        {
            Track(caster, enemy, 5, 11);
            Track(caster, outsider, 6, 12);
            Store.currentClient = caster;
            var handler = new AbilityHandler();

            // 1) Hostile non-teammate -> 80 ba NotGroupTarget (32), zero BROADCAST, enemy stays visible
            DrainRpcs(caster);
            caster.playerData.lastAbilityTime = 0;
            SendRequest(handler, Stealth.ImpartInvisibilityAbility, 5, 11);
            var rpcs = DrainRpcs(caster);
            Assert.Contains(rpcs, r => r.SequenceEqual(AbilityRefusals.Encode(
                new AbilityRefusals.Record(Stealth.ImpartInvisibilityAbility, AbilityRefusals.NotGroupTarget))));
            Assert.False(HasBroadcast(rpcs));
            Assert.Null(Stealth.Current(enemy));

            // 2) Friendly non-teammate -> 80 ba NotGroupTarget (32), zero BROADCAST
            DrainRpcs(caster);
            caster.playerData.lastAbilityTime = 0;
            SendRequest(handler, Stealth.ImpartInvisibilityAbility, 6, 12);
            rpcs = DrainRpcs(caster);
            Assert.Contains(rpcs, r => r.SequenceEqual(AbilityRefusals.Encode(
                new AbilityRefusals.Record(Stealth.ImpartInvisibilityAbility, AbilityRefusals.NotGroupTarget))));
            Assert.False(HasBroadcast(rpcs));
            Assert.Null(Stealth.Current(outsider));

            // 3) No target / NPC viewId -> 80 ba InvalidTarget (24), zero BROADCAST
            DrainRpcs(caster);
            caster.playerData.lastAbilityTime = 0;
            SendRequest(handler, Stealth.ImpartInvisibilityAbility, 99, 0);
            rpcs = DrainRpcs(caster);
            Assert.Contains(rpcs, r => r.SequenceEqual(AbilityRefusals.Encode(
                new AbilityRefusals.Record(Stealth.ImpartInvisibilityAbility, AbilityRefusals.InvalidTarget))));
            Assert.False(HasBroadcast(rpcs));
        }
        finally
        {
            Store.currentClient = prevCurrent;
            WorldServer.Clients = prevClients;
        }
    }

    [Fact]
    public void ImpartInvisibilityEmitsStockSuccessAndRefusal8167Lines()
    {
        _ = AbilityCatalog.Find(Stealth.ImpartInvisibilityAbility);
        var prevClients = WorldServer.Clients;
        var prevCurrent = Store.currentClient;
        var caster = MakeClient(9211, "SpyCaster", 17000, 495, 6650, org: 3, pvp: false);
        var friend = MakeClient(9212, "QAFriend", 17250, 495, 6650, org: 3, pvp: false);
        WorldServer.Clients = new Dictionary<string, WorldClient> { ["c"] = caster, ["f"] = friend };
        LiveTeam? team = null;
        try
        {
            Track(caster, friend, 5, 11);
            team = SocialGroups.Instance.CreateTeam(9211, "SpyCaster");
            SocialGroups.Instance.AddTeamMember(team.Id, 9212, "QAFriend");
            Store.currentClient = caster;
            var handler = new AbilityHandler();

            // 1) Teammate in combat -> 0xc6001e1a + silent 80 ba (10), zero BROADCAST
            CombatManager.GetHandler(friend).isCombatRunning = true;
            DrainRpcs(caster);
            caster.playerData.lastAbilityTime = 0;
            SendRequest(handler, Stealth.ImpartInvisibilityAbility, 5, 11);
            var rpcs = DrainRpcs(caster);
            var combatLine = Assert.Single(LinesOf(rpcs));
            Assert.Equal(AbilityMessages.ImpartInvisibilityTargetInInterlock, combatLine.StringId);
            Assert.Equal(1, combatLine.Flag);
            Assert.Equal(Stealth.InvisibilityImpartedAbility, combatLine.Ability);
            Assert.Equal("SpyCaster", combatLine.Caster);
            Assert.Equal("QAFriend", combatLine.Target);
            Assert.Equal(new[] { 0 }, combatLine.Values);
            Assert.Contains(rpcs, r => r.SequenceEqual(AbilityRefusals.Encode(
                new AbilityRefusals.Record(Stealth.ImpartInvisibilityAbility, AbilityRefusals.NoClientMessage))));
            Assert.False(HasBroadcast(rpcs));
            CombatManager.GetHandler(friend).isCombatRunning = false;

            // 2) Teammate dead -> 80 ba InvalidTarget (24), zero BROADCAST
            friend.playerData.isDead = true;
            DrainRpcs(caster);
            caster.playerData.lastAbilityTime = 0;
            SendRequest(handler, Stealth.ImpartInvisibilityAbility, 5, 11);
            rpcs = DrainRpcs(caster);
            Assert.Contains(rpcs, r => r.SequenceEqual(AbilityRefusals.Encode(
                new AbilityRefusals.Record(Stealth.ImpartInvisibilityAbility, AbilityRefusals.InvalidTarget))));
            Assert.False(HasBroadcast(rpcs));
            friend.playerData.isDead = false;

            // 3) Success via Stealth.Land -> applies 629 + 0xc60001a8 to caster + 0xc60002bd to friend
            DrainRpcs(caster);
            DrainRpcs(friend);
            Stealth.Land(caster, Stealth.ImpartInvisibilityAbility, 5);
            Assert.Equal(Stealth.InvisibilityImpartedAbility, Stealth.Current(friend)?.Def.Ability);

            var casterLine = Assert.Single(LinesOf(DrainRpcs(caster)));
            Assert.Equal(AbilityMessages.ImpartInvisibilityCaster, casterLine.StringId);
            Assert.Equal(1, casterLine.Flag);
            Assert.Equal(Stealth.InvisibilityImpartedAbility, casterLine.Ability);
            Assert.Equal("SpyCaster", casterLine.Caster);
            Assert.Equal("QAFriend", casterLine.Target);
            Assert.Equal(new[] { 0 }, casterLine.Values);

            var friendRpcs = DrainRpcs(friend);
            var friendLine = Assert.Single(LinesOf(friendRpcs));
            Assert.Equal(AbilityMessages.ImpartInvisibilityTarget, friendLine.StringId);
            Assert.Equal(0, friendLine.Flag);
            Assert.Equal(Stealth.InvisibilityImpartedAbility, friendLine.Ability);
            Assert.Equal("SpyCaster", friendLine.Caster);
            Assert.Equal("QAFriend", friendLine.Target);
            Assert.Equal(new[] { 0 }, friendLine.Values);
            Assert.False(HasBroadcast(friendRpcs));

            // 4) Already-invisible teammate -> 0xc60020c1 + silent 80 ba (10), zero BROADCAST
            DrainRpcs(caster);
            caster.playerData.lastAbilityTime = 0;
            SendRequest(handler, Stealth.ImpartInvisibilityAbility, 5, 11);
            rpcs = DrainRpcs(caster);
            var alreadyLine = Assert.Single(LinesOf(rpcs));
            Assert.Equal(AbilityMessages.ImpartInvisibilityAlreadyInvisible, alreadyLine.StringId);
            Assert.Equal(1, alreadyLine.Flag);
            Assert.Equal(Stealth.InvisibilityImpartedAbility, alreadyLine.Ability);
            Assert.Equal("SpyCaster", alreadyLine.Caster);
            Assert.Equal("QAFriend", alreadyLine.Target);
            Assert.Equal(new[] { 0 }, alreadyLine.Values);
            Assert.Contains(rpcs, r => r.SequenceEqual(AbilityRefusals.Encode(
                new AbilityRefusals.Record(Stealth.ImpartInvisibilityAbility, AbilityRefusals.NoClientMessage))));
            Assert.False(HasBroadcast(rpcs));
        }
        finally
        {
            Stealth.Cleared(friend);
            if (team != null) SocialGroups.Instance.DisbandTeam(team.Id);
            Store.currentClient = prevCurrent;
            WorldServer.Clients = prevClients;
        }
    }

    [Fact]
    public void VanishAndSmokeBombMissingBeltEmitStock8167LineWithoutBroadcast()
    {
        var actor = MakeClient(9221, "SpyBeltless", 17000, 495, 6650);
        try
        {
            // 1) Vanish (368) missing belt -> 0xc60027fc [0] naming 368
            DrainRpcs(actor);
            Stealth.ScheduleVanish(actor, _ => false);
            DelayedActions.RunDue(TimeUtils.GetSimTimeSeconds() + Stealth.VanishDelaySeconds + 0.1);
            var vanishRpcs = DrainRpcs(actor);
            var vanishLine = Assert.Single(LinesOf(vanishRpcs));
            Assert.Equal(AbilityMessages.SmokeBombMissingBelt, vanishLine.StringId);
            Assert.Equal(1, vanishLine.Flag);
            Assert.Equal(Stealth.VanishAbility, vanishLine.Ability);
            Assert.Equal("SpyBeltless", vanishLine.Caster);
            Assert.Equal("SpyBeltless", vanishLine.Target);
            Assert.Equal(new[] { 0 }, vanishLine.Values);
            Assert.False(HasBroadcast(vanishRpcs));
            Assert.Null(Stealth.Current(actor));

            // 2) Smoke Bomb (364) missing belt -> 0xc60027fc [0] naming 364
            DrainRpcs(actor);
            SpyGroundBombs.ScheduleSmokeBombVanish(actor, _ => false);
            DelayedActions.RunDue(TimeUtils.GetSimTimeSeconds() + SpyGroundBombs.SmokeBombVanishDelaySeconds + 0.1);
            var smokeRpcs = DrainRpcs(actor);
            var smokeLine = Assert.Single(LinesOf(smokeRpcs));
            Assert.Equal(AbilityMessages.SmokeBombMissingBelt, smokeLine.StringId);
            Assert.Equal(1, smokeLine.Flag);
            Assert.Equal(SpyGroundBombs.SmokeBomb, smokeLine.Ability);
            Assert.Equal("SpyBeltless", smokeLine.Caster);
            Assert.Equal("SpyBeltless", smokeLine.Target);
            Assert.Equal(new[] { 0 }, smokeLine.Values);
            Assert.False(HasBroadcast(smokeRpcs));
            Assert.Null(Stealth.Current(actor));
        }
        finally
        {
            Stealth.Cleared(actor);
        }
    }

    [Fact]
    public void NativeQaImpartInvisibilityModePlanIsReadOnly()
    {
        var plan = new AbilityImpartInvisibilityMode().Plan;
        Assert.False(plan.DevCommands);
        Assert.Contains(Stealth.ImpartInvisibilityAbility, plan.HotbarAbilities);
        Assert.Contains(SpyGroundBombs.SmokeBomb, plan.HotbarAbilities);
        Assert.Contains(CombatStyles.SpyStyle, plan.HotbarAbilities);
    }
}
