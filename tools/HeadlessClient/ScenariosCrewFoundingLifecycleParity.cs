using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int CrewFoundingLifeOwnerX = 17000;
    public const int CrewFoundingLifeFriendX = 17120;
    public const int CrewFoundingLifePeerX = 17000;
    public const int CrewFoundingLifeY = 495;
    public const int CrewFoundingLifeZ = 2300;
    public const int CrewFoundingLifePeerZ = 2420;
    public const int CrewFoundingLifePeerCrewId = 9451;
    public const string CrewFoundingLifeCrewName = "QALifeCrew";
    public const string CrewFoundingLifeFactionName = "QALifeFac";

    public static async Task<object> HelperAcceptCrewFoundingNamedAsync(HeadlessPlayer invitee, string founder, string crewName)
    {
        var invite = BytePattern.Parse("80 88 07 00");
        byte[] from = Encoding.ASCII.GetBytes(founder + "\0");
        byte[] name = Encoding.ASCII.GetBytes(crewName + "\0");
        await invitee.WaitForRpcAsync(record => invite.IsMatch(record.Bytes) &&
            BytePattern.IndexOf(record.Bytes, from, 0) >= 0 && BytePattern.IndexOf(record.Bytes, name, 0) >= 0,
            $"the {crewName} crew invitation from {founder}");
        invitee.SendRpc(InviteAnswer(Crew, 0, founder));
        return new { invitee = invitee.Handle, acceptedCrew = crewName, founder };
    }

    public static async Task<object> HelperAcceptFactionInviteAsync(HeadlessPlayer invitee, string founder)
    {
        await invitee.WaitForRpcAsync("6e 01");
        invitee.SendRpc(InviteAnswer(1, 0, founder));
        return new { invitee = invitee.Handle, acceptedFactionFrom = founder };
    }

    public static async Task ProveCrewFoundingLifecycleParityAsync(HeadlessPlayer founder, HeadlessPlayer friend,
        HeadlessPlayer peerCaptain, ThrowawayDatabase db)
    {
        // 1. Active Secure Trade refuses Crew Founding (80 84) with neutral 80 85 status=0x0d00001f + notice, zero 80 88 popup to friend.
        founder.SkipReceived();
        await HelperOpenTradeAsync(friend, founder.Handle, 50u);
        await founder.WaitForRpcAsync("81 84");

        int friendInvitesBefore = friend.Received("80 88").Count;
        founder.SkipReceived();
        founder.SendRpc(CrewCreate(CrewFoundingLifeCrewName, friend.Handle, 1));
        await founder.WaitForRpcAsync("80 85 00 00 00 00 0d 00 01 1f 00 00 0d");
        await founder.WaitForTextAsync("You cannot create a crew while trading.");
        Check.Equal(friendInvitesBefore, friend.Received("80 88").Count, "Trading founder sends no 80 88 crew invite");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM crews WHERE crew_name='{CrewFoundingLifeCrewName}'"),
            "Refused crew founding writes no crew row");

        // Cancel trade -> Crew Founding succeeds cleanly.
        founder.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await founder.WaitForRpcAsync("81 87");

        founder.SkipReceived();
        friend.SkipReceived();
        founder.SendRpc(CrewCreate(CrewFoundingLifeCrewName, friend.Handle, 1));
        await HelperAcceptCrewFoundingNamedAsync(friend, founder.Handle, CrewFoundingLifeCrewName);
        var crewCreated = await founder.WaitForRpcAsync("80 85 ?? ?? ?? ?? 0d 00 01 00 00 00 00");
        uint crewId = BitConverter.ToUInt32(crewCreated.Bytes, 2);
        Check.That(crewId != 0, "Crew founding succeeds after trade cancellation");
        var friendJoined = await founder.WaitForRpcAsync($"70 02 {Le(friend.CharId)} 09 00 00");
        Check.That(friendJoined.Bytes.Skip(9).SequenceEqual(Sized(friend.Handle)),
            "Founder receives 70 02 for the joining friend after 80 85");
        await friend.WaitForRpcAsync($"80 86 {Le(friend.CharId)} {Le(crewId)}");
        Check.Equal(0, founder.Received($"80 86 {Le(founder.CharId)} {Le(crewId)}").Count,
            "Founder does not receive 80 86 after 80 85");

        // 2. Active Secure Trade refuses Faction Founding (7a) with 7b error + notice, zero 6e 01 invite to peerCaptain, zero factions row.
        founder.SkipReceived();
        await HelperOpenTradeAsync(friend, founder.Handle, 50u);
        await founder.WaitForRpcAsync("81 84");

        int peerInvitesBefore = peerCaptain.Received("6e 01").Count;
        founder.SkipReceived();
        founder.SendRpc(FactionFoundRequest(CrewFoundingLifeFactionName, peerCaptain.Handle));
        await founder.WaitForRpcAsync("7b 07 00 01 00 00 00");
        await founder.WaitForTextAsync("You cannot create a faction while trading.");
        Check.Equal(peerInvitesBefore, peerCaptain.Received("6e 01").Count, "Trading founder sends no 6e 01 faction invite");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM factions WHERE name='{CrewFoundingLifeFactionName}'"),
            "Refused faction founding writes no faction row");

        // 3. Control: cancel trade -> Faction Founding succeeds cleanly and peerCaptain joins.
        founder.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await founder.WaitForRpcAsync("81 87");

        founder.SkipReceived();
        peerCaptain.SkipReceived();
        founder.SendRpc(FactionFoundRequest(CrewFoundingLifeFactionName, peerCaptain.Handle));
        var facInfo = await founder.WaitForRpcAsync($"7c {Le(founder.CharId)}");
        uint factionId = BitConverter.ToUInt32(facInfo.Bytes, 5);
        Check.That(factionId != 0, "Faction founding succeeds after trade cancellation");
        await HelperAcceptFactionInviteAsync(peerCaptain, founder.Handle);
        await peerCaptain.WaitForRpcAsync($"7c {Le(peerCaptain.CharId)} {Le(factionId)}");
    }

    private static async Task CrewFoundingLifecycleParity(ScenarioContext context)
    {
        var db = context.Database;
        await db.ExecuteAsync($"""
            INSERT INTO crews(id,crew_name,master_player_handle,money,org,faction_id,faction_rank)
            VALUES ({CrewFoundingLifePeerCrewId},'QAPeerCrew','QAOther',0,1,0,0);
            """);

        var founder = await context.AddPlayerAsync(new CharacterSeed("FoundLifeCsr")
        {
            X = CrewFoundingLifeOwnerX, Y = CrewFoundingLifeY, Z = CrewFoundingLifeZ, Info = 500, ZionReputation = 100
        });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = CrewFoundingLifeFriendX, Y = CrewFoundingLifeY, Z = CrewFoundingLifeZ, Info = 500, ZionReputation = 100
        });
        var peer = await context.AddPlayerAsync(new CharacterSeed("QAOther")
        {
            X = CrewFoundingLifePeerX, Y = CrewFoundingLifeY, Z = CrewFoundingLifePeerZ,
            CrewId = CrewFoundingLifePeerCrewId, Info = 500
        });
        await db.ExecuteAsync($"""
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
            VALUES ({CrewFoundingLifePeerCrewId},{peer.CharId},1,0,NOW());
            """);

        await friend.EnterWorldAsync();
        await peer.EnterWorldAsync();
        await founder.EnterWorldAsync();
        await ProveCrewFoundingLifecycleParityAsync(founder, friend, peer, db);
    }
}
