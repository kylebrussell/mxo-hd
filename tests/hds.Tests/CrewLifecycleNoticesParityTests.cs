using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.databases;
using hds.databases.interfaces;
using hds.shared;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

[Collection("ChatAddress")]
public class CrewLifecycleNoticesParityTests
{
    public class StubWorldDb : DispatchProxy
    {
        public Dictionary<uint, List<CrewMember>> MembersByCrew { get; } = new();
        public (bool Removed, bool ClearedFirstMate) EjectResult { get; set; } = (true, false);
        public (uint FactionId, string? Refusal) DisbandResult { get; set; } = (9371u, null);
        public (uint FactionId, CrewMember? Successor, bool FactionLeaderChanged, bool Archived, bool ClearedFirstMate, string? Refusal) LeaveResult { get; set; }
            = (9371u, null, false, false, false, null);

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            switch (targetMethod?.Name)
            {
                case nameof(IWorldDBHandler.GetCrewMembersForCrewId):
                    return MembersByCrew.TryGetValue((uint)args![0]!, out var list)
                        ? new List<CrewMember>(list)
                        : new List<CrewMember>();
                case nameof(IWorldDBHandler.EjectCrewMember):
                    return EjectResult;
                case nameof(IWorldDBHandler.DisbandCrew):
                    return DisbandResult;
                case nameof(IWorldDBHandler.LeaveCrew):
                    return LeaveResult;
                default:
                    return targetMethod?.ReturnType.IsValueType == true
                        ? Activator.CreateInstance(targetMethod.ReturnType)
                        : null;
            }
        }
    }

    private static (IWorldDBHandler db, StubWorldDb state) CreateStubDb()
    {
        var proxy = DispatchProxy.Create<IWorldDBHandler, StubWorldDb>();
        return (proxy, (StubWorldDb)(object)proxy);
    }

    private static WorldClient MakeClient(uint charId, string handle, uint crewId, uint factionId)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(client, new WorldSendFence());
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("flushLock", flags)!.SetValue(client, new object());
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(0x41000000ul + charId);
        client.playerData.setOnWorld(true);
        client.playerData.setUDPSessionEstablished(true);
        client.playerData.setDistrictId(1);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterID.setValue(charId);
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.OrganizationID.setValue((byte)1);
        client.playerInstance.CrewID.enable();
        client.playerInstance.CrewID.setValue(crewId);
        client.playerInstance.FactionID.enable();
        client.playerInstance.FactionID.setValue(factionId);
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

    private static List<byte[]> DrainObjects(WorldClient client)
    {
        var list = client.messageQueue.ObjectMessagesQueue.Cast<SequencedMessage>()
            .Select(m => m.content)
            .Where(b => b != null)
            .ToList();
        client.messageQueue.ObjectMessagesQueue.Clear();
        return list;
    }

    private static ClientView AddCreatedView(WorldClient observer, WorldClient target)
    {
        ClientView view = observer.viewMan.addView(target.playerData.getEntityId(),
            NumericalUtils.ByteArrayToUint16(target.playerInstance.GetGoid(), 1));
        view.viewCreated = true;
        return view;
    }

    private static string ExpectedOtherCrewAndFactionViewHex(ushort viewId, uint factionId, uint crewId)
    {
        return Convert.ToHexString(BitConverter.GetBytes(viewId))
            + "028080C0"
            + Convert.ToHexString(BitConverter.GetBytes(factionId))
            + "8002"
            + Convert.ToHexString(BitConverter.GetBytes(crewId));
    }

    [Fact]
    public void ProcessRemoveMember_Crew_Sends7702ToRemovedMemberAndClearsObserverViews()
    {
        var previousClient = Store.currentClient;
        var previousDb = Store.dbManager;
        var previousWorld = Store.world;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();

        var (db, state) = CreateStubDb();
        const uint crewId = 9372, factionId = 9371;
        var captain = MakeClient(98701, "CapOne", crewId, factionId);
        var kicked = MakeClient(98702, "KickedFM", crewId, factionId);
        var stay = MakeClient(98703, "StayMate", crewId, factionId);
        var bystander = MakeClient(98704, "FacPeer", 9373, factionId);

        state.MembersByCrew[crewId] = new List<CrewMember>
        {
            new CrewMember { charId = 98701, handle = "CapOne", isCaptain = true },
            new CrewMember { charId = 98702, handle = "KickedFM", isFirstMate = true },
            new CrewMember { charId = 98703, handle = "StayMate" }
        };
        state.EjectResult = (true, true);

        ClientView kickedViewOnCap = AddCreatedView(captain, kicked);
        ClientView kickedViewOnStay = AddCreatedView(stay, kicked);
        ClientView kickedViewOnPeer = AddCreatedView(bystander, kicked);

        var keys = new List<string>();
        try
        {
            Store.dbManager = new DatabaseManager { WorldDbHandler = db };
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
            lock (WorldServer.Clients)
            {
                foreach (var c in new[] { captain, kicked, stay, bystander })
                {
                    string key = $"test-crew-rem-{c.playerData.getCharID()}";
                    WorldServer.Clients[key] = c;
                    keys.Add(key);
                }
            }

            byte[] rpc = new byte[] { SocialPackets.GroupCrew }
                .Concat(BitConverter.GetBytes(kicked.playerData.getCharID()))
                .ToArray();
            SocialHandler.ProcessRemoveMember(captain, rpc);

            var kickedRpcs = DrainRpcs(kicked).Select(Convert.ToHexString).ToList();
            var capRpcs = DrainRpcs(captain).Select(Convert.ToHexString).ToList();
            var stayRpcs = DrainRpcs(stay).Select(Convert.ToHexString).ToList();
            var peerRpcs = DrainRpcs(bystander).Select(Convert.ToHexString).ToList();

            string expectedLeft = Convert.ToHexString(SocialPackets.LeftGroup(SocialPackets.GroupCrew, kicked.playerData.getCharID()));
            string expectedDisbanded = Convert.ToHexString(SocialPackets.GroupDisbanded(SocialPackets.GroupCrew));
            string expectedClearFm = Convert.ToHexString(SocialPackets.FirstMate(0));

            // Removed crew member receives 77 02 (clean CrewManager::Clear) and ZERO 72 02 <self> (no "You have been booted from your team.").
            Assert.Contains(expectedDisbanded, kickedRpcs);
            Assert.DoesNotContain(expectedLeft, kickedRpcs);
            Assert.DoesNotContain(expectedClearFm, kickedRpcs);

            // Remaining crewmates receive 72 02 <target> and 80 87 00 00 00 00 (FM cleared).
            Assert.Contains(expectedLeft, capRpcs);
            Assert.Contains(expectedClearFm, capRpcs);
            Assert.Contains(expectedLeft, stayRpcs);
            Assert.Contains(expectedClearFm, stayRpcs);
            Assert.Empty(peerRpcs);

            // All observers receive OtherViewUpdate clearing FactionID=0 and CrewID=0.
            Assert.Contains(ExpectedOtherCrewAndFactionViewHex(kickedViewOnCap.ViewID, 0, 0), DrainObjects(captain).Select(Convert.ToHexString));
            Assert.Contains(ExpectedOtherCrewAndFactionViewHex(kickedViewOnStay.ViewID, 0, 0), DrainObjects(stay).Select(Convert.ToHexString));
            Assert.Contains(ExpectedOtherCrewAndFactionViewHex(kickedViewOnPeer.ViewID, 0, 0), DrainObjects(bystander).Select(Convert.ToHexString));
            Assert.Equal(0u, NumericalUtils.ByteArrayToUint32(kicked.playerInstance.CrewID.getValue(), 1));
            Assert.Equal(0u, NumericalUtils.ByteArrayToUint32(kicked.playerInstance.FactionID.getValue(), 1));
        }
        finally
        {
            lock (WorldServer.Clients)
            {
                foreach (string k in keys) WorldServer.Clients.Remove(k);
            }
            Store.world = previousWorld;
            Store.dbManager = previousDb;
            Store.currentClient = previousClient;
        }
    }

    [Fact]
    public void ProcessDisbandGroup_Crew_ClearsObserverViewsBeforeNoticesAndReleasesLockOnRefusal()
    {
        var previousClient = Store.currentClient;
        var previousDb = Store.dbManager;
        var previousWorld = Store.world;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();

        var (db, state) = CreateStubDb();
        const uint crewId = 9372, factionId = 9371;
        var captain = MakeClient(98711, "CapTwo", crewId, factionId);
        var mate = MakeClient(98712, "MateTwo", crewId, factionId);
        var facLeader = MakeClient(98713, "FacLeadTwo", 9373, factionId);

        ClientView mateViewOnCap = AddCreatedView(captain, mate);
        ClientView capViewOnMate = AddCreatedView(mate, captain);
        ClientView capViewOnLead = AddCreatedView(facLeader, captain);
        ClientView mateViewOnLead = AddCreatedView(facLeader, mate);

        var keys = new List<string>();
        try
        {
            Store.dbManager = new DatabaseManager { WorldDbHandler = db };
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
            lock (WorldServer.Clients)
            {
                foreach (var c in new[] { captain, mate, facLeader })
                {
                    string key = $"test-crew-dis-{c.playerData.getCharID()}";
                    WorldServer.Clients[key] = c;
                    keys.Add(key);
                }
            }

            // 1. Refused disband (e.g. leading crew) sends 72 02 00 00 00 00 to release client.dll 0x62019FC0 input lock.
            state.DisbandResult = (0u, "Disband the faction before disbanding its leading crew.");
            Store.currentClient = facLeader;
            byte[] disbandRpc = new byte[] { SocialPackets.GroupCrew };
            new SocialHandler().ProcessDisbandGroup(ref disbandRpc);

            var refusalRpcs = DrainRpcs(facLeader);
            Assert.Contains(Convert.ToHexString(SocialPackets.ReleaseCrewRosterInput()), refusalRpcs.Select(Convert.ToHexString));
            Assert.Contains("Disband the faction before disbanding its leading crew.",
                string.Join("\n", refusalRpcs.Select(r => Encoding.ASCII.GetString(r))));
            Assert.Empty(DrainObjects(facLeader));

            // 2. Committed crew disband clears FactionID=0, CrewID=0 on all observer views, sends 77 02 to crew, and 73 <crewId> to faction peer.
            state.DisbandResult = (factionId, null);
            Store.currentClient = captain;
            new SocialHandler().ProcessDisbandGroup(ref disbandRpc);

            string expectedDisbanded = Convert.ToHexString(SocialPackets.GroupDisbanded(SocialPackets.GroupCrew));
            string expectedFactionRemoved = Convert.ToHexString(SocialPackets.FactionCrewRemoved(crewId));

            Assert.Contains(expectedDisbanded, DrainRpcs(captain).Select(Convert.ToHexString));
            Assert.Contains(expectedDisbanded, DrainRpcs(mate).Select(Convert.ToHexString));
            var leadRpcs = DrainRpcs(facLeader).Select(Convert.ToHexString).ToList();
            Assert.Contains(expectedFactionRemoved, leadRpcs);
            Assert.DoesNotContain(expectedDisbanded, leadRpcs);

            Assert.Contains(ExpectedOtherCrewAndFactionViewHex(mateViewOnCap.ViewID, 0, 0), DrainObjects(captain).Select(Convert.ToHexString));
            Assert.Contains(ExpectedOtherCrewAndFactionViewHex(capViewOnMate.ViewID, 0, 0), DrainObjects(mate).Select(Convert.ToHexString));
            var leadObjs = DrainObjects(facLeader).Select(Convert.ToHexString).ToList();
            Assert.Contains(ExpectedOtherCrewAndFactionViewHex(capViewOnLead.ViewID, 0, 0), leadObjs);
            Assert.Contains(ExpectedOtherCrewAndFactionViewHex(mateViewOnLead.ViewID, 0, 0), leadObjs);
        }
        finally
        {
            lock (WorldServer.Clients)
            {
                foreach (string k in keys) WorldServer.Clients.Remove(k);
            }
            Store.world = previousWorld;
            Store.dbManager = previousDb;
            Store.currentClient = previousClient;
        }
    }

    [Fact]
    public void LeaveCrew_ClearsObserverViewsAndSends7202OnlyToRemainingCrew()
    {
        var previousClient = Store.currentClient;
        var previousDb = Store.dbManager;
        var previousWorld = Store.world;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();

        var (db, state) = CreateStubDb();
        const uint crewId = 9372, factionId = 9371;
        var captain = MakeClient(98721, "CapThree", crewId, factionId);
        var leaver = MakeClient(98722, "LeaveThree", crewId, factionId);
        var bystander = MakeClient(98723, "PeerThree", 9373, factionId);

        ClientView leaverViewOnCap = AddCreatedView(captain, leaver);
        ClientView leaverViewOnPeer = AddCreatedView(bystander, leaver);

        var keys = new List<string>();
        try
        {
            Store.dbManager = new DatabaseManager { WorldDbHandler = db };
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
            lock (WorldServer.Clients)
            {
                foreach (var c in new[] { captain, leaver, bystander })
                {
                    string key = $"test-crew-leave-{c.playerData.getCharID()}";
                    WorldServer.Clients[key] = c;
                    keys.Add(key);
                }
            }

            Store.currentClient = leaver;
            byte[] leaveRpc = new byte[] { SocialPackets.GroupCrew };
            new SocialHandler().ProcessLeaveGroup(ref leaveRpc);

            string expectedLeft = Convert.ToHexString(SocialPackets.LeftGroup(SocialPackets.GroupCrew, leaver.playerData.getCharID()));
            Assert.Contains(expectedLeft, DrainRpcs(captain).Select(Convert.ToHexString));
            Assert.DoesNotContain(expectedLeft, DrainRpcs(leaver).Select(Convert.ToHexString));
            Assert.Empty(DrainRpcs(bystander));

            Assert.Contains(ExpectedOtherCrewAndFactionViewHex(leaverViewOnCap.ViewID, 0, 0), DrainObjects(captain).Select(Convert.ToHexString));
            Assert.Contains(ExpectedOtherCrewAndFactionViewHex(leaverViewOnPeer.ViewID, 0, 0), DrainObjects(bystander).Select(Convert.ToHexString));
        }
        finally
        {
            lock (WorldServer.Clients)
            {
                foreach (string k in keys) WorldServer.Clients.Remove(k);
            }
            Store.world = previousWorld;
            Store.dbManager = previousDb;
            Store.currentClient = previousClient;
        }
    }
}
