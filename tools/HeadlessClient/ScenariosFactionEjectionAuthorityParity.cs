using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int EjectAuthOwnerX = 16900;
    public const int EjectAuthPeerX = 17120;
    public const int EjectAuthLowerX = 17000;
    public const int EjectAuthY = 495;
    public const int EjectAuthZ = 6400;
    public const int EjectAuthLowerZ = 6560;
    public const int EjectAuthLeaderCrewId = 9771;
    public const int EjectAuthPeerCrewId = 9772;
    public const int EjectAuthLowerCrewId = 9774;
    public const int EjectAuthFactionId = 9773;
    public const string EjectAuthLeaderCrewName = "QACsrCrew";
    public const string EjectAuthPeerCrewName = "QAPeerCrew";
    public const string EjectAuthLowerCrewName = "QALowerCrew";
    public const string EjectAuthFactionName = "QAEjectFac";

    public static async Task<object> HelperEjectCrewRefusedAsync(HeadlessPlayer actor, uint targetCrewId)
    {
        actor.SkipReceived();
        actor.SendRpc($"73 {Le(targetCrewId)}");
        var reply = await actor.WaitForRpcAsync($"74 {Le(targetCrewId)} 14 00 00 0d");
        Check.Equal(9, reply.Bytes.Length, "Refused faction ejection returns 9-byte 74 FactionNotAuthorized");
        return new { actor = actor.Handle, targetCrewId, refused = true, status = "0x0d000014" };
    }

    public static async Task<object> HelperEjectCrewAllowedAsync(HeadlessPlayer actor, uint targetCrewId)
    {
        actor.SkipReceived();
        actor.SendRpc($"73 {Le(targetCrewId)}");
        await actor.WaitForRpcAsync($"73 {Le(targetCrewId)}");
        return new { actor = actor.Handle, targetCrewId, ejected = true };
    }

    public static async Task<object> HelperLeaveFactionAsync(HeadlessPlayer actor)
    {
        actor.SkipReceived();
        actor.SendRpc("71 01");
        await actor.WaitForRpcAsync("77 01");
        return new { actor = actor.Handle, leftFaction = true };
    }

    public static async Task ProveFactionEjectionAuthorityParityAsync(
        HeadlessPlayer leader, HeadlessPlayer peerRank1, HeadlessPlayer lowerRank5, ThrowawayDatabase db)
    {
        string ejectLeader = $"73 {Le((uint)EjectAuthLeaderCrewId)}";
        string ejectPeer = $"73 {Le((uint)EjectAuthPeerCrewId)}";
        string ejectLower = $"73 {Le((uint)EjectAuthLowerCrewId)}";

        // 1. A promoted Rank 1 peer crew MUST NOT eject the Faction Leader's crew (would orphan factions.master_player_handle).
        int leader73Before = leader.Received("73").Count;
        leader.SkipReceived();
        await HelperEjectCrewRefusedAsync(peerRank1, EjectAuthLeaderCrewId);
        await Task.Delay(150);
        Check.Equal(leader73Before, leader.Received("73").Count, "Refused ejection publishes no 73 to faction leader");
        Check.Equal((long)EjectAuthFactionId, await db.LongAsync($"SELECT faction_id FROM crews WHERE id={EjectAuthLeaderCrewId}"),
            "Leading crew remains in faction after peer Rank 1 ejection attempt");
        Check.Equal((long)EjectAuthFactionId, await db.LongAsync($"SELECT factionId FROM characters WHERE charId={leader.CharId}"),
            "Faction leader keeps factionId after peer Rank 1 ejection attempt");

        // 2. Even the founding Rank 1 crew MUST NOT eject an equal Rank 1 crew (client.dll 0x620b36c9 requires actorRank < targetRank).
        int peer73Before = peerRank1.Received("73").Count;
        leader.SkipReceived();
        peerRank1.SkipReceived();
        leader.SendRpc(ejectPeer);
        await leader.WaitForRpcAsync($"74 {Le((uint)EjectAuthPeerCrewId)} 14 00 00 0d");
        await Task.Delay(150);
        Check.Equal(peer73Before, peerRank1.Received("73").Count, "Equal-rank ejection publishes no 73 to peer Rank 1 crew");
        Check.Equal((long)EjectAuthFactionId, await db.LongAsync($"SELECT faction_id FROM crews WHERE id={EjectAuthPeerCrewId}"),
            "Peer Rank 1 crew remains in faction when targeted by equal Rank 1");

        // 3. Peer Rank 1 CAN eject a strictly lower-ranked (Rank 5) crew (actorRank 1 < targetRank 5).
        leader.SkipReceived();
        lowerRank5.SkipReceived();
        await HelperEjectCrewAllowedAsync(peerRank1, EjectAuthLowerCrewId);
        await leader.WaitForRpcAsync(ejectLower);
        await lowerRank5.WaitForRpcAsync(ejectLower);
        Check.Equal(0L, await db.LongAsync($"SELECT faction_id FROM crews WHERE id={EjectAuthLowerCrewId}"),
            "Rank 5 crew is detached from faction");
        Check.Equal(0L, await db.LongAsync($"SELECT factionId FROM characters WHERE charId={lowerRank5.CharId}"),
            "Rank 5 crew captain loses faction affiliation");

        // 4. Peer Rank 1 leaves faction cleanly via 71 01, and Leader can still disband the non-orphaned faction via 77 01.
        leader.SkipReceived();
        await HelperLeaveFactionAsync(peerRank1);
        await leader.WaitForRpcAsync(ejectPeer);
        Check.Equal(0L, await db.LongAsync($"SELECT faction_id FROM crews WHERE id={EjectAuthPeerCrewId}"),
            "Peer Rank 1 crew detached cleanly on Leave Faction");

        leader.SkipReceived();
        leader.SendRpc("77 01");
        await leader.WaitForRpcAsync("77 01");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM factions WHERE id={EjectAuthFactionId} AND deleted_at IS NOT NULL"),
            "Non-orphaned faction disbands cleanly");
        Check.Equal((long)EjectAuthLeaderCrewId, await db.LongAsync($"SELECT crewId FROM characters WHERE charId={leader.CharId}"),
            "Leader keeps crew after disbanding faction");
        Check.Equal(0L, await db.LongAsync($"SELECT factionId FROM characters WHERE charId={leader.CharId}"),
            "Leader loses faction after disbanding faction");
    }

    private static async Task FactionEjectionAuthorityParity(ScenarioContext context)
    {
        var db = context.Database;
        await db.ExecuteAsync($"""
            INSERT INTO factions(id,name,master_player_handle,money)
            VALUES ({EjectAuthFactionId},'{EjectAuthFactionName}','EjectAuthCsr',500);
            INSERT INTO crews(id,crew_name,master_player_handle,money,org,faction_id,faction_rank)
            VALUES ({EjectAuthLeaderCrewId},'{EjectAuthLeaderCrewName}','EjectAuthCsr',200,1,{EjectAuthFactionId},1),
                   ({EjectAuthPeerCrewId},'{EjectAuthPeerCrewName}','QAOther',100,1,{EjectAuthFactionId},1),
                   ({EjectAuthLowerCrewId},'{EjectAuthLowerCrewName}','QAFriend',100,1,{EjectAuthFactionId},5);
            """);

        var leader = await context.AddPlayerAsync(new CharacterSeed("EjectAuthCsr")
        {
            X = EjectAuthOwnerX, Y = EjectAuthY, Z = EjectAuthZ,
            CrewId = EjectAuthLeaderCrewId, FactionId = EjectAuthFactionId, Info = 1000
        });
        var peerRank1 = await context.AddPlayerAsync(new CharacterSeed("QAOther")
        {
            X = EjectAuthPeerX, Y = EjectAuthY, Z = EjectAuthZ,
            CrewId = EjectAuthPeerCrewId, FactionId = EjectAuthFactionId, Info = 500
        });
        var lowerRank5 = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = EjectAuthLowerX, Y = EjectAuthY, Z = EjectAuthLowerZ,
            CrewId = EjectAuthLowerCrewId, FactionId = EjectAuthFactionId, Info = 500
        });
        await db.ExecuteAsync($"""
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
            VALUES ({EjectAuthLeaderCrewId},{leader.CharId},1,0,NOW()),
                   ({EjectAuthPeerCrewId},{peerRank1.CharId},1,0,NOW()),
                   ({EjectAuthLowerCrewId},{lowerRank5.CharId},1,0,NOW());
            """);

        await peerRank1.EnterWorldAsync();
        await lowerRank5.EnterWorldAsync();
        await leader.EnterWorldAsync();
        await ProveFactionEjectionAuthorityParityAsync(leader, peerRank1, lowerRank5, db);
    }
}
