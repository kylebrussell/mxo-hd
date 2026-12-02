using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint TeamSeekFactionId = 9341, TeamSeekCrewId = 9342;
    public const string TeamSeekFactionName = "QASeekFaction";
    public const string TeamSeekCrewName = "QASeekCrew";
    public const byte TeamSeekCsrLevel = 20, TeamSeekFriendLevel = 22, TeamSeekOtherLevel = 18, TeamSeekFarLevel = 35;
    public const uint TeamSeekFriendDiscipline = 426, TeamSeekOtherDiscipline = 383, TeamSeekFarDiscipline = 426;

    public static string TeamSeekFindSeedSql(uint csrCharId, string csrHandle, string friendHandle, string otherHandle, string farHandle) => $"""
        DELETE FROM crew_members WHERE crew_id={TeamSeekCrewId};
        DELETE FROM crews WHERE id={TeamSeekCrewId};
        DELETE FROM factions WHERE id={TeamSeekFactionId};
        INSERT INTO factions (id,name,master_player_handle,money) VALUES ({TeamSeekFactionId},'{TeamSeekFactionName}','{csrHandle}',0);
        INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({TeamSeekCrewId},'{TeamSeekCrewName}','{csrHandle}',0,1,{TeamSeekFactionId},1);
        UPDATE characters SET level={TeamSeekCsrLevel},exp={PlayerProgression.ExperienceForLevel(TeamSeekCsrLevel)},profession={TeamSeekFriendDiscipline},alignment=1,crewId={TeamSeekCrewId},factionId={TeamSeekFactionId} WHERE charId={csrCharId};
        UPDATE characters SET level={TeamSeekFriendLevel},exp={PlayerProgression.ExperienceForLevel(TeamSeekFriendLevel)},profession={TeamSeekFriendDiscipline},alignment=1,crewId={TeamSeekCrewId},factionId={TeamSeekFactionId} WHERE handle='{friendHandle}';
        UPDATE characters SET level={TeamSeekOtherLevel},exp={PlayerProgression.ExperienceForLevel(TeamSeekOtherLevel)},profession={TeamSeekOtherDiscipline},alignment=2,crewId=0,factionId=0 WHERE handle='{otherHandle}';
        UPDATE characters SET level={TeamSeekFarLevel},exp={PlayerProgression.ExperienceForLevel(TeamSeekFarLevel)},profession={TeamSeekFarDiscipline},alignment=3,crewId=0,factionId=0 WHERE handle='{farHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES ({TeamSeekCrewId},{csrCharId},1,0,NOW());
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {TeamSeekCrewId},charId,0,0,NOW() FROM characters WHERE handle='{friendHandle}';
        """;

    public static byte[] BuildSeekTeamRpc(bool remove, uint[]? extraDisciplines = null, byte[]? orgs = null)
    {
        extraDisciplines ??= Array.Empty<uint>();
        orgs ??= Array.Empty<byte>();
        ushort extraOffset = 7;
        ushort orgsOffset = (ushort)(extraOffset + 2 + extraDisciplines.Length * 4);
        var buf = new List<byte> { 0x80, 0x91, (byte)(remove ? 1 : 0) };
        buf.AddRange(BitConverter.GetBytes(extraOffset));
        buf.AddRange(BitConverter.GetBytes(orgsOffset));
        buf.AddRange(BitConverter.GetBytes((ushort)extraDisciplines.Length));
        foreach (uint d in extraDisciplines) buf.AddRange(BitConverter.GetBytes(d));
        buf.AddRange(BitConverter.GetBytes((ushort)orgs.Length));
        buf.AddRange(orgs);
        return buf.ToArray();
    }

    public static byte[] BuildFindTeamSeekersRpc(byte min, byte max, bool myFaction = false, uint[]? disciplines = null, byte[]? orgs = null)
    {
        disciplines ??= Array.Empty<uint>();
        orgs ??= Array.Empty<byte>();
        ushort discOffset = 9;
        ushort orgsOffset = (ushort)(discOffset + 2 + disciplines.Length * 4);
        var buf = new List<byte> { 0x80, 0x92, min, max, (byte)(myFaction ? 1 : 0) };
        buf.AddRange(BitConverter.GetBytes(discOffset));
        buf.AddRange(BitConverter.GetBytes(orgsOffset));
        buf.AddRange(BitConverter.GetBytes((ushort)disciplines.Length));
        foreach (uint d in disciplines) buf.AddRange(BitConverter.GetBytes(d));
        buf.AddRange(BitConverter.GetBytes((ushort)orgs.Length));
        buf.AddRange(orgs);
        return buf.ToArray();
    }

    public readonly record struct ParsedTeamSeeker(uint CharId, string Handle, byte Level, byte InYourFaction, uint BestDiscipline, uint[] ExtraDisciplines);

    public static List<ParsedTeamSeeker> ParseTeamSeekerResults(byte[] rpc)
    {
        Check.That(rpc.Length >= 6 && rpc[0] == 0x80 && rpc[1] == 0x93, $"Expected 80 93 reply, got {rpc.Length} bytes");
        Check.Equal((ushort)4, BitConverter.ToUInt16(rpc, 2), "80 93 array offset is 4");
        ushort count = BitConverter.ToUInt16(rpc, 4);
        Check.Equal(6 + count * 63, rpc.Length, "80 93 record size is 63 bytes per seeker");
        var list = new List<ParsedTeamSeeker>(count);
        for (int i = 0; i < count; i++)
        {
            int o = 6 + i * 63;
            Check.Equal((byte)0x00, rpc[o], "80 93 entry leading byte is 0x00");
            uint charId = BitConverter.ToUInt32(rpc, o + 1);
            int nul = Array.IndexOf(rpc, (byte)0, o + 5, 32);
            int len = nul < 0 ? 32 : nul - (o + 5);
            string handle = Encoding.ASCII.GetString(rpc, o + 5, len);
            byte level = rpc[o + 0x25];
            byte inYourFaction = rpc[o + 0x26];
            uint best = BitConverter.ToUInt32(rpc, o + 0x27);
            uint[] extras = new uint[5];
            for (int j = 0; j < 5; j++) extras[j] = BitConverter.ToUInt32(rpc, o + 0x2b + j * 4);
            list.Add(new ParsedTeamSeeker(charId, handle, level, inYourFaction, best, extras));
        }
        return list;
    }

    private static async Task<List<ParsedTeamSeeker>> QuerySeekersAsync(
        HeadlessPlayer searcher, byte min, byte max, bool myFaction = false, uint[]? disciplines = null, byte[]? orgs = null)
    {
        int start = searcher.World.RpcSnapshot().Count;
        searcher.SendRpc(BuildFindTeamSeekersRpc(min, max, myFaction, disciplines, orgs));
        await searcher.WaitUntilAsync(() => searcher.World.RpcSnapshot().Skip(start)
            .Any(r => r.Bytes.Length >= 6 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x93),
            $"80 93 search results for {searcher.Handle}", TimeSpan.FromSeconds(8));
        byte[] reply = searcher.World.RpcSnapshot().Skip(start)
            .First(r => r.Bytes.Length >= 6 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x93).Bytes;
        return ParseTeamSeekerResults(reply);
    }

    private static byte[] BuildIgnoreAddOrRemoveRpc(byte subOpcode, string handle)
    {
        byte[] ascii = Encoding.ASCII.GetBytes(handle);
        var buf = new List<byte> { 0x80, subOpcode, 0x04, 0x00 };
        buf.AddRange(BitConverter.GetBytes((ushort)(ascii.Length + 1)));
        buf.AddRange(ascii);
        buf.Add(0);
        return buf.ToArray();
    }

    private const byte TeamGroup = 3;

    private static byte[] BuildTeamInviteRpc(string inviteeHandle) =>
        new byte[] { 0x6e }.Concat(SocialRequests.BuildGroupInvite(TeamGroup, inviteeHandle, "")).ToArray();

    private static byte[] BuildTeamReplyRpc(uint status, string inviterHandle)
    {
        byte[] ascii = Encoding.ASCII.GetBytes(inviterHandle);
        var buf = new List<byte> { 0x6f, TeamGroup, 0x08, 0x00 };
        buf.AddRange(BitConverter.GetBytes(status));
        buf.AddRange(BitConverter.GetBytes((ushort)(ascii.Length + 1)));
        buf.AddRange(ascii);
        buf.Add(0);
        return buf.ToArray();
    }

    public static async Task ProveTeamSeekFindParityAsync(
        HeadlessPlayer csr, HeadlessPlayer friend, HeadlessPlayer other, HeadlessPlayer far)
    {
        // 1. Empty Find returns 0 results (client prints "No matching players could be found!").
        var empty = await QuerySeekersAsync(csr, 15, 25);
        Check.Equal(0, empty.Count, "Empty Find Team Members returns 0 entries");

        // 2. CSR Seek ON/OFF never returns self; helpers flag Seek ON (friend carries extra discipline 383).
        csr.SendRpc(BuildSeekTeamRpc(false, orgs: new byte[] { 1 }));
        friend.SendRpc(BuildSeekTeamRpc(false, extraDisciplines: new uint[] { TeamSeekOtherDiscipline }, orgs: new byte[] { 1 }));
        other.SendRpc(BuildSeekTeamRpc(false, orgs: new byte[] { 2 }));
        far.SendRpc(BuildSeekTeamRpc(false, orgs: new byte[] { 3 }));
        await Task.Delay(250);

        // Basic Find (level 20 +/- 5 => 15..25): QAOther (lvl 18, InYourFaction=0) and QAFriend (lvl 22, InYourFaction=1); QAFar (lvl 35) excluded.
        var basic = await QuerySeekersAsync(csr, 15, 25);
        Check.Equal(2, basic.Count, "Basic Find 15..25 returns QAOther and QAFriend");
        Check.Equal(other.Handle, basic[0].Handle, "Level 18 QAOther sorted first");
        Check.Equal(TeamSeekOtherLevel, basic[0].Level, "QAOther level");
        Check.Equal((byte)0, basic[0].InYourFaction, "QAOther InYourFaction=0 hides Image_Faction");
        Check.Equal(TeamSeekOtherDiscipline, basic[0].BestDiscipline, "QAOther BestDiscipline");

        Check.Equal(friend.Handle, basic[1].Handle, "Level 22 QAFriend sorted second");
        Check.Equal(TeamSeekFriendLevel, basic[1].Level, "QAFriend level");
        Check.Equal((byte)1, basic[1].InYourFaction, "QAFriend InYourFaction=1 shows Image_Faction");
        Check.Equal(TeamSeekFriendDiscipline, basic[1].BestDiscipline, "QAFriend BestDiscipline");
        Check.Equal(TeamSeekOtherDiscipline, basic[1].ExtraDisciplines[0], "QAFriend ExtraDisciplines[0] transmitted in 80 93");

        // 3. Advanced Search filters: MyFactionOnly, Level 30..40, Discipline (matches Best OR Extra), Org, and Any sentinels.
        var factionOnly = await QuerySeekersAsync(csr, 1, 50, myFaction: true);
        Check.Equal(1, factionOnly.Count, "MyFactionOnly returns only QAFriend");
        Check.Equal(friend.Handle, factionOnly[0].Handle, "MyFactionOnly handle");
        Check.Equal((byte)1, factionOnly[0].InYourFaction, "MyFactionOnly InYourFaction=1");

        var highLevel = await QuerySeekersAsync(csr, 30, 40);
        Check.Equal(1, highLevel.Count, "Level 30..40 returns only QAFar");
        Check.Equal(far.Handle, highLevel[0].Handle, "QAFar handle");
        Check.Equal((byte)0, highLevel[0].InYourFaction, "QAFar InYourFaction=0");

        var byDiscipline = await QuerySeekersAsync(csr, 1, 50, disciplines: new uint[] { TeamSeekOtherDiscipline });
        Check.Equal(2, byDiscipline.Count, "Discipline 383 matches QAOther (Best) and QAFriend (Extra)");
        Check.Equal(other.Handle, byDiscipline[0].Handle, "Discipline match 0");
        Check.Equal(friend.Handle, byDiscipline[1].Handle, "Discipline match 1");

        var byOrg = await QuerySeekersAsync(csr, 1, 50, orgs: new byte[] { 2 });
        Check.Equal(1, byOrg.Count, "Org 2 filter returns only QAOther");
        Check.Equal(other.Handle, byOrg[0].Handle, "Org 2 handle");

        var anySentinels = await QuerySeekersAsync(csr, 1, 50, disciplines: new uint[] { 0x1000 }, orgs: new byte[] { 8 });
        Check.Equal(3, anySentinels.Count, "Any sentinels (0x1000 / 8) return all 3 seekers");

        // 4. Ignore filtering in both directions hides QAOther from Find Results.
        int csrStart = csr.World.RpcSnapshot().Count;
        csr.SendRpc(BuildIgnoreAddOrRemoveRpc(0xe0, other.Handle));
        await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(csrStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe1),
            "CSR ignores QAOther", TimeSpan.FromSeconds(8));
        var afterCsrIgnore = await QuerySeekersAsync(csr, 15, 25);
        Check.Equal(1, afterCsrIgnore.Count, "Ignored QAOther hidden from CSR Find Results");
        Check.Equal(friend.Handle, afterCsrIgnore[0].Handle, "Only QAFriend remains after ignoring QAOther");

        csrStart = csr.World.RpcSnapshot().Count;
        csr.SendRpc(BuildIgnoreAddOrRemoveRpc(0xe2, other.Handle));
        await csr.WaitUntilAsync(() => csr.World.RpcSnapshot().Skip(csrStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe3),
            "CSR unignores QAOther", TimeSpan.FromSeconds(8));

        int otherStart = other.World.RpcSnapshot().Count;
        other.SendRpc(BuildIgnoreAddOrRemoveRpc(0xe0, csr.Handle));
        await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(otherStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe1),
            "QAOther ignores CSR", TimeSpan.FromSeconds(8));
        var afterReverseIgnore = await QuerySeekersAsync(csr, 15, 25);
        Check.Equal(1, afterReverseIgnore.Count, "Seeker who ignores searcher is hidden from Find Results");
        Check.Equal(friend.Handle, afterReverseIgnore[0].Handle, "Only QAFriend remains when QAOther ignores CSR");

        otherStart = other.World.RpcSnapshot().Count;
        other.SendRpc(BuildIgnoreAddOrRemoveRpc(0xe2, csr.Handle));
        await other.WaitUntilAsync(() => other.World.RpcSnapshot().Skip(otherStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe3),
            "QAOther unignores CSR", TimeSpan.FromSeconds(8));

        // 5. Joining a team automatically removes joined members from Find Team Members.
        int friendStart = friend.World.RpcSnapshot().Count;
        csr.SendRpc(BuildTeamInviteRpc(friend.Handle));
        await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(friendStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8f),
            "QAFriend receives team invite", TimeSpan.FromSeconds(8));
        friend.SendRpc(BuildTeamReplyRpc(0, csr.Handle));
        await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(friendStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8e),
            "QAFriend joins CSR team", TimeSpan.FromSeconds(8));

        var afterJoin = await QuerySeekersAsync(csr, 15, 25);
        Check.Equal(1, afterJoin.Count, "Joined teammate QAFriend automatically removed from Find Results");
        Check.Equal(other.Handle, afterJoin[0].Handle, "Only unteamed QAOther remains in 15..25");

        // Clean up so NativeQa bootstrap probe leaves zero active team/seekers for the native user.
        int disbandStart = friend.World.RpcSnapshot().Count;
        csr.SendRpc("77 03");
        await friend.WaitUntilAsync(() => friend.World.RpcSnapshot().Skip(disbandStart)
            .Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x77 && r.Bytes[1] == TeamGroup),
            "CSR disbands probe team", TimeSpan.FromSeconds(8));
        csr.SendRpc(BuildSeekTeamRpc(true));
        friend.SendRpc(BuildSeekTeamRpc(true));
        other.SendRpc(BuildSeekTeamRpc(true));
        far.SendRpc(BuildSeekTeamRpc(true));
        await Task.Delay(200);
        var clean = await QuerySeekersAsync(csr, 1, 50);
        Check.Equal(0, clean.Count, "Probe cleanup leaves seekers list empty");
    }

    private static async Task TeamSeekFindParity(ScenarioContext context)
    {
        await context.Database.ExecuteAsync($"""
            DELETE FROM crew_members WHERE crew_id={TeamSeekCrewId};
            DELETE FROM crews WHERE id={TeamSeekCrewId};
            DELETE FROM factions WHERE id={TeamSeekFactionId};
            INSERT INTO factions (id,name,master_player_handle,money) VALUES ({TeamSeekFactionId},'{TeamSeekFactionName}','CSR_Seek',0);
            INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({TeamSeekCrewId},'{TeamSeekCrewName}','CSR_Seek',0,1,{TeamSeekFactionId},1);
            """);

        HeadlessPlayer[] players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("CSR_Seek") { X = 17000, Y = 495, Z = 2300, Level = TeamSeekCsrLevel, Organization = 1, Profession = TeamSeekFriendDiscipline, CrewId = (int)TeamSeekCrewId, FactionId = (int)TeamSeekFactionId },
            new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Level = TeamSeekFriendLevel, Organization = 1, Profession = TeamSeekFriendDiscipline, CrewId = (int)TeamSeekCrewId, FactionId = (int)TeamSeekFactionId },
            new CharacterSeed("QAOther") { X = 17000, Y = 495, Z = 2420, Level = TeamSeekOtherLevel, Organization = 2, Profession = TeamSeekOtherDiscipline },
            new CharacterSeed("QAFar") { X = 17120, Y = 495, Z = 2420, Level = TeamSeekFarLevel, Organization = 3, Profession = TeamSeekFarDiscipline });

        await ProveTeamSeekFindParityAsync(players[0], players[1], players[2], players[3]);
    }
}
