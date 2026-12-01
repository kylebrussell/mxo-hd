using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

[Collection("ChatAddress")]
public class TeamSeekFindParityTests
{
    private static WorldClient MakeClient(uint charId, string handle, byte level, byte org, uint factionId, uint titleAbility, uint districtId = 1)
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
        client.playerData.setDistrictId(districtId);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterID.setValue(charId);
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.Level.setValue(level);
        client.playerInstance.OrganizationID.setValue(org);
        client.playerInstance.FactionID.enable();
        client.playerInstance.FactionID.setValue(factionId);
        client.playerInstance.TitleAbility.enable();
        client.playerInstance.TitleAbility.setValue(titleAbility);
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

    /// <summary>Builds rpcData (after 80 91 opcode) matching client.dll 0x62213360.</summary>
    private static byte[] BuildSeekBody(bool remove, uint[]? extraDisciplines = null, byte[]? orgs = null)
    {
        extraDisciplines ??= Array.Empty<uint>();
        orgs ??= Array.Empty<byte>();
        ushort extraOffset = 7; // 2-byte opcode + 5-byte fixed body
        ushort orgsOffset = (ushort)(extraOffset + 2 + extraDisciplines.Length * 4);
        var buf = new List<byte> { (byte)(remove ? 1 : 0) };
        buf.AddRange(BitConverter.GetBytes(extraOffset));
        buf.AddRange(BitConverter.GetBytes(orgsOffset));
        buf.AddRange(BitConverter.GetBytes((ushort)extraDisciplines.Length));
        foreach (uint d in extraDisciplines) buf.AddRange(BitConverter.GetBytes(d));
        buf.AddRange(BitConverter.GetBytes((ushort)orgs.Length));
        buf.AddRange(orgs);
        return buf.ToArray();
    }

    /// <summary>Builds rpcData (after 80 92 opcode) matching client.dll 0x620daba0.</summary>
    private static byte[] BuildFindBody(byte min, byte max, bool myFaction = false, uint[]? disciplines = null, byte[]? orgs = null)
    {
        disciplines ??= Array.Empty<uint>();
        orgs ??= Array.Empty<byte>();
        ushort discOffset = 9; // 2-byte opcode + 7-byte fixed body
        ushort orgsOffset = (ushort)(discOffset + 2 + disciplines.Length * 4);
        var buf = new List<byte> { min, max, (byte)(myFaction ? 1 : 0) };
        buf.AddRange(BitConverter.GetBytes(discOffset));
        buf.AddRange(BitConverter.GetBytes(orgsOffset));
        buf.AddRange(BitConverter.GetBytes((ushort)disciplines.Length));
        foreach (uint d in disciplines) buf.AddRange(BitConverter.GetBytes(d));
        buf.AddRange(BitConverter.GetBytes((ushort)orgs.Length));
        buf.AddRange(orgs);
        return buf.ToArray();
    }

    private readonly record struct DecodedSeeker(uint CharId, string Handle, byte Level, byte InYourFaction, uint BestDiscipline, uint[] ExtraDisciplines);

    private static List<DecodedSeeker> ParseSeekerResults(byte[] rpc)
    {
        Assert.True(rpc.Length >= 6);
        Assert.Equal(0x80, rpc[0]);
        Assert.Equal(0x93, rpc[1]);
        Assert.Equal((ushort)4, BitConverter.ToUInt16(rpc, 2));
        ushort count = BitConverter.ToUInt16(rpc, 4);
        Assert.Equal(6 + count * 63, rpc.Length);
        var entries = new List<DecodedSeeker>(count);
        for (int i = 0; i < count; i++)
        {
            int o = 6 + i * 63;
            Assert.Equal((byte)0x00, rpc[o]);
            uint charId = BitConverter.ToUInt32(rpc, o + 1);
            int end = Array.IndexOf(rpc, (byte)0, o + 5, 32);
            int len = end < 0 ? 32 : end - (o + 5);
            string handle = Encoding.ASCII.GetString(rpc, o + 5, len);
            byte level = rpc[o + 0x25];
            byte inYourFaction = rpc[o + 0x26];
            uint best = BitConverter.ToUInt32(rpc, o + 0x27);
            uint[] extras = new uint[5];
            for (int j = 0; j < 5; j++) extras[j] = BitConverter.ToUInt32(rpc, o + 0x2b + j * 4);
            entries.Add(new DecodedSeeker(charId, handle, level, inYourFaction, best, extras));
        }
        return entries;
    }

