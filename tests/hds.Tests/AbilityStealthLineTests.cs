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
public sealed class AbilityStealthLineTests
{
    private sealed record Decoded8167(uint StringId, byte Flag, uint Ability, uint AbilityObject, byte Type,
        string Caster, string Target, int[] Values);

    private static WorldClient MakeClient(uint charId, string handle, double x, double y, double z,
        byte yaw = 0, byte org = 1, bool pvp = true)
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
        c.playerInstance.YawInterval.setValue(yaw);
        c.playerInstance.NoiseLevel.setValue((byte)0);
        c.playerInstance.StealthAwareness.setValue((byte)1);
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

    [Fact]
    public void DisguiseActivationLineMatchesRetailByteForByte()
    {
        // ProxyM2_m2_packets.log.txt:533083 (Warboy, ability 0x03ec = 1004 RSICaptureAbility, flag=1, type=0x08, values=[0])
        byte[] retailWarboy = Convert.FromHexString(
            "8167170020001600007c01ec03000000000000290000080700576172626f79000700576172626f7900010000000000");
        byte[] builtWarboy = AbilityMessages.AboutAbility(AbilityMessages.DisguiseActivated, true, 1004, "Warboy", "Warboy", 0);
        Assert.Equal(retailWarboy, builtWarboy);

        // Vector_abilityloadoutchange.log.txt:71752 (AfterWhoruNeo, ability 0x03ec = 1004, flag=1, type=0x08, values=[0])
        byte[] retailNeo = Convert.FromHexString(
            "8167170027001600007c01ec03000000000000370000080e00416674657257686f72754e656f000e00416674657257686f72754e656f00010000000000");
        byte[] builtNeo = AbilityMessages.AboutAbility(AbilityMessages.DisguiseActivated, true, 1004, "AfterWhoruNeo", "AfterWhoruNeo", 0);
        Assert.Equal(retailNeo, builtNeo);
    }

    [Fact]
    public void StealthActivationsEmitStockLinesAndSkipStringInitAbilities()
    {
        var actor = MakeClient(9101, "SpyActor", 17000, 495, 6400);
        try
        {
            // 1) Disguise (1114) -> 0x7c000016 [0]
            DrainRpcs(actor);
            Assert.NotNull(Stealth.Begin(actor, Stealth.Defs[AbilityDisguise.Ability], 50, 0x00000123));
            var disguiseLine = Assert.Single(LinesOf(DrainRpcs(actor)));
            Assert.Equal(AbilityMessages.DisguiseActivated, disguiseLine.StringId);
            Assert.Equal((byte)1, disguiseLine.Flag);
            Assert.Equal((uint)AbilityDisguise.Ability, disguiseLine.Ability);
            Assert.Equal(AbilityMessages.TypeAbility, disguiseLine.Type);
            Assert.Equal("SpyActor", disguiseLine.Caster);
            Assert.Equal("SpyActor", disguiseLine.Target);
            Assert.Equal(new[] { 0 }, disguiseLine.Values);

            // 2) Invisibility (1116) -> 0xc6000056 [0]
            Stealth.Cleared(actor);
            DrainRpcs(actor);
            Assert.NotNull(Stealth.Begin(actor, Stealth.Defs[Stealth.InvisibilityGrantAbility], 50));
            var invisLine = Assert.Single(LinesOf(DrainRpcs(actor)));
            Assert.Equal(AbilityMessages.InvisibilityActivated, invisLine.StringId);
            Assert.Equal((byte)1, invisLine.Flag);
            Assert.Equal((uint)Stealth.InvisibilityGrantAbility, invisLine.Ability);
            Assert.Equal(new[] { 0 }, invisLine.Values);

            // 3) Sneak (1111) -> 0x7c00000a [50, 0]
            Stealth.Cleared(actor);
            DrainRpcs(actor);
            var sneakState = Stealth.Begin(actor, Stealth.Defs[Stealth.SneakGrantAbility], 50);
            Assert.NotNull(sneakState);
            var sneakLine = Assert.Single(LinesOf(DrainRpcs(actor)));
            Assert.Equal(AbilityMessages.SneakActivated, sneakLine.StringId);
            Assert.Equal((byte)1, sneakLine.Flag);
            Assert.Equal((uint)Stealth.SneakGrantAbility, sneakLine.Ability);
            Assert.Equal(new[] { sneakState.StealthLevel, 0 }, sneakLine.Values);

            // 4) Master Shadow (1118) -> 0x7c000020 [25, 0]
            Stealth.Cleared(actor);
            DrainRpcs(actor);
            Assert.NotNull(Stealth.Begin(actor, Stealth.Defs[Stealth.MasterShadowAbility], 50));
            var shadowLine = Assert.Single(LinesOf(DrainRpcs(actor)));
            Assert.Equal(AbilityMessages.MasterShadowActivated, shadowLine.StringId);
            Assert.Equal((byte)1, shadowLine.Flag);
            Assert.Equal((uint)Stealth.MasterShadowAbility, shadowLine.Ability);
            Assert.Equal(new[] { Stealth.ShadowDrain, 0 }, shadowLine.Values);

            // 5) StringInit / silent stealth abilities (507, 1137, 186, 629) emit NO server activation 81 67
            foreach (ushort silent in new ushort[]
            {
                Stealth.EscapeAndEvasionAbility,
                Stealth.ConcealmentGrantAbility,
                Stealth.ImprovedSneakAbility,
                Stealth.InvisibilityImpartedAbility
            })
            {
                Stealth.Cleared(actor);
                DrainRpcs(actor);
                Assert.NotNull(Stealth.Begin(actor, Stealth.Defs[silent], 50));
                Assert.Empty(LinesOf(DrainRpcs(actor)));
            }
        }
        finally
        {
            Stealth.Cleared(actor);
        }
    }

