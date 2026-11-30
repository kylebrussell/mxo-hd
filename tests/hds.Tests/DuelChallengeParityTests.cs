using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class DuelChallengeParityTests
{
    private static WorldClient MakeClient(uint charId, ulong entityId, string handle, uint districtId = 1,
        double x = 17000, double y = 495, double z = 2300)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.Alive = true;
        client.messageQueue = new MessageQueue();
        client.viewMan = new ViewManager();
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(entityId);
        client.playerData.setDistrictId(districtId);
        client.playerData.setOnWorld(true);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.CharacterID.setValue(charId);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, y, z));
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, TimeUtils.getUnixTimeUint32());
        return client;
    }

    private static List<byte[]> DrainRpcs(WorldClient client)
    {
        var records = new List<byte[]>();
        foreach (object entry in client.messageQueue.RPCMessagesQueue)
        {
            if (entry is SequencedMessage msg && msg.content != null && msg.content.Length > 1)
            {
                // Strip the 1-byte protocol/length prefix? Wait: addRpcMessage stores [len][rpc...] or raw?
                // Let's inspect exact record bytes starting from RPC opcode (first byte after 1-byte/2-byte length header).
                int offset = (msg.content[0] & 0x80) != 0 ? 2 : 1;
                byte[] rpc = new byte[msg.content.Length - offset];
                Array.Copy(msg.content, offset, rpc, 0, rpc.Length);
                records.Add(rpc);
            }
        }
        client.messageQueue.RPCMessagesQueue.Clear();
        return records;
    }

    private static void RegisterMutualViews(WorldClient a, WorldClient b, ushort aViewOfB = 4, uint aSpawnOfB = 1,
        ushort bViewOfA = 5, uint bSpawnOfA = 2)
    {
        a.viewMan.views.Add(new ClientView(12, aViewOfB, b.playerData.getEntityId())
        {
            spawnId = aSpawnOfB,
            viewCreated = true
        });
        b.viewMan.views.Add(new ClientView(12, bViewOfA, a.playerData.getEntityId())
        {
            spawnId = bSpawnOfA,
            viewCreated = true
        });
    }

    [Fact]
    public void DisabledDistrictsAndAcceptObstaclesCoverAllGuards()
    {
        Assert.True(DuelHandler.IsDuelDisabledDistrict((uint)MxOLocations.TUTORIAL));
        Assert.True(DuelHandler.IsDuelDisabledDistrict((uint)MxOLocations.LA));
        Assert.False(DuelHandler.IsDuelDisabledDistrict(1));

        Assert.Null(DuelHandler.AcceptObstacle(true, true, false, false, false, false, false, false, true, false));
        Assert.Equal(DuelPackets.FailUnavailable, DuelHandler.AcceptObstacle(false, true, false, false, false, false, false, false, true, false));
        Assert.Equal(DuelPackets.FailUnavailable, DuelHandler.AcceptObstacle(true, false, false, false, false, false, false, false, true, false));
        Assert.Equal(DuelPackets.FailUnavailable, DuelHandler.AcceptObstacle(true, true, false, false, false, false, false, false, false, false));
        Assert.Equal(DuelPackets.FailInCombat, DuelHandler.AcceptObstacle(true, true, true, false, false, false, false, false, true, false));
        Assert.Equal(DuelPackets.FailOnTeam, DuelHandler.AcceptObstacle(true, true, false, false, false, true, false, false, true, false));
        Assert.Equal(DuelPackets.FailAlreadyDueling, DuelHandler.AcceptObstacle(true, true, false, false, false, false, true, false, true, false));
        Assert.Equal(DuelPackets.FailTooFar, DuelHandler.AcceptObstacle(true, true, false, false, false, false, false, false, true, true));
    }

    [Fact]
    public void TutorialDistrictRefusesChallengeWithFailDisabled()
    {
        var challenger = MakeClient(88101, 8810101, "DuelTutA", districtId: (uint)MxOLocations.TUTORIAL);
        var target = MakeClient(88102, 8810202, "DuelTutB", districtId: (uint)MxOLocations.TUTORIAL, x: 17120);
        try
        {
            RegisterMutualViews(challenger, target);
            uint handle = DuelPackets.Handle(4, 1);
            DuelHandler.ProcessChallenge(challenger, BitConverter.GetBytes(handle));

            var rpcs = DrainRpcs(challenger);
            Assert.Single(rpcs);
            Assert.Equal(0x53, rpcs[0][0]);
            Assert.Equal(DuelPackets.FailDisabled, rpcs[0][1]);
            Assert.Equal(0, rpcs[0][2]);
            Assert.Empty(DrainRpcs(target));
        }
        finally
        {
            DuelHandler.ClearStateForTesting(challenger);
            DuelHandler.ClearStateForTesting(target);
        }
    }

    [Fact]
    public void ExpiredChallengeAndWrongHandleAreRejectedWithoutStartingDuel()
    {
        var challenger = MakeClient(88103, 8810301, "DuelExpA");
        var target = MakeClient(88104, 8810402, "DuelExpB", x: 17120);
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();
        var saved = new Dictionary<string, WorldClient>(WorldServer.Clients);
        try
        {
            lock (WorldServer.Clients)
            {
                WorldServer.Clients["duel-exp-a"] = challenger;
                WorldServer.Clients["duel-exp-b"] = target;
            }
            RegisterMutualViews(challenger, target);
            uint challengerHandle = PvpCombat.HandleOf(target, challenger);

            // 1. Fresh challenge + wrong handle in 52 -> refused with FailUnavailable, real challenge stays intact
            DuelHandler.RecordChallengeForTesting(challenger, target, TimeUtils.GetSimTimeSeconds());
            byte[] wrongAccept = new byte[6];
            BitConverter.GetBytes(challengerHandle + 1).CopyTo(wrongAccept, 0);
            wrongAccept[4] = 1;
            DuelHandler.ProcessResponse(target, wrongAccept);

            var targetRpcs = DrainRpcs(target);
            Assert.Single(targetRpcs);
            Assert.Equal(0x53, targetRpcs[0][0]);
            Assert.Equal(DuelPackets.FailUnavailable, targetRpcs[0][1]);
            Assert.Null(DuelHandler.DuelOf(target));

            // 2. Replace with an already-expired challenge -> accepting immediately expires and refuses
            DuelHandler.ClearStateForTesting(challenger);
            DuelHandler.RecordChallengeForTesting(challenger, target, TimeUtils.GetSimTimeSeconds() - DuelHandler.ChallengeSeconds - 5);
            byte[] validAccept = new byte[6];
            BitConverter.GetBytes(challengerHandle).CopyTo(validAccept, 0);
            validAccept[4] = 1;
            DuelHandler.ProcessResponse(target, validAccept);

            targetRpcs = DrainRpcs(target);
            Assert.Single(targetRpcs);
            Assert.Equal(0x53, targetRpcs[0][0]);
            Assert.Equal(DuelPackets.FailUnavailable, targetRpcs[0][1]);
            Assert.Null(DuelHandler.DuelOf(target));

            var challengerRpcs = DrainRpcs(challenger);
            Assert.Single(challengerRpcs);
            Assert.Equal(0x53, challengerRpcs[0][0]);
            Assert.Equal(DuelPackets.FailUnknownOrDeclined, challengerRpcs[0][1]);
        }
        finally
        {
            DuelHandler.ClearStateForTesting(challenger);
            DuelHandler.ClearStateForTesting(target);
            lock (WorldServer.Clients)
            {
                WorldServer.Clients.Clear();
                foreach (var kv in saved) WorldServer.Clients[kv.Key] = kv.Value;
            }
        }
    }

    [Fact]
    public void AcceptingOutOfRangeRefusesCleanly()
    {
        var challenger = MakeClient(88105, 8810501, "DuelFarA", x: 17000, z: 2300);
        var target = MakeClient(88106, 8810602, "DuelFarB", x: 17000, z: 6400); // 41 m away (> 30 m ChallengeMetres)
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();
        var saved = new Dictionary<string, WorldClient>(WorldServer.Clients);
        try
        {
            lock (WorldServer.Clients)
            {
                WorldServer.Clients["duel-far-a"] = challenger;
                WorldServer.Clients["duel-far-b"] = target;
            }
            RegisterMutualViews(challenger, target);
            uint challengerHandle = PvpCombat.HandleOf(target, challenger);

            DuelHandler.RecordChallengeForTesting(challenger, target, TimeUtils.GetSimTimeSeconds());
            byte[] accept = new byte[6];
            BitConverter.GetBytes(challengerHandle).CopyTo(accept, 0);
            accept[4] = 1;
            DuelHandler.ProcessResponse(target, accept);

            var targetRpcs = DrainRpcs(target);
            var challengerRpcs = DrainRpcs(challenger);
            Assert.Single(targetRpcs);
            Assert.Equal(0x53, targetRpcs[0][0]);
            Assert.Equal(DuelPackets.FailTooFar, targetRpcs[0][1]);
            Assert.Single(challengerRpcs);
            Assert.Equal(0x53, challengerRpcs[0][0]);
            Assert.Equal(DuelPackets.FailTooFar, challengerRpcs[0][1]);
            Assert.Null(DuelHandler.DuelOf(target));
            Assert.Null(DuelHandler.DuelOf(challenger));
        }
        finally
        {
            DuelHandler.ClearStateForTesting(challenger);
            DuelHandler.ClearStateForTesting(target);
            lock (WorldServer.Clients)
            {
                WorldServer.Clients.Clear();
                foreach (var kv in saved) WorldServer.Clients[kv.Key] = kv.Value;
            }
        }
    }
}