    [Fact]
    public void SeekerResults_EncodesInYourFactionAndFiveExtraDisciplinesIn63ByteRecords()
    {
        byte[] rpc = SocialPackets.SeekerResults(new[]
        {
            new SocialPackets.Seeker
            {
                CharId = 98001,
                Handle = "FactionMate",
                Level = 22,
                InYourFaction = true,
                BestDiscipline = 426,
                ExtraDisciplines = new uint[] { 383, 512, 101, 102, 103, 999 }
            },
            new SocialPackets.Seeker
            {
                CharId = 98002,
                Handle = "Outsider",
                Level = 18,
                InYourFaction = false,
                BestDiscipline = 383,
                ExtraDisciplines = null
            }
        });

        var decoded = ParseSeekerResults(rpc);
        Assert.Equal(2, decoded.Count);

        Assert.Equal(98001u, decoded[0].CharId);
        Assert.Equal("FactionMate", decoded[0].Handle);
        Assert.Equal((byte)22, decoded[0].Level);
        Assert.Equal((byte)1, decoded[0].InYourFaction);
        Assert.Equal(426u, decoded[0].BestDiscipline);
        Assert.Equal(new uint[] { 383, 512, 101, 102, 103 }, decoded[0].ExtraDisciplines);

        Assert.Equal(98002u, decoded[1].CharId);
        Assert.Equal("Outsider", decoded[1].Handle);
        Assert.Equal((byte)18, decoded[1].Level);
        Assert.Equal((byte)0, decoded[1].InYourFaction);
        Assert.Equal(383u, decoded[1].BestDiscipline);
        Assert.Equal(new uint[] { 0, 0, 0, 0, 0 }, decoded[1].ExtraDisciplines);
    }

    [Fact]
    public void ProcessSeekTeam_ParsesExtraDisciplinesAndOrgsAndRejectsTeamedOrLoadingArea()
    {
        var seeker = MakeClient(98101, "SeekParser", 20, 1, 9341, 426);
        var teammate = MakeClient(98102, "SeekMate", 20, 1, 9341, 383);
        LiveTeam? createdTeam = null;
        try
        {
            SocialHandler.ProcessSeekTeam(seeker, BuildSeekBody(false,
                extraDisciplines: new uint[] { 0x1000, 383, 512, 383 },
                orgs: new byte[] { 8, 1, 2, 1 }));
            Assert.True(SocialGroups.Instance.IsSeeking(98101));
            var stored = SocialGroups.Instance.SnapshotSeekers().Single(s => s.CharId == 98101);
            Assert.Equal(new uint[] { 383, 512 }, stored.ExtraDisciplines);
            Assert.Equal(new byte[] { 1, 2 }, stored.OrgsToWorkWith);

            // Entering Loading Area refuses seeking and removes existing seeker entry.
            seeker.playerData.setDistrictId((uint)MxOLocations.LA);
            SocialHandler.ProcessSeekTeam(seeker, BuildSeekBody(false));
            Assert.False(SocialGroups.Instance.IsSeeking(98101));
            seeker.playerData.setDistrictId(1);

            // Being on a multi-member team refuses seeking and removes existing seeker entry.
            createdTeam = SocialGroups.Instance.CreateTeam(98101, "SeekParser");
            SocialGroups.Instance.AddTeamMember(createdTeam.Id, 98102, "SeekMate");
            SocialHandler.ProcessSeekTeam(seeker, BuildSeekBody(false));
            Assert.False(SocialGroups.Instance.IsSeeking(98101));
        }
        finally
        {
            if (createdTeam != null) SocialGroups.Instance.DisbandTeam(createdTeam.Id);
            SocialGroups.Instance.RemoveSeeker(98101);
            SocialGroups.Instance.RemoveSeeker(98102);
        }
    }

