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
public class FactionInviteParityTests
{
    public class StubWorldDb : DispatchProxy
    {
        public Dictionary<uint, Faction> Factions { get; } = new();
        public Dictionary<uint, Crew> Crews { get; } = new();
        public int AdmitCalls { get; private set; }
        public bool AdmitResult { get; set; } = true;

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            switch (targetMethod?.Name)
            {
                case nameof(IWorldDBHandler.FetchFaction):
                    return Factions.TryGetValue((uint)args![0]!, out var f) ? f : null;
                case nameof(IWorldDBHandler.GetCrewData):
                    return Crews.TryGetValue((uint)args![0]!, out var c) ? c : null;
                case nameof(IWorldDBHandler.AdmitCrewToFaction):
                    AdmitCalls++;
                    return AdmitResult;
                case nameof(IWorldDBHandler.LeaveFaction):
                    return null;
                case nameof(IWorldDBHandler.EjectCrewFromFaction):
                case nameof(IWorldDBHandler.DisbandFaction):
                    return true;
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

    private static WorldClient MakeClient(uint charId, string handle, byte org, uint crewId, uint factionId)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(client, new WorldSendFence());
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("flushLock", flags)!.SetValue(client, new object());
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(0x40000000ul + charId);
        client.playerData.setOnWorld(true);
        client.playerData.setUDPSessionEstablished(true);
        client.playerData.setDistrictId(1);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterID.setValue(charId);
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.OrganizationID.setValue(org);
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

    private static string ConcatText(IEnumerable<byte[]> rpcs) =>
        string.Join("\n", rpcs.Select(r => Encoding.ASCII.GetString(r)));

    private static uint? FirstInviteAnswerStatus(IEnumerable<byte[]> rpcs, byte groupType)
    {
        foreach (byte[] rpc in rpcs)
        {
            if (rpc.Length >= 8 && rpc[0] == 0x6f && rpc[1] == groupType)
            {
                return BitConverter.ToUInt32(rpc, 4);
            }
        }
        return null;
    }

    [Fact]
    public void FactionInviteErrorConstantsMatchClientDllGetInviteError()
    {
        // client.dll FactionManager::GetInviteError (0x621b63c0) switches on (status - 0x0d00000c):
        // +0 -> 0x5a000016, +1 -> 0x5a000018, +4 -> 0x5a00001c, +7 -> 0x5a000019, default -> 0x02000016.
        Assert.Equal(0x0d00000au, SocialPackets.FactionInviteDeclined);
        Assert.Equal(0x0d00000cu, SocialPackets.FactionPreviousRequestInProgress);
        Assert.Equal(0x0d00000du, SocialPackets.FactionCurrentMember);
        Assert.Equal(0x0d000010u, SocialPackets.FactionInvalidMemberCode);
        Assert.Equal(0x0d000013u, SocialPackets.FactionInCombat);
        Assert.Equal(0x0d000014u, SocialPackets.FactionNotAuthorized);
    }

    [Fact]
    public void FactionAlignmentOf_ResolvesFromFactionAlignmentOrMasterCrew()
    {
        Assert.Equal((byte)2, SocialHandler.FactionAlignmentOf(new Faction { alignment = 2 }));
        Assert.Equal((byte)3, SocialHandler.FactionAlignmentOf(new Faction
        {
            alignment = 0,
            crews = new List<Crew> { new Crew { factionRank = 1, org = 3 } }
        }));
        Assert.Equal((byte)1, SocialHandler.FactionAlignmentOf(null));
    }

    [Fact]
    public void Invite_WrongAlignmentNonCaptainCombatAndNonLeader_SendExactClientDllStatusCodes()
    {
        var previousClient = Store.currentClient;
        var previousDb = Store.dbManager;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();

        var (db, state) = CreateStubDb();
        var zionFaction = new Faction
        {
            factionId = 9351,
            name = "QARecruitFaction",
            masterPlayerHandle = "FLeader",
            alignment = 1,
            crews = new List<Crew> { new Crew { crewId = 9352, crewName = "QALeadCrew", characterMasterName = "FLeader", org = 1, factionId = 9351, factionRank = 1 } }
        };
        state.Factions[9351] = zionFaction;
        state.Crews[9352] = zionFaction.crews[0];
        state.Crews[9353] = new Crew { crewId = 9353, crewName = "QAMachineCrew", characterMasterName = "FMachineCap", org = 2, factionId = 0 };
        state.Crews[9354] = new Crew { crewId = 9354, crewName = "QAZionCrew", characterMasterName = "FZionCap", org = 1, factionId = 0 };

        var leader = MakeClient(98501, "FLeader", 1, 9352, 9351);
        var plainMember = MakeClient(98502, "FPlain", 1, 9354, 0);
        var machineCap = MakeClient(98503, "FMachineCap", 2, 9353, 0);
        var zionCap = MakeClient(98504, "FZionCap", 1, 9354, 0);
        var keys = new List<string>();
        try
        {
            Store.dbManager = new DatabaseManager { WorldDbHandler = db };
            lock (WorldServer.Clients)
            {
                foreach (var c in new[] { leader, plainMember, machineCap, zionCap })
                {
                    string key = $"test-finvite-{c.playerData.getCharID()}";
                    WorldServer.Clients[key] = c;
                    keys.Add(key);
                }
            }

            // 1. Wrong-alignment crew captain (Machine org=2 into Zion org=1 faction) -> 0x0d000010 (5a00001c).
            Store.currentClient = leader;
            byte[] wrongOrg = SocialRequests.BuildGroupInvite(SocialPackets.GroupFaction, "FMachineCap", "QARecruitFaction");
            new SocialHandler().ProcessGroupInvite(ref wrongOrg);
            Assert.Equal(SocialPackets.FactionInvalidMemberCode, FirstInviteAnswerStatus(DrainRpcs(leader), SocialPackets.GroupFaction));
            Assert.Empty(DrainRpcs(machineCap));

            // 2. Non-captain crew member -> 0x0d000010 (5a00001c).
            byte[] nonCap = SocialRequests.BuildGroupInvite(SocialPackets.GroupFaction, "FPlain", "QARecruitFaction");
            new SocialHandler().ProcessGroupInvite(ref nonCap);
            Assert.Equal(SocialPackets.FactionInvalidMemberCode, FirstInviteAnswerStatus(DrainRpcs(leader), SocialPackets.GroupFaction));
            Assert.Empty(DrainRpcs(plainMember));

            // 3. Eligible same-alignment captain in combat/duel -> 0x0d000013 (5a000019).
            zionCap.playerData.duelId = 42;
            byte[] inCombat = SocialRequests.BuildGroupInvite(SocialPackets.GroupFaction, "FZionCap", "QARecruitFaction");
            new SocialHandler().ProcessGroupInvite(ref inCombat);
            Assert.Equal(SocialPackets.FactionInCombat, FirstInviteAnswerStatus(DrainRpcs(leader), SocialPackets.GroupFaction));
            Assert.Empty(DrainRpcs(zionCap));
            zionCap.playerData.duelId = 0;

            // 4. Non-leader attempting faction invite -> 0x0d000014 + broadcast notice.
            Store.currentClient = plainMember;
            byte[] unauth = SocialRequests.BuildGroupInvite(SocialPackets.GroupFaction, "FZionCap", "QARecruitFaction");
            new SocialHandler().ProcessGroupInvite(ref unauth);
            var unauthRpcs = DrainRpcs(plainMember);
            Assert.Equal(SocialPackets.FactionNotAuthorized, FirstInviteAnswerStatus(unauthRpcs, SocialPackets.GroupFaction));
            Assert.Contains("Only the faction leader can invite crews to the faction.", ConcatText(unauthRpcs));
            Assert.Empty(DrainRpcs(zionCap));
        }
        finally
        {
            SocialGroups.Instance.ClearInvitesFor("FLeader", 98501);
            SocialGroups.Instance.ClearInvitesFor("FPlain", 98502);
            SocialGroups.Instance.ClearInvitesFor("FMachineCap", 98503);
            SocialGroups.Instance.ClearInvitesFor("FZionCap", 98504);
            lock (WorldServer.Clients)
            {
                foreach (string k in keys) WorldServer.Clients.Remove(k);
            }
            Store.dbManager = previousDb;
            Store.currentClient = previousClient;
        }
    }

    [Fact]
    public void JoinFaction_CaptainEntersCombatBeforeAccept_RefusesWithFactionInCombatAndSkipsDbAdmission()
    {
        var previousClient = Store.currentClient;
        var previousDb = Store.dbManager;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();

        var (db, state) = CreateStubDb();
        var zionFaction = new Faction
        {
            factionId = 9351,
            name = "QARecruitFaction",
            masterPlayerHandle = "FLeader2",
            alignment = 1,
            crews = new List<Crew> { new Crew { crewId = 9352, crewName = "QALeadCrew", characterMasterName = "FLeader2", org = 1, factionId = 9351, factionRank = 1 } }
        };
        state.Factions[9351] = zionFaction;
        state.Crews[9354] = new Crew { crewId = 9354, crewName = "QAZionCrew", characterMasterName = "FZionCap2", org = 1, factionId = 0 };

        var leader = MakeClient(98511, "FLeader2", 1, 9352, 9351);
        var zionCap = MakeClient(98512, "FZionCap2", 1, 9354, 0);
        var keys = new List<string>();
        try
        {
            Store.dbManager = new DatabaseManager { WorldDbHandler = db };
            lock (WorldServer.Clients)
            {
                foreach (var c in new[] { leader, zionCap })
                {
                    string key = $"test-fjoin-{c.playerData.getCharID()}";
                    WorldServer.Clients[key] = c;
                    keys.Add(key);
                }
            }

            Store.currentClient = leader;
            byte[] invite = SocialRequests.BuildGroupInvite(SocialPackets.GroupFaction, "FZionCap2", "QARecruitFaction");
            new SocialHandler().ProcessGroupInvite(ref invite);
            Assert.Contains(DrainRpcs(zionCap), r => r.Length >= 2 && r[0] == 0x6e && r[1] == SocialPackets.GroupFaction);

            // Captain enters combat before clicking Accept.
            zionCap.playerData.duelId = 99;
            Store.currentClient = zionCap;
            byte[] inviterAscii = Encoding.ASCII.GetBytes("FLeader2");
            var reply = new List<byte> { SocialPackets.GroupFaction, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00 };
            reply.AddRange(BitConverter.GetBytes((ushort)(inviterAscii.Length + 1)));
            reply.AddRange(inviterAscii);
            reply.Add(0);
            byte[] replyBuf = reply.ToArray();
            new SocialHandler().ProcessInviteAnswer(ref replyBuf);

            var leaderRpcs = DrainRpcs(leader);
            Assert.Equal(SocialPackets.FactionInCombat, FirstInviteAnswerStatus(leaderRpcs, SocialPackets.GroupFaction));
            Assert.Contains("You cannot join a faction while in combat.", ConcatText(DrainRpcs(zionCap)));
            Assert.Equal(0, state.AdmitCalls);
        }
        finally
        {
            SocialGroups.Instance.ClearInvitesFor("FLeader2", 98511);
            SocialGroups.Instance.ClearInvitesFor("FZionCap2", 98512);
            lock (WorldServer.Clients)
            {
                foreach (string k in keys) WorldServer.Clients.Remove(k);
            }
            Store.dbManager = previousDb;
            Store.currentClient = previousClient;
        }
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

    private static string ExpectedOtherFactionViewHex(ushort viewId, uint factionId)
    {
        byte[] prefix = BitConverter.GetBytes(viewId);
        byte[] value = BitConverter.GetBytes(factionId);
        return Convert.ToHexString(prefix) + "02808040" + Convert.ToHexString(value);
    }

    [Fact]
    public void FactionTransitions_BroadcastObserverFactionIdViewUpdatesOnJoinLeaveEjectAndDisband()
    {
        var previousClient = Store.currentClient;
        var previousDb = Store.dbManager;
        var previousWorld = Store.world;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();

        var (db, state) = CreateStubDb();
        var zionCrew = new Crew { crewId = 9354, crewName = "QAZionCrew", characterMasterName = "FZionCap3", masterPlayerCharId = 98522, org = 1, factionId = 9351, factionRank = 5 };
        state.Crews[9354] = zionCrew;
        state.Factions[9351] = new Faction
        {
            factionId = 9351,
            name = "QARecruitFaction",
            masterPlayerHandle = "FLeader3",
            alignment = 1,
            crews = new List<Crew>
            {
                new Crew { crewId = 9352, crewName = "QALeadCrew", characterMasterName = "FLeader3", org = 1, factionId = 9351, factionRank = 1 },
                zionCrew
            }
        };

        var leader = MakeClient(98521, "FLeader3", 1, 9352, 9351);
        var zionCap = MakeClient(98522, "FZionCap3", 1, 9354, 0);
        var zionMember = MakeClient(98523, "FPlain3", 1, 9354, 0);
        var bystander = MakeClient(98524, "FBystander3", 2, 9353, 0);

        ClientView capViewOnLeader = AddCreatedView(leader, zionCap);
        ClientView memberViewOnLeader = AddCreatedView(leader, zionMember);
        ClientView leaderViewOnBystander = AddCreatedView(bystander, leader);
        ClientView capViewOnBystander = AddCreatedView(bystander, zionCap);

        var keys = new List<string>();
        try
        {
            Store.dbManager = new DatabaseManager { WorldDbHandler = db };
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
            lock (WorldServer.Clients)
            {
                foreach (var c in new[] { leader, zionCap, zionMember, bystander })
                {
                    string key = $"test-fobs-{c.playerData.getCharID()}";
                    WorldServer.Clients[key] = c;
                    keys.Add(key);
                }
            }

            // 1. Join: observers see FactionID = 9351 on both crew members.
            SocialHandler.NotifyFactionCrewJoined(
                zionCap, 9351, 9354, zionCrew,
                new[] { zionCap, zionMember }, new[] { leader }, (_, _) => { });
            var leaderJoinObjs = DrainObjects(leader).Select(Convert.ToHexString).ToList();
            Assert.Contains(ExpectedOtherFactionViewHex(capViewOnLeader.ViewID, 9351), leaderJoinObjs);
            Assert.Contains(ExpectedOtherFactionViewHex(memberViewOnLeader.ViewID, 9351), leaderJoinObjs);
            DrainObjects(bystander);
            DrainRpcs(leader);

            // 2. Leave: observers see FactionID = 0 on both crew members.
            Store.currentClient = zionCap;
            byte[] leaveFaction = new byte[] { SocialPackets.GroupFaction };
            new SocialHandler().ProcessLeaveGroup(ref leaveFaction);
            var leaderLeaveObjs = DrainObjects(leader).Select(Convert.ToHexString).ToList();
            Assert.Contains(ExpectedOtherFactionViewHex(capViewOnLeader.ViewID, 0), leaderLeaveObjs);
            Assert.Contains(ExpectedOtherFactionViewHex(memberViewOnLeader.ViewID, 0), leaderLeaveObjs);
            DrainObjects(bystander);
            DrainRpcs(leader);

            // 3. Re-join then kick/eject: observers see FactionID = 0 on both crew members.
            SocialHandler.NotifyFactionCrewJoined(
                zionCap, 9351, 9354, zionCrew,
                new[] { zionCap, zionMember }, new[] { leader }, (_, _) => { });
            DrainObjects(leader);
            DrainObjects(bystander);
            Store.currentClient = leader;
            byte[] ejectCrew = BitConverter.GetBytes(9354u);
            SocialHandler.ProcessFactionRemoveCrew(leader, ejectCrew);
            var leaderEjectObjs = DrainObjects(leader).Select(Convert.ToHexString).ToList();
            Assert.Contains(ExpectedOtherFactionViewHex(capViewOnLeader.ViewID, 0), leaderEjectObjs);
            Assert.Contains(ExpectedOtherFactionViewHex(memberViewOnLeader.ViewID, 0), leaderEjectObjs);
            DrainObjects(bystander);

            // 4. Re-join then disband: observers see FactionID = 0 on leader and crew members.
            SocialHandler.NotifyFactionCrewJoined(
                zionCap, 9351, 9354, zionCrew,
                new[] { zionCap, zionMember }, new[] { leader }, (_, _) => { });
            DrainObjects(leader);
            DrainObjects(bystander);
            Store.currentClient = leader;
            byte[] disbandFaction = new byte[] { SocialPackets.GroupFaction };
            new SocialHandler().ProcessDisbandGroup(ref disbandFaction);
            var leaderDisbandObjs = DrainObjects(leader).Select(Convert.ToHexString).ToList();
            var bystanderDisbandObjs = DrainObjects(bystander).Select(Convert.ToHexString).ToList();
            Assert.Contains(ExpectedOtherFactionViewHex(capViewOnLeader.ViewID, 0), leaderDisbandObjs);
            Assert.Contains(ExpectedOtherFactionViewHex(memberViewOnLeader.ViewID, 0), leaderDisbandObjs);
            Assert.Contains(ExpectedOtherFactionViewHex(leaderViewOnBystander.ViewID, 0), bystanderDisbandObjs);
            Assert.Contains(ExpectedOtherFactionViewHex(capViewOnBystander.ViewID, 0), bystanderDisbandObjs);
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
