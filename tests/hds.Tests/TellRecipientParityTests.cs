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

[Collection("ChatAddress")]
public class TellRecipientParityTests
{
    private const uint AliceId = 920001, BobId = 920002;

    private static WorldClient MakePlayer(uint charId, string handle)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(c, new WorldSendFence());
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(true);
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue(handle);
        c.messageQueue = new MessageQueue();
        c.viewMan = new ViewManager();
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(c, long.MaxValue);
        return c;
    }

    private static List<byte[]> Rpcs(WorldClient c) =>
        c.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>().Select(m => m.content.Skip(1).ToArray()).ToList();

    private static byte[] Sized(string text)
    {
        byte[] bytes = Encoding.ASCII.GetBytes(text);
        return BitConverter.GetBytes((ushort)(bytes.Length + 1)).Concat(bytes).Append((byte)0).ToArray();
    }

    private static byte[] TellBody(string targetAddress, string text, byte counter)
    {
        byte[] name = Sized(targetAddress), body = Sized(text);
        ushort nameAt = 7, textAt = (ushort)(nameAt + name.Length);
        return BitConverter.GetBytes(nameAt).Concat(BitConverter.GetBytes(textAt)).Concat(new byte[] { 0, counter })
            .Concat(name).Concat(body).ToArray();
    }

    [Fact]
    public void ForeignAndMalformedTellAddressesAreRefusedWithoutLeakingToLocalPlayer()
    {
        var oldClient = Store.currentClient;
        string oldWorld = ChatAddress.WorldName;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();
        var saved = new Dictionary<string, WorldClient>(WorldServer.Clients);
        var alice = MakePlayer(AliceId, "Alice");
        var bob = MakePlayer(BobId, "Bob");
        try
        {
            ChatAddress.WorldName = "Recursion";
            WorldServer.Clients.Clear();
            WorldServer.Clients["a"] = alice;
            WorldServer.Clients["b"] = bob;
            Store.currentClient = alice;

            string[] badAddresses =
            {
                "SOE+MXO+Vector+Bob",
                "Vector.Bob",
                "Other+MXO+Recursion+Bob",
                "SOE+Other+Recursion+Bob",
                "SOE+MXO+Recursion+Extra+Bob",
            };

            byte counter = 1;
            foreach (string addr in badAddresses)
            {
                byte[] rpc = TellBody(addr, "Should not leak", counter);
                new ChatHandler().ProcessWhisperPlayer(ref rpc);
                Assert.Equal(SocialPackets.TellResult(counter, false), Rpcs(alice).Last());
                counter++;
            }
            Assert.Empty(Rpcs(bob));

            // Empty message text is ignored.
            byte[] empty = TellBody("SOE+MXO+Recursion+Bob", "", counter);
            int aliceBeforeEmpty = Rpcs(alice).Count;
            new ChatHandler().ProcessWhisperPlayer(ref empty);
            Assert.Equal(aliceBeforeEmpty, Rpcs(alice).Count);
            Assert.Empty(Rpcs(bob));

            // Case-insensitive local world prefix delivers normally.
            byte[] local = TellBody("soe+mxo+RECURSION+bob", "Hello local", counter);
            new ChatHandler().ProcessWhisperPlayer(ref local);
            Assert.Equal(SocialPackets.TellResult(counter, true), Rpcs(alice).Last());
            Assert.Single(Rpcs(bob));
            Assert.Equal(SocialPackets.ChatMessage(SocialPackets.ChatTell, 0, "SOE+MXO+Recursion+Alice", "Hello local"),
                Rpcs(bob)[0]);
        }
        finally
        {
            ChatAddress.WorldName = oldWorld;
            WorldServer.Clients.Clear();
            foreach (var kv in saved) WorldServer.Clients[kv.Key] = kv.Value;
            Store.currentClient = oldClient;
        }
    }

    [Fact]
    public void AfkRecipientTriggersAwayNoticeButSelfTellDoesNot()
    {
        var oldClient = Store.currentClient;
        string oldWorld = ChatAddress.WorldName;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();
        var saved = new Dictionary<string, WorldClient>(WorldServer.Clients);
        var alice = MakePlayer(AliceId, "Alice");
        var bob = MakePlayer(BobId, "Bob");
        try
        {
            ChatAddress.WorldName = "Recursion";
            WorldServer.Clients.Clear();
            WorldServer.Clients["a"] = alice;
            WorldServer.Clients["b"] = bob;
            Store.currentClient = alice;

            bob.playerInstance.AFK.setValue((byte)1);
            byte[] toBob = TellBody("SOE+MXO+Recursion+Bob", "Ping AFK", 7);
            new ChatHandler().ProcessWhisperPlayer(ref toBob);
            Assert.Single(Rpcs(bob));
            Assert.Contains(Rpcs(alice), r => Encoding.ASCII.GetString(r).Contains("Bob is away."));
            Assert.Equal(SocialPackets.TellResult(7, true), Rpcs(alice).Last());

            // Self-tell while AFK delivers without spurious self-away warning.
            alice.playerInstance.AFK.setValue((byte)1);
            int beforeSelf = Rpcs(alice).Count;
            byte[] toSelf = TellBody("SOE+MXO+Recursion+Alice", "Note to self", 8);
            new ChatHandler().ProcessWhisperPlayer(ref toSelf);
            var selfReplies = Rpcs(alice).Skip(beforeSelf).ToList();
            Assert.DoesNotContain(selfReplies, r => Encoding.ASCII.GetString(r).Contains("Alice is away."));
            Assert.Equal(SocialPackets.TellResult(8, true), selfReplies.Last());
        }
        finally
        {
            ChatAddress.WorldName = oldWorld;
            WorldServer.Clients.Clear();
            foreach (var kv in saved) WorldServer.Clients[kv.Key] = kv.Value;
            Store.currentClient = oldClient;
        }
    }
}