    [Fact]
    public void ProcessFindSeekers_RefreshesLiveStateSetsInYourFactionMatchesExtraDisciplinesAndFiltersIgnoredLaAndTeamed()
    {
        var csr = MakeClient(98201, "SeekSearcher", 20, 1, 9341, 426);
        var friend = MakeClient(98202, "SeekFriend", 19, 1, 9341, 426);
        var other = MakeClient(98203, "SeekOther", 18, 2, 0, 383);
        var ignoredByCsr = MakeClient(98204, "SeekIgnoredByCsr", 20, 1, 0, 426);
        var ignoringCsr = MakeClient(98205, "SeekIgnoringCsr", 20, 1, 0, 426);
        var inLa = MakeClient(98206, "SeekInLa", 20, 1, 0, 426, districtId: 1);
        var teamedA = MakeClient(98207, "SeekTeamedA", 20, 1, 0, 426);
        var teamedB = MakeClient(98208, "SeekTeamedB", 20, 1, 0, 426);

        var registeredKeys = new List<string>();
        LiveTeam? team = null;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();
        try
        {
            lock (WorldServer.Clients)
            {
                foreach (var c in new[] { csr, friend, other, ignoredByCsr, ignoringCsr, inLa, teamedA, teamedB })
                {
                    string key = $"test-seek-{c.playerData.getCharID()}";
                    WorldServer.Clients[key] = c;
                    registeredKeys.Add(key);
                }
            }

            SocialHandler.ProcessSeekTeam(friend, BuildSeekBody(false, extraDisciplines: new uint[] { 383 }, orgs: new byte[] { 1 }));
            SocialHandler.ProcessSeekTeam(other, BuildSeekBody(false, orgs: new byte[] { 2 }));
            SocialHandler.ProcessSeekTeam(ignoredByCsr, BuildSeekBody(false));
            SocialHandler.ProcessSeekTeam(ignoringCsr, BuildSeekBody(false));
            SocialHandler.ProcessSeekTeam(inLa, BuildSeekBody(false));
            SocialHandler.ProcessSeekTeam(teamedA, BuildSeekBody(false));

            // Mutate live state after Seek was toggled: friend leveled 19 -> 22, inLa moved to LA, teamedA joined team, ignores applied.
            friend.playerInstance.Level.setValue((byte)22);
            inLa.playerData.setDistrictId((uint)MxOLocations.LA);
            team = SocialGroups.Instance.CreateTeam(98207, "SeekTeamedA");
            SocialGroups.Instance.AddTeamMember(team.Id, 98208, "SeekTeamedB");
            IgnoreFilter.Add(csr, "SeekIgnoredByCsr");
            IgnoreFilter.Add(ignoringCsr, "SeekSearcher");

            // Basic search 15..25 with Any sentinels (0x1000, 8): only SeekOther and live-leveled SeekFriend remain.
            DrainRpcs(csr);
            SocialHandler.ProcessFindSeekers(csr, BuildFindBody(15, 25, myFaction: false,
                disciplines: new uint[] { 0x1000 }, orgs: new byte[] { 8 }));
            var basic = ParseSeekerResults(DrainRpcs(csr).Single());
            Assert.Equal(2, basic.Count);
            Assert.Equal("SeekOther", basic[0].Handle);
            Assert.Equal((byte)18, basic[0].Level);
            Assert.Equal((byte)0, basic[0].InYourFaction);
            Assert.Equal("SeekFriend", basic[1].Handle);
            Assert.Equal((byte)22, basic[1].Level);
            Assert.Equal((byte)1, basic[1].InYourFaction);
            Assert.Equal(new uint[] { 383, 0, 0, 0, 0 }, basic[1].ExtraDisciplines);
            // Teamed seeker was also cleaned out of the seeker map.
            Assert.False(SocialGroups.Instance.IsSeeking(98207));

            // Discipline filter 383 matches SeekOther (BestDiscipline) AND SeekFriend (ExtraDisciplines).
            SocialHandler.ProcessFindSeekers(csr, BuildFindBody(1, 50, disciplines: new uint[] { 383 }));
            var byDisc = ParseSeekerResults(DrainRpcs(csr).Single());
            Assert.Equal(new[] { "SeekOther", "SeekFriend" }, byDisc.Select(e => e.Handle).ToArray());

            // MyFactionOnly returns only SeekFriend with InYourFaction == 1.
            SocialHandler.ProcessFindSeekers(csr, BuildFindBody(1, 50, myFaction: true));
            var byFaction = ParseSeekerResults(DrainRpcs(csr).Single());
            Assert.Single(byFaction);
            Assert.Equal("SeekFriend", byFaction[0].Handle);
            Assert.Equal((byte)1, byFaction[0].InYourFaction);
        }
        finally
        {
            if (team != null) SocialGroups.Instance.DisbandTeam(team.Id);
            foreach (uint id in new uint[] { 98201, 98202, 98203, 98204, 98205, 98206, 98207, 98208 })
                SocialGroups.Instance.RemoveSeeker(id);
            IgnoreFilter.RemovePlayer(csr);
            IgnoreFilter.RemovePlayer(ignoringCsr);
            lock (WorldServer.Clients)
            {
                foreach (string key in registeredKeys) WorldServer.Clients.Remove(key);
            }
        }
    }