    [Fact]
    public void NearEnemyDisguiseInvisibilityAndSelfImpartEmitStock8167WithSilent80Ba()
    {
        var spy = MakeClient(9102, "StealthSpy", 17000, 495, 6800, yaw: 128, org: 1, pvp: true);
        var watcher = MakeClient(9103, "EnemyWatch", 17000, 495, 6400, yaw: 0, org: 2, pvp: true);
        AbilityPassives.SetLoaded(spy, new (ushort, ushort)[]
        {
            (120, 50), (175, 50), (366, 50), (1114, 50), (1116, 50)
        });

        var oldClients = WorldServer.Clients;
        var oldMobs = WorldServer.mobs;
        var oldWorld = Store.world;
        try
        {
            WorldServer.Clients = new();
            WorldServer.mobs = new();
            WorldServer.Clients["spy"] = spy;
            WorldServer.Clients["watcher"] = watcher;
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));

            // 1) Disguise near enemy -> 0x7a00014a + silent 80 ba (10)
            string disguiseRefusal = Stealth.Refusal(spy, AbilityDisguise.Ability, 0, out uint dReason, out byte[] dMsg);
            Assert.NotNull(disguiseRefusal);
            Assert.Equal(AbilityRefusals.NoClientMessage, dReason);
            Assert.NotNull(dMsg);
            var dLine = Decode8167(dMsg);
            Assert.Equal(AbilityMessages.CantDisguiseNearEnemies, dLine.StringId);
            Assert.Equal((byte)1, dLine.Flag);
            Assert.Equal(0u, dLine.Ability);
            Assert.Equal("StealthSpy", dLine.Caster);
            Assert.Equal("EnemyWatch", dLine.Target);
            Assert.Equal(new[] { 0 }, dLine.Values);

            // 2) Invisibility near enemy -> 0x5e0000b0 + silent 80 ba (10)
            string invisRefusal = Stealth.Refusal(spy, Stealth.InvisibilityGrantAbility, 0, out uint iReason, out byte[] iMsg);
            Assert.NotNull(invisRefusal);
            Assert.Equal(AbilityRefusals.NoClientMessage, iReason);
            Assert.NotNull(iMsg);
            var iLine = Decode8167(iMsg);
            Assert.Equal(AbilityMessages.CantInvisibleNearEnemies, iLine.StringId);
            Assert.Equal((byte)1, iLine.Flag);
            Assert.Equal(0u, iLine.Ability);
            Assert.Equal("StealthSpy", iLine.Caster);
            Assert.Equal("EnemyWatch", iLine.Target);
            Assert.Equal(new[] { 0 }, iLine.Values);

