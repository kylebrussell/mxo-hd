using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.resources.gameobjects;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class PlayerViewNoticesTests
{
    private static WorldServer CreateWorldStub()
    {
        var world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
        world.objMan = new ObjectManager();
        return world;
    }

    private static WorldClient CreateUnconnectedClient(uint charId, string handle, ulong entityId)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.messageQueue = new MessageQueue();
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(entityId);
        client.playerData.setDistrictId(1);
        client.playerData.setOnWorld(true);
        client.playerData.setRsiValues(new int[22]);
        client.viewMan = new ViewManager();
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.CharacterID.setValue(charId);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(17000, 495, 2300));
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, Environment.TickCount64);
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, TimeUtils.getUnixTimeUint32());
        return client;
    }

    private static string QueuedRpcText(WorldClient client)
    {
        var sb = new StringBuilder();
        foreach (object entry in client.messageQueue.RPCMessagesQueue)
        {
            if (entry is SequencedMessage msg && msg.content != null && msg.content.Length > 1)
            {
                sb.AppendLine(Encoding.Latin1.GetString(msg.content, 1, msg.content.Length - 1));
            }
        }
        return sb.ToString();
    }

    [Fact]
    public void ApplyPlayerViewActionsSuppressesSpawnAndDespawnDebugNoticesByDefault()
    {
        Assert.False(DebugChat.Enabled);
        WorldServer? previousWorld = Store.world;
        try
        {
            Store.world = CreateWorldStub();
            WorldClient observer = CreateUnconnectedClient(101, "Observer", 1001UL);
            WorldClient other = CreateUnconnectedClient(102, "Walker", 1002UL);
            ClientView view = observer.viewMan.addView(other.playerData.getEntityId(), 12);
            var clientsByEntity = new Dictionary<ulong, WorldClient>
            {
                [observer.playerData.getEntityId()] = observer,
                [other.playerData.getEntityId()] = other
            };

            // 1. Spawn player view: creates view & queues spawn object packet, emits ZERO broadcast chat RPCs.
            WorldThreads.ApplyPlayerViewActions(
                observer,
                clientsByEntity,
                new List<(WorldClient, ClientView)> { (other, view) },
                null);

            Assert.True(view.viewCreated);
            Assert.NotEmpty(observer.messageQueue.ObjectMessagesQueue);
            Assert.Empty(observer.messageQueue.RPCMessagesQueue);

            // 2. Delete player view while other client is still online (left view range): emits ZERO modal RPCs.
            observer.messageQueue.ObjectMessagesQueue.Clear();
            WorldThreads.ApplyPlayerViewActions(
                observer,
                clientsByEntity,
                null,
                new List<ClientView> { view });

            Assert.Null(observer.viewMan.getViewById(view.ViewID));
            Assert.NotEmpty(observer.messageQueue.ObjectMessagesQueue);
            Assert.Empty(observer.messageQueue.RPCMessagesQueue);

            // 3. Delete player view when other client already disconnected (absent from clientsByEntity): emits ZERO modal RPCs.
            ClientView disconnectedView = observer.viewMan.addView(9999UL, 12);
            disconnectedView.viewCreated = true;
            observer.messageQueue.ObjectMessagesQueue.Clear();
            WorldThreads.ApplyPlayerViewActions(
                observer,
                clientsByEntity,
                null,
                new List<ClientView> { disconnectedView });

            Assert.Null(observer.viewMan.getViewById(disconnectedView.ViewID));
            Assert.NotEmpty(observer.messageQueue.ObjectMessagesQueue);
            Assert.Empty(observer.messageQueue.RPCMessagesQueue);
        }
        finally
        {
            Store.world = previousWorld;
        }
    }

    [Fact]
    public void ApplyPlayerViewActionsEmitsDiagnosticNoticesWhenDebugChatIsEnabled()
    {
        WorldServer? previousWorld = Store.world;
        try
        {
            Store.world = CreateWorldStub();
            WorldClient observer = CreateUnconnectedClient(101, "Observer", 1001UL);
            WorldClient other = CreateUnconnectedClient(102, "Walker", 1002UL);
            ClientView view = observer.viewMan.addView(other.playerData.getEntityId(), 12);
            var clientsByEntity = new Dictionary<ulong, WorldClient>
            {
                [observer.playerData.getEntityId()] = observer,
                [other.playerData.getEntityId()] = other
            };

            WorldThreads.ApplyPlayerViewActions(
                observer,
                clientsByEntity,
                new List<(WorldClient, ClientView)> { (other, view) },
                null,
                emitDebugChat: true);
            Assert.Contains("jacked in", QueuedRpcText(observer), StringComparison.OrdinalIgnoreCase);

            observer.messageQueue.RPCMessagesQueue.Clear();
            WorldThreads.ApplyPlayerViewActions(
                observer,
                clientsByEntity,
                null,
                new List<ClientView> { view },
                emitDebugChat: true);
            Assert.Contains("jacked out!", QueuedRpcText(observer), StringComparison.OrdinalIgnoreCase);
        }
        finally
        {
            Store.world = previousWorld;
        }
    }
}