    [Fact]
    public void JoinTeam_AutomaticallyRemovesInviteeAndInviterFromSeekers()
    {
        var previousClient = Store.currentClient;
        var inviter = MakeClient(98301, "SeekJoinLeader", 20, 1, 9341, 426);
        var invitee = MakeClient(98302, "SeekJoinMember", 22, 1, 9341, 383);
        var registeredKeys = new List<string>();
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();
        try
        {
            lock (WorldServer.Clients)
            {
                foreach (var c in new[] { inviter, invitee })
                {
                    string key = $"test-seekjoin-{c.playerData.getCharID()}";
                    WorldServer.Clients[key] = c;
                    registeredKeys.Add(key);
                }
            }

            SocialHandler.ProcessSeekTeam(inviter, BuildSeekBody(false));
            SocialHandler.ProcessSeekTeam(invitee, BuildSeekBody(false));
            Assert.True(SocialGroups.Instance.IsSeeking(98301));
            Assert.True(SocialGroups.Instance.IsSeeking(98302));

            // Inviter invites invitee -> invitee accepts.
            Store.currentClient = inviter;
            byte[] invite = SocialRequests.BuildGroupInvite(SocialPackets.GroupTeam, "SeekJoinMember", "");
            new SocialHandler().ProcessGroupInvite(ref invite);

            Store.currentClient = invitee;
            byte[] name = Encoding.ASCII.GetBytes("SeekJoinLeader");
            var reply = new List<byte> { SocialPackets.GroupTeam, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00 };
            reply.AddRange(BitConverter.GetBytes((ushort)(name.Length + 1)));
            reply.AddRange(name);
            reply.Add(0);
            byte[] replyBuf = reply.ToArray();
            new SocialHandler().ProcessInviteAnswer(ref replyBuf);

            Assert.True(SocialGroups.Instance.ShareTeam(98301, 98302));
            Assert.False(SocialGroups.Instance.IsSeeking(98301));
            Assert.False(SocialGroups.Instance.IsSeeking(98302));
        }
        finally
        {
            var team = SocialGroups.Instance.FindTeamOf(98301);
            if (team != null) SocialGroups.Instance.DisbandTeam(team.Id);
            SocialGroups.Instance.RemoveSeeker(98301);
            SocialGroups.Instance.RemoveSeeker(98302);
            SocialGroups.Instance.ClearInvitesFor("SeekJoinLeader", 98301);
            SocialGroups.Instance.ClearInvitesFor("SeekJoinMember", 98302);
            lock (WorldServer.Clients)
            {
                foreach (string key in registeredKeys) WorldServer.Clients.Remove(key);
            }
            Store.currentClient = previousClient;
        }
    }
}
