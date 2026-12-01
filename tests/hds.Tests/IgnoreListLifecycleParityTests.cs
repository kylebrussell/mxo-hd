using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.databases;
using hds.databases.interfaces;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("ChatAddress")]
public class IgnoreListLifecycleParityTests
{
    private const uint OwnerId = 96201;
    private const uint FriendId = 96202;

    private sealed class FakeIgnoreDb : IgnoreListDb
    {
        public List<string> ListedHandles { get; set; } = new();
        public Func<uint, string, bool> OnRemove { get; set; } = (_, _) => false;

        public override List<string> List(uint charId) => new(ListedHandles);
        public override void Add(uint charId, string handle) { }
        public override bool Remove(uint charId, string handle) => OnRemove(charId, handle);
    }

    public class FriendListWorldDbProxy : DispatchProxy
    {
        public ArrayList Friends { get; set; } = new();

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name == nameof(IWorldDBHandler.FetchFriendList))
                return Friends;
            Type ret = targetMethod?.ReturnType ?? typeof(void);
            return ret.IsValueType && ret != typeof(void) ? Activator.CreateInstance(ret) : null;
        }
    }

    private static WorldClient MakeClient(uint charId, string handle)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, new WorldSendFence());
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("flushLock", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, new object());
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setOnWorld(true);
        client.playerData.setUDPSessionEstablished(true);
        client.playerData.setDistrictId(1);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.messageQueue = new MessageQueue();
        client.viewMan = new ViewManager();
        client.Alive = true;
        return client;
    }

    private static List<byte[]> DrainRpcs(WorldClient client)
    {
        var list = client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => m.content.AsSpan((m.content[0] & 0x80) != 0 ? 2 : 1).ToArray())
            .ToList();
        client.messageQueue.RPCMessagesQueue.Clear();
        return list;
    }

    private static byte[] BuildIgnoreEditPayload(string address)
    {
        byte[] bytes = Encoding.ASCII.GetBytes(address);
        var buf = new List<byte> { 0x04, 0x00 };
        buf.AddRange(BitConverter.GetBytes((ushort)(bytes.Length + 1)));
        buf.AddRange(bytes);
        buf.Add(0);
        return buf.ToArray();
    }

    private static string ReadSizedAtOffset(byte[] rpc, int offsetFieldIndex)
    {
        ushort off = BitConverter.ToUInt16(rpc, offsetFieldIndex);
        ushort len = BitConverter.ToUInt16(rpc, off);
        return Encoding.UTF8.GetString(rpc, off + 2, len).TrimEnd('\0');
    }

    [Fact]
    public void SendInitialSocialLists_SendsIgnoreListBeforeBuddyListAndOnlineNotices()
    {
        var oldDb = IgnoreListHandler.Db;
        var oldWorld = ChatAddress.WorldName;
        var oldDbManager = Store.dbManager;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();
        var savedClients = new Dictionary<string, WorldClient>(WorldServer.Clients);

        var owner = MakeClient(OwnerId, "IgnoreOwner");
        var friend = MakeClient(FriendId, "QAFriend");
        try
        {
            ChatAddress.WorldName = "Test";
            IgnoreListHandler.Db = new FakeIgnoreDb { ListedHandles = new List<string> { "QAFriend" } };

            var worldDb = DispatchProxy.Create<IWorldDBHandler, FriendListWorldDbProxy>();
            ((FriendListWorldDbProxy)(object)worldDb).Friends = new ArrayList
            {
                new Hashtable { ["handle"] = "QAFriend", ["is_online"] = 1, ["friendId"] = FriendId }
            };
            var dbManager = (DatabaseManager)RuntimeHelpers.GetUninitializedObject(typeof(DatabaseManager));
            dbManager.WorldDbHandler = worldDb;
            Store.dbManager = dbManager;

            WorldServer.Clients.Clear();
            WorldServer.Clients["owner"] = owner;
            WorldServer.Clients["friend"] = friend;

            PlayerHandler.SendInitialSocialLists(owner);
            List<byte[]> rpcs = DrainRpcs(owner);

            int idxIgnoreListed = rpcs.FindIndex(r => r.Length >= 8 && r[0] == 0x80 && r[1] == 0xe1 &&
                BitConverter.ToUInt32(r, 4) == IgnoreListPackets.Listed);
            int idxBuddyListed = rpcs.FindIndex(r => r.Length >= 8 && r[0] == 0x80 && r[1] == 0xd7 &&
                BitConverter.ToUInt32(r, 4) == (0x8e000000u | SocialPackets.FriendOnlineListed));
            int idxBuddyOnline = rpcs.FindIndex(r => r.Length >= 2 && r[0] == 0x80 && r[1] == 0xde);

            Assert.True(idxIgnoreListed >= 0, "Expected silent 80 e1 (0x8e00003d) on login");
            Assert.True(idxBuddyListed >= 0, "Expected 80 d7 (FriendOnlineListed) on login");
            Assert.True(idxBuddyOnline >= 0, "Expected 80 de (FriendOnline) on login");
            // client.dll On80d7 (0x62255a45) and On80de (0x622565cb) check ignoreMap to keep ignored buddies
            // out of Online/Offline rows and suppress buddy online notices.
            Assert.True(idxIgnoreListed < idxBuddyListed, "80 e1 Listed must precede 80 d7 Buddy Listed");
            Assert.True(idxIgnoreListed < idxBuddyOnline, "80 e1 Listed must precede 80 de FriendOnline");
            Assert.DoesNotContain(rpcs, r => r.Length >= 8 && r[0] == 0x80 && r[1] == 0xe1 &&
                BitConverter.ToUInt32(r, 4) == IgnoreListPackets.Success);
            Assert.Equal("SOE+MXO+Test+QAFriend", ReadSizedAtOffset(rpcs[idxIgnoreListed], 2));
            Assert.True(IgnoreFilter.Ignores(owner, "QAFriend"));
        }
        finally
        {
            IgnoreFilter.RemovePlayer(OwnerId);
            IgnoreListHandler.Db = oldDb;
            ChatAddress.WorldName = oldWorld;
            Store.dbManager = oldDbManager;
            WorldServer.Clients.Clear();
            foreach (var kv in savedClients) WorldServer.Clients[kv.Key] = kv.Value;
        }
    }

    [Fact]
    public void IgnoreFilter_FastRelogLateReapOfOldSessionDoesNotWipeNewSessionIgnores()
    {
        var oldSession = MakeClient(OwnerId, "IgnoreOwner");
        var newSession = MakeClient(OwnerId, "IgnoreOwner");
        try
        {
            IgnoreFilter.RemovePlayer(OwnerId);
            int baseline = IgnoreFilter.TrackedCharacterCount;

            IgnoreFilter.Load(oldSession, new[] { "QAFriend", "QAOther" });
            Assert.True(IgnoreFilter.Ignores(oldSession, "QAFriend"));

            // New session logs in and loads its ignore list before ViewVisibleThread reaps oldSession.
            IgnoreFilter.Load(newSession, new[] { "QAFriend", "QAOther" });
            IgnoreFilter.RemovePlayer(oldSession);

            Assert.True(IgnoreFilter.Ignores(newSession, "QAFriend"));
            Assert.True(IgnoreFilter.Ignores(newSession, "QAOther"));
            Assert.Equal(baseline + 1, IgnoreFilter.TrackedCharacterCount);

            // When newSession itself disconnects, its entry is evicted cleanly.
            IgnoreFilter.RemovePlayer(newSession);
            Assert.False(IgnoreFilter.Ignores(newSession, "QAFriend"));
            Assert.Equal(baseline, IgnoreFilter.TrackedCharacterCount);
        }
        finally
        {
            IgnoreFilter.RemovePlayer(OwnerId);
        }
    }

    [Fact]
    public void IgnoreFilter_FastRelogAddBeforeLateReapPreservesNewSessionIgnores()
    {
        var oldSession = MakeClient(OwnerId, "IgnoreOwner");
        var newSession = MakeClient(OwnerId, "IgnoreOwner");
        try
        {
            IgnoreFilter.RemovePlayer(OwnerId);
            IgnoreFilter.Load(oldSession, new[] { "QAFriend" });

            // New session adds an ignore before oldSession is reaped; ownership transfers to newSession.
            IgnoreFilter.Add(newSession, "QAOther");
            IgnoreFilter.RemovePlayer(oldSession);

            Assert.True(IgnoreFilter.Ignores(newSession, "QAOther"));
            IgnoreFilter.RemovePlayer(newSession);
            Assert.False(IgnoreFilter.Ignores(newSession, "QAOther"));
        }
        finally
        {
            IgnoreFilter.RemovePlayer(OwnerId);
        }
    }

    [Fact]
    public void ProcessRemove_CanonicalizesReplyNameWhenStoredMissingFromFilter()
    {
        var oldDb = IgnoreListHandler.Db;
        var oldCanonical = IgnoreListHandler.CanonicalHandle;
        var oldWorld = ChatAddress.WorldName;
        var owner = MakeClient(OwnerId, "IgnoreOwner");
        try
        {
            IgnoreFilter.RemovePlayer(OwnerId);
            ChatAddress.WorldName = "Test";
            IgnoreListHandler.Db = new FakeIgnoreDb { OnRemove = (_, _) => true };
            IgnoreListHandler.CanonicalHandle = handle =>
                string.Equals(handle, "qafriend", StringComparison.OrdinalIgnoreCase) ? "QAFriend" : null;

            IgnoreListHandler.ProcessRemove(owner, BuildIgnoreEditPayload("SOE+MXO+OtherWorld+qafriend"));
            byte[] reply = Assert.Single(DrainRpcs(owner));
            Assert.Equal(0x80, reply[0]);
            Assert.Equal(0xe3, reply[1]);
            Assert.Equal(IgnoreListPackets.Success, BitConverter.ToUInt32(reply, 4));
            Assert.Equal("SOE+MXO+Test+QAFriend", ReadSizedAtOffset(reply, 2));
        }
        finally
        {
            IgnoreFilter.RemovePlayer(OwnerId);
            IgnoreListHandler.Db = oldDb;
            IgnoreListHandler.CanonicalHandle = oldCanonical;
            ChatAddress.WorldName = oldWorld;
        }
    }
}
