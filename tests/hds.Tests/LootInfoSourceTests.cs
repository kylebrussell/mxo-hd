using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.databases;
using hds.databases.interfaces;
using hds.shared;

namespace hds.Tests;

[CollectionDefinition("LootInfoSource", DisableParallelization = true)]
public class LootInfoSourceCollection {}

/// <summary>Corpse Take All's cash records (docs/LOOT-INFO.md): 80 e7 +Info then 80 e4 total, source 0x17.</summary>
[Collection("LootInfoSource")]
public class LootInfoSourceTests
{
    [Fact]
    public void CreditedInfoMatchesTheRetailRecords()
    {
        // actions_combat_marketplace_abilitychangecoder.log 10:28:50, Take All of a corpse holding 15,860 Info:
        // 0e 80 e7 f4 3d 00 00 00 00 00 00 17 00 00 00, then 0a 80 e4 7a 8d 78 00 17 00 00 00 (7,900,538).
        var records = ServerPackets.BuildCorpseInfo(15860, 7900538);
        Assert.Equal("80e47a8d780017000000", Convert.ToHexString(records[1]).ToLowerInvariant());
        Assert.Equal("80e7f43d00000000000017000000", Convert.ToHexString(records[0]).ToLowerInvariant());
        Assert.Equal(2, records.Count);
    }

    [Fact]
    public void NothingCreditedSendsOnlyTheTotal()
    {
        // Vector_abilityloadoutchange.log: a Take All that credited no Info sent 0a 80 e4 d3 0a 34 00 17 00 00 00 alone.
        var records = ServerPackets.BuildCorpseInfo(0, 0x340ad3);
        Assert.Equal("80e4d30a340017000000", Convert.ToHexString(Assert.Single(records)).ToLowerInvariant());
    }

    [Fact]
    public void TheClientWordsSource0x17AsSearchingABody() => Assert.Equal(0x17u, ServerPackets.InfoReasonSearchBody);

    [Fact]
    public void MissionCorpseTakeAllSends80e7And80e4WithSource0x17()
    {
        var oldDb = Store.dbManager;
        var oldWorld = Store.world;
        try
        {
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
            var db = (DatabaseManager)RuntimeHelpers.GetUninitializedObject(typeof(DatabaseManager));
            var proxy = DispatchProxy.Create<IWorldDBHandler, MissionLootDbProxy>();
            ((MissionLootDbProxy)(object)proxy).CreditInfo = 2500;
            ((MissionLootDbProxy)(object)proxy).StartingInfo = 10000;
            db.WorldDbHandler = proxy;
            Store.dbManager = db;

            var mission = new Mission { id = 101213, title = "Mission Corpse Loot" };
            mission.phases.Add(new MissionPhase());
            var progress = new MissionProgress(mission);

            var client = MissionOpenFloorAdmissionRegressionTests.Client();
            client.playerData.activeMission = mission;
            client.playerData.missionProgress = progress;
            client.playerData.missionInstanceCounter = 1;
            client.playerData.missionCheckpointLoaded = true;
            client.playerData.missionCheckpoint = "{}";
            client.playerData.setCharID(1001);
            client.playerData.setOnWorld(true);
            client.playerData.setInfo(10000);
            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(1000, 500, 1000));
            typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
                .SetValue(client, Environment.TickCount64 + 60_000);

            var mob = new Mob();
            mob.setEntityId(12345);
            mob.setDistrict(1);
            mob.setName("Mission Hostile");
            mob.setRsiHex("01020304");
            mob.setLevel(10);
            mob.setHealthM(100);
            mob.setHealthC(0);
            mob.setIsDead(true);
            mob.setIsSpawned(true);
            mob.MissionDeathSettled = true;
            mob.MissionPersistenceId = "hostile-1";
            mob.setXPos(1000);
            mob.setYPos(500);
            mob.setZPos(1000);
            client.playerData.missionMobs.Add(mob);

            client.playerData.loot.Add(mob, 2500, 0, Array.Empty<uint>());
            Assert.NotNull(client.playerData.loot.Select(mob.getEntityId()));

            Assert.True(NpcLoot.TryTakeAll(client));

            var rpcs = client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>().Select(m => m.content[1..]).ToList();
            var delta = Assert.Single(rpcs, r => r.Length == 14 && r[0] == 0x80 && r[1] == 0xe7);
            var total = Assert.Single(rpcs, r => r.Length == 10 && r[0] == 0x80 && r[1] == 0xe4);
            Assert.True(rpcs.IndexOf(delta) < rpcs.IndexOf(total));
            Assert.Equal(2500L, BitConverter.ToInt64(delta, 2));
            Assert.Equal(ServerPackets.InfoReasonSearchBody, BitConverter.ToUInt32(delta, 10));
            Assert.Equal(12500u, BitConverter.ToUInt32(total, 2));
            Assert.Equal(ServerPackets.InfoReasonSearchBody, BitConverter.ToUInt32(total, 6));
        }
        finally
        {
            Store.dbManager = oldDb;
            Store.world = oldWorld;
        }
    }

    public class MissionLootDbProxy : DispatchProxy
    {
        public uint CreditInfo;
        public long StartingInfo;
        private bool credited;

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name == nameof(IWorldDBHandler.CommitActiveMission))
            {
                uint delta = credited ? 0 : CreditInfo;
                credited = true;
                return new MissionAccountUpdate
                {
                    InfoCredited = delta,
                    InfoTotal = StartingInfo + CreditInfo
                };
            }

            if (targetMethod?.ReturnType != null && targetMethod.ReturnType != typeof(void) && targetMethod.ReturnType.IsValueType)
            {
                return Activator.CreateInstance(targetMethod.ReturnType);
            }

            return null;
        }
    }
}
