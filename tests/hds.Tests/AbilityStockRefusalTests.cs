using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using NativeQa.Modes;
using Xunit;

namespace hds.Tests;

[Collection("WorldServerSingleton")]
public sealed class AbilityStockRefusalTests
{
    private static WorldClient MakeClient(uint charId, string handle, double x, double y, double z,
        byte org = 1, bool pvp = true)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setEntityId(0x20000000UL + charId);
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

    private static List<byte[]> DrainRpcs(WorldClient c)
    {
        var list = c.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => m.content.Skip(1).ToArray()).ToList();
        c.messageQueue.RPCMessagesQueue.Clear();
        return list;
    }

    private static byte[] Request(ushort ability, ushort viewId = 0, ushort spawnId = 0)
    {
        var req = new byte[41];
        BitConverter.GetBytes(ability).CopyTo(req, 0);
        BitConverter.GetBytes(viewId).CopyTo(req, 2);
        BitConverter.GetBytes(spawnId).CopyTo(req, 4);
        return req;
    }

    [Fact]
    public void DisabledByVirusRecordMatchesRetailProxyM2ByteForByte()
    {
        // ProxyM2_m2_packets.log.txt:77137: ability 261 (0x0105), ToolsSlot 0x6b, ErrorID 4 (ID_ABILITY_DISABLED)
        byte[] retail = Convert.FromHexString("80ba050100006b040000000000000000000000");
        byte[] encoded = AbilityRefusals.Encode(new AbilityRefusals.Record(261, AbilityRefusals.DisabledByVirus));
        Assert.Equal(retail, encoded);
    }

    [Fact]
    public void PowerlessRefusesWithErrorId4AndNoBroadcastText()
    {
        var actor = MakeClient(9201, "PowerlessSpy", 17000, 495, 6400);
        var oldClients = WorldServer.Clients;
        var oldMobs = WorldServer.mobs;
        var oldCurrent = Store.currentClient;
        var oldWorld = Store.world;
        try
        {
            WorldServer.Clients = new();
            WorldServer.mobs = new();
            WorldServer.Clients["actor"] = actor;
            Store.currentClient = actor;
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));

            _ = AbilityCatalog.Find(12); // warm catalog before timestamping the 60s Powerless state
            TimedEffects.ForPlayer(actor).Effects.Apply(355, new[]
            {
                new TimedEffects.Active { Proc = TempMods.Proc.State, Target = TempMods.PowerlessAbility, Seconds = 60 }
            }, TimeUtils.GetSimTimeSeconds());
            DrainRpcs(actor);

            byte[] req = Request(12); // Hyper-Speed
            new AbilityHandler().ProcessAbility(ref req);
            var rpcs = DrainRpcs(actor);
            byte[] refusal = Assert.Single(rpcs);
            Assert.True(AbilityRefusals.TryDecode(refusal, out var decoded));
            Assert.Equal(12u, decoded.AbilityID);
            Assert.Equal(AbilityRefusals.DisabledByVirus, decoded.ErrorID);
            Assert.Equal(2000, AbilityHandler.CurrentInnerStrength(actor));
        }
        finally
        {
            TimedEffects.Clear(TimedEffects.ForPlayer(actor));
            WorldServer.Clients = oldClients;
            WorldServer.mobs = oldMobs;
            Store.currentClient = oldCurrent;
            Store.world = oldWorld;
        }
    }

    [Fact]
    public void FriendlySupportAndResurrectionRefusalsEmitExactStockErrorIds()
    {
        var caster = MakeClient(9202, "HealerOne", 17000, 495, 6400, org: 1, pvp: true);
        var enemy = MakeClient(9203, "HostileOne", 17200, 495, 6400, org: 2, pvp: true);
        var farFriend = MakeClient(9204, "FarFriend", 19500, 495, 6400, org: 1, pvp: true); // 25 m > 20 m Repair RSI range
        var nearFriend = MakeClient(9205, "NearFriend", 17200, 495, 6500, org: 1, pvp: true);

        var oldClients = WorldServer.Clients;
        var oldMobs = WorldServer.mobs;
        var oldCurrent = Store.currentClient;
        var oldWorld = Store.world;
        try
        {
            WorldServer.Clients = new();
            WorldServer.mobs = new();
            WorldServer.Clients["caster"] = caster;
            WorldServer.Clients["enemy"] = enemy;
            WorldServer.Clients["far"] = farFriend;
            WorldServer.Clients["near"] = nearFriend;
            Store.currentClient = caster;
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));

            var enemyView = caster.viewMan.addView(enemy.playerData.getEntityId(), 12);
            enemyView.viewCreated = true; enemyView.spawnId = 3;
            var farView = caster.viewMan.addView(farFriend.playerData.getEntityId(), 12);
            farView.viewCreated = true; farView.spawnId = 4;
            var nearView = caster.viewMan.addView(nearFriend.playerData.getEntityId(), 12);
            nearView.viewCreated = true; nearView.spawnId = 5;
            var npcView = caster.viewMan.addView(0x99999UL, 592);
            npcView.viewCreated = true; npcView.spawnId = 6;

            void ExpectRefusal(ushort ability, ushort viewId, uint spawnId, uint expectedReason)
            {
                caster.playerData.lastAbilityTime = 0;
                DrainRpcs(caster);
                byte[] req = Request(ability, viewId, (ushort)spawnId);
                new AbilityHandler().ProcessAbility(ref req);
                var rpcs = DrainRpcs(caster);
                byte[] packet = Assert.Single(rpcs); // single 80 ba, zero synthetic BROADCAST 2e
                Assert.True(AbilityRefusals.TryDecode(packet, out var rec));
                Assert.Equal((uint)ability, rec.AbilityID);
                Assert.Equal(expectedReason, rec.ErrorID);
            }

            // Repair RSI (77): hostile player -> 28, far friend -> 34, NPC -> 24
            ExpectRefusal(77, enemyView.ViewID, enemyView.spawnId, AbilityRefusals.NotFriendlyTarget);
            ExpectRefusal(77, farView.ViewID, farView.spawnId, AbilityRefusals.TargetOutOfRange);
            ExpectRefusal(77, npcView.ViewID, npcView.spawnId, AbilityRefusals.InvalidTarget);

            // Rejuvenate (416): living friend -> 29, hostile corpse -> 29, dead friend out of range -> 34
            ExpectRefusal(416, nearView.ViewID, nearView.spawnId, AbilityRefusals.NotDeadFriendlyTarget);
            enemy.playerData.isDead = true;
            ExpectRefusal(416, enemyView.ViewID, enemyView.spawnId, AbilityRefusals.NotDeadFriendlyTarget);
            farFriend.playerData.isDead = true;
            ExpectRefusal(416, farView.ViewID, farView.spawnId, AbilityRefusals.TargetOutOfRange);
        }
        finally
        {
            WorldServer.Clients = oldClients;
            WorldServer.mobs = oldMobs;
            Store.currentClient = oldCurrent;
            Store.world = oldWorld;
        }
    }

    [Fact]
    public void MasterShadowDrainShortfallEmitsStock0xc60020b4Line()
    {
        var actor = MakeClient(9206, "ShadowSpy", 17000, 495, 6400);
        actor.playerInstance.InnerStrengthAvailable.setValue((ushort)10); // shortfall = 25 - 10 = 15
        try
        {
            var state = Stealth.Begin(actor, Stealth.Defs[Stealth.MasterShadowAbility], 50);
            Assert.NotNull(state);
            DrainRpcs(actor);

            DelayedActions.RunDue(state.Started + Stealth.ShadowDrainSeconds + 0.1);
            Assert.Null(Stealth.Current(actor));

            var rpcs = DrainRpcs(actor);
            byte[] drainLine = Assert.Single(rpcs, b =>
                b.Length >= 25 && b[0] == 0x81 && b[1] == 0x67 &&
                BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(6)) == AbilityAuras.DrainDeactivated);
            Assert.Equal((byte)1, drainLine[10]);
            Assert.Equal((uint)Stealth.MasterShadowAbility, BinaryPrimitives.ReadUInt32LittleEndian(drainLine.AsSpan(11)));
            Assert.Equal(AbilityMessages.TypeAbility, drainLine[22]);
            ushort valAt = BinaryPrimitives.ReadUInt16LittleEndian(drainLine.AsSpan(19));
            Assert.Equal((ushort)1, BinaryPrimitives.ReadUInt16LittleEndian(drainLine.AsSpan(valAt)));
            Assert.Equal(15, BinaryPrimitives.ReadInt32LittleEndian(drainLine.AsSpan(valAt + 2)));
        }
        finally
        {
            Stealth.Cleared(actor);
        }
    }

    [Fact]
    public void NativeQaModePlanIsReadOnlyAndFitsLevel50Memory()
    {
        var plan = new AbilityStockRefusalsMode().Plan;
        Assert.False(plan.DevCommands);
        Assert.False(plan.GmCharacter110);
        Assert.False(plan.FixedCallbackRolls);
        Assert.InRange(plan.Abilities.Sum(AbilityMemory.Cost), 1, AbilityMemory.ForLevel(50));
    }
}