            // 3) Impart Invisibility on self -> 0xc6001e19 + silent 80 ba (10)
            string impartRefusal = Stealth.Refusal(spy, Stealth.ImpartInvisibilityAbility, 2, out uint pReason, out byte[] pMsg);
            Assert.Equal("You cannot impart invisibility on yourself.", impartRefusal);
            Assert.Equal(AbilityRefusals.NoClientMessage, pReason);
            Assert.NotNull(pMsg);
            var pLine = Decode8167(pMsg);
            Assert.Equal(AbilityMessages.ImpartInvisibilitySelfFail, pLine.StringId);
            Assert.Equal((byte)1, pLine.Flag);
            Assert.Equal(0u, pLine.Ability);
            Assert.Equal("StealthSpy", pLine.Caster);
            Assert.Equal("", pLine.Target);
            Assert.Equal(new[] { 0 }, pLine.Values);
        }
        finally
        {
            WorldServer.Clients = oldClients;
            WorldServer.mobs = oldMobs;
            Store.world = oldWorld;
        }
    }

    [Fact]
    public void SneakDetectionEmitsStockRevealLinesToDetectorAndSneaker()
    {
        var sneaker = MakeClient(9104, "HiddenSpy", 17000, 495, 6650, yaw: 128, org: 1, pvp: true);
        var detector = MakeClient(9105, "EagleEye", 17000, 495, 6400, yaw: 0, org: 2, pvp: true);
        AbilityPassives.SetLoaded(sneaker, new (ushort, ushort)[] { (151, 50) });
        AbilityPassives.SetLoaded(detector, new (ushort, ushort)[] { (2, 50) });
        Assert.True(AbilityBuffs.Apply(detector, 293)); // SA = 1 + 12 + 80 = 93 -> deterministic catch at 4m

        var oldClients = WorldServer.Clients;
        var oldMobs = WorldServer.mobs;
        var oldWorld = Store.world;
        try
        {
            WorldServer.Clients = new();
            WorldServer.mobs = new();
            WorldServer.Clients["sneaker"] = sneaker;
            WorldServer.Clients["detector"] = detector;
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));

            // Player detection -> detector gets 0x7a00012e, sneaker gets 0x5e00005f
            var state = Stealth.Begin(sneaker, Stealth.Defs[Stealth.SneakGrantAbility], 50);
            Assert.NotNull(state);
            DrainRpcs(sneaker);
            DrainRpcs(detector);

            Assert.True(Stealth.DetectedByPlayer(sneaker, state));
            var casterLine = Assert.Single(LinesOf(DrainRpcs(detector)));
            Assert.Equal(AbilityMessages.SneakerRevealedCaster, casterLine.StringId);
            Assert.Equal((byte)1, casterLine.Flag);
            Assert.Equal(0u, casterLine.Ability);
            Assert.Equal("EagleEye", casterLine.Caster);
            Assert.Equal("HiddenSpy", casterLine.Target);
            Assert.Equal(new[] { 0 }, casterLine.Values);

            var targetLine = Assert.Single(LinesOf(DrainRpcs(sneaker)));
            Assert.Equal(AbilityMessages.SneakerRevealedTarget, targetLine.StringId);
            Assert.Equal((byte)0, targetLine.Flag);
            Assert.Equal(0u, targetLine.Ability);
            Assert.Equal("EagleEye", targetLine.Caster);
            Assert.Equal("HiddenSpy", targetLine.Target);
            Assert.Equal(new[] { 0 }, targetLine.Values);

            // NPC detection -> sneaker gets 0x5e00005f with NPC name as %2s
            Stealth.Cleared(sneaker);
            var npcSneak = Stealth.Begin(sneaker, Stealth.Defs[Stealth.SneakGrantAbility], 1);
            Assert.NotNull(npcSneak);
            DrainRpcs(sneaker);

            var mob = new Mob();
            mob.setName("Agent Watch");
            mob.setLevel(50);
            mob.CapturedStealthAwareness = 200;
            mob.setXPos(17000);
            mob.setYPos(495);
            mob.setZPos(6400);
            mob.setRotation(0);

            Assert.False(Stealth.IgnoredByNpcs(sneaker, new[] { (mob, 250.0) }, TimeUtils.GetSimTimeSeconds() + 10));
            Assert.Null(Stealth.Current(sneaker));
            var npcLine = Assert.Single(LinesOf(DrainRpcs(sneaker)));
            Assert.Equal(AbilityMessages.SneakerRevealedTarget, npcLine.StringId);
            Assert.Equal((byte)0, npcLine.Flag);
            Assert.Equal(0u, npcLine.Ability);
            Assert.Equal("Agent Watch", npcLine.Caster);
            Assert.Equal("HiddenSpy", npcLine.Target);
            Assert.Equal(new[] { 0 }, npcLine.Values);
        }
        finally
        {
            Stealth.Cleared(sneaker);
            AbilityBuffs.RemoveAll(detector);
            WorldServer.Clients = oldClients;
            WorldServer.mobs = oldMobs;
            Store.world = oldWorld;
        }
    }

    [Fact]
    public void NativeQaModePlanIsReadOnlyAndFitsLevel50Memory()
    {
        var plan = new AbilityStealthLinesMode().Plan;
        Assert.False(plan.DevCommands);
        Assert.False(plan.GmCharacter110);
        Assert.False(plan.FixedCallbackRolls);
        Assert.InRange(plan.Abilities.Sum(AbilityMemory.Cost), 1, AbilityMemory.ForLevel(50));
        Assert.DoesNotContain((ushort)1111, plan.Abilities);
        Assert.DoesNotContain((ushort)1114, plan.Abilities);
        Assert.DoesNotContain((ushort)1116, plan.Abilities);
        // The seeded disguise tool must be one whose AbilityPrerequisite is 1114 (data/ability_tools.json): GO 615 names
        // DisguiseAbility 120, so the stock client never sends a use request for it.
        string seed = string.Join(" ", plan.AfterLoadout);
        Assert.Contains("(110,1268,", seed);
        Assert.DoesNotContain("(110,615,", seed);
        Assert.True(AbilityStealthLinesMode.CountermeasuresRecast < TimeSpan.FromSeconds(30) &&
            AbilityStealthLinesMode.CountermeasuresRecast >= TimeSpan.FromSeconds(15), "293 is re-cast after its 15 s reuse and before its 30 s expiry");
    }
}
