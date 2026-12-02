using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int GroupInviteLifeOwnerX = 16900;
    public const int GroupInviteLifeFriendX = 17120;
    public const int GroupInviteLifePeerX = 17000;
    public const int GroupInviteLifeY = 495;
    public const int GroupInviteLifeZ = 6400;
    public const int GroupInviteLifePeerZ = 6560;
    public const int GroupInviteLifeOwnerCrewId = 9611;
    public const int GroupInviteLifePeerCrewId = 9612;
    public const int GroupInviteLifeFactionId = 9613;
    public const string GroupInviteLifeOwnerCrewName = "QACsrCrew";
    public const string GroupInviteLifePeerCrewName = "QAPeerCrew";
    public const string GroupInviteLifeFactionName = "QACsrFaction";

    public static async Task ProveGroupInviteLifecycleParityAsync(
        HeadlessPlayer leader, HeadlessPlayer friend, HeadlessPlayer peerCaptain, ThrowawayDatabase db)
    {
        // 1. Active Secure Trade blocks Crew Invite (6e 02) -> 6f 02 error + notice, zero 80 88 on friend.
        leader.SkipReceived();
        friend.SkipReceived();
        await HelperOpenTradeAsync(friend, leader.Handle, 50u);
        await leader.WaitForRpcAsync("81 84");

        int friendInvitesBefore = friend.Received("80 88").Count;
        leader.SkipReceived();
        leader.SendRpc(GroupInvite(Crew, friend.Handle, GroupInviteLifeOwnerCrewName));
        await leader.WaitForRpcAsync("6f 02 08 00 1f 00 00 0d");
        await leader.WaitForTextAsync("You cannot invite players to a crew while trading.");
        Check.Equal(friendInvitesBefore, friend.Received("80 88").Count,
            "Trading crew captain sends no 80 88 invite popup");

        // Cancel trade -> send Crew Invite (80 88 arrives), then open trade mid-flight before friend accepts -> 6f 02 accept refused!
        leader.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await leader.WaitForRpcAsync("81 87");

        leader.SkipReceived();
        friend.SkipReceived();
        leader.SendRpc(GroupInvite(Crew, friend.Handle, GroupInviteLifeOwnerCrewName));
        await friend.WaitForRpcAsync("80 88 07 00");

        await HelperOpenTradeAsync(friend, leader.Handle, 50u);
        await leader.WaitForRpcAsync("81 84");

        leader.SkipReceived();
        friend.SkipReceived();
        friend.SendRpc(InviteAnswer(Crew, 0, leader.Handle));
        await leader.WaitForRpcAsync("6f 02 08 00 1f 00 00 0d");
        await friend.WaitForTextAsync("You cannot join a crew while trading.");
        Check.Equal(0L, await db.LongAsync($"SELECT crewId FROM characters WHERE charId={friend.CharId}"),
            "Mid-flight trading crew invite accept leaves friend unaffiliated");

        // Control: cancel trade -> fresh Crew Invite succeeds cleanly.
        leader.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await leader.WaitForRpcAsync("81 87");

        leader.SkipReceived();
        friend.SkipReceived();
        leader.SendRpc(GroupInvite(Crew, friend.Handle, GroupInviteLifeOwnerCrewName));
        await HelperAcceptCrewFoundingNamedAsync(friend, leader.Handle, GroupInviteLifeOwnerCrewName);
        await friend.WaitForRpcAsync($"80 86 {Le(friend.CharId)} {Le((uint)GroupInviteLifeOwnerCrewId)}");
        await leader.WaitForRpcAsync($"70 02 {Le(friend.CharId)} 09 00 00");
        Check.Equal((long)GroupInviteLifeOwnerCrewId,
            await db.LongAsync($"SELECT crewId FROM characters WHERE charId={friend.CharId}"),
            "Crew invite succeeds cleanly after trade cancellation");

        // 2. Active Secure Trade blocks Faction Invite (6e 01) -> neutral 6f 01 status=0x0d00000c + notice, zero 6e 01 on peerCaptain.
        leader.SkipReceived();
        peerCaptain.SkipReceived();
        await HelperOpenTradeAsync(friend, leader.Handle, 50u);
        await leader.WaitForRpcAsync("81 84");

        int peerInvitesBefore = peerCaptain.Received("6e 01").Count;
        leader.SkipReceived();
        leader.SendRpc(GroupInvite(1, peerCaptain.Handle, GroupInviteLifeFactionName));
        await leader.WaitForRpcAsync("6f 01 08 00 0c 00 00 0d");
        await leader.WaitForTextAsync("You cannot invite players to a faction while trading.");
        Check.Equal(peerInvitesBefore, peerCaptain.Received("6e 01").Count,
            "Trading faction leader sends no 6e 01 invite popup");

        // Cancel trade -> send Faction Invite (6e 01 arrives), then open trade mid-flight before peer accepts -> 6f 01 accept refused!
        leader.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await leader.WaitForRpcAsync("81 87");

        leader.SkipReceived();
        peerCaptain.SkipReceived();
        leader.SendRpc(GroupInvite(1, peerCaptain.Handle, GroupInviteLifeFactionName));
        await peerCaptain.WaitForRpcAsync("6e 01");

        await HelperOpenTradeAsync(friend, leader.Handle, 50u);
        await leader.WaitForRpcAsync("81 84");

        leader.SkipReceived();
        peerCaptain.SkipReceived();
        peerCaptain.SendRpc(InviteAnswer(1, 0, leader.Handle));
        await leader.WaitForRpcAsync("6f 01 08 00 0c 00 00 0d");
        await peerCaptain.WaitForTextAsync("The faction invitation cannot be accepted right now.");
        Check.Equal(0L, await db.LongAsync($"SELECT faction_id FROM crews WHERE id={GroupInviteLifePeerCrewId}"),
            "Mid-flight trading faction invite accept leaves peer crew unaffiliated");

        // Control: cancel trade -> fresh Faction Invite succeeds cleanly.
        leader.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await leader.WaitForRpcAsync("81 87");

        leader.SkipReceived();
        peerCaptain.SkipReceived();
        leader.SendRpc(GroupInvite(1, peerCaptain.Handle, GroupInviteLifeFactionName));
        await HelperAcceptFactionInviteAsync(peerCaptain, leader.Handle);
        await peerCaptain.WaitForRpcAsync($"7c {Le(peerCaptain.CharId)} {Le((uint)GroupInviteLifeFactionId)}");
        Check.Equal((long)GroupInviteLifeFactionId,
            await db.LongAsync($"SELECT faction_id FROM crews WHERE id={GroupInviteLifePeerCrewId}"),
            "Faction invite succeeds cleanly after trade cancellation");
    }

    private static async Task GroupInviteLifecycleParity(ScenarioContext context)
    {
        var db = context.Database;
        await db.ExecuteAsync($"""
            INSERT INTO factions(id,name,master_player_handle,money)
            VALUES ({GroupInviteLifeFactionId},'{GroupInviteLifeFactionName}','GrpLifeCsr',0);
            INSERT INTO crews(id,crew_name,master_player_handle,money,org,faction_id,faction_rank)
            VALUES ({GroupInviteLifeOwnerCrewId},'{GroupInviteLifeOwnerCrewName}','GrpLifeCsr',0,1,{GroupInviteLifeFactionId},1),
                   ({GroupInviteLifePeerCrewId},'{GroupInviteLifePeerCrewName}','QAOther',0,1,0,0);
            """);

        var leader = await context.AddPlayerAsync(new CharacterSeed("GrpLifeCsr")
        {
            X = GroupInviteLifeOwnerX, Y = GroupInviteLifeY, Z = GroupInviteLifeZ,
            CrewId = GroupInviteLifeOwnerCrewId, FactionId = GroupInviteLifeFactionId, Info = 500, ZionReputation = 100
        });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = GroupInviteLifeFriendX, Y = GroupInviteLifeY, Z = GroupInviteLifeZ, Info = 500, ZionReputation = 100
        });
        var peer = await context.AddPlayerAsync(new CharacterSeed("QAOther")
        {
            X = GroupInviteLifePeerX, Y = GroupInviteLifeY, Z = GroupInviteLifePeerZ,
            CrewId = GroupInviteLifePeerCrewId, Info = 500, ZionReputation = 100
        });
        await db.ExecuteAsync($"""
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
            VALUES ({GroupInviteLifeOwnerCrewId},{leader.CharId},1,0,NOW()),
                   ({GroupInviteLifePeerCrewId},{peer.CharId},1,0,NOW());
            UPDATE characters SET repZion=100 WHERE charId IN ({leader.CharId},{friend.CharId},{peer.CharId});
            """);

        await friend.EnterWorldAsync();
        await peer.EnterWorldAsync();
        await leader.EnterWorldAsync();
        await ProveGroupInviteLifecycleParityAsync(leader, friend, peer, db);
    }
}
