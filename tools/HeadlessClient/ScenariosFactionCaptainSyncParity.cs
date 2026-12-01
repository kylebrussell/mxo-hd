using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int CapSyncOwnerX = 16900;
    public const int CapSyncMateX = 17120;
    public const int CapSyncPeerX = 17000;
    public const int CapSyncY = 495;
    public const int CapSyncZ = 6400;
    public const int CapSyncPeerZ = 6560;
    public const int CapSyncOwnerCrewId = 9751;
    public const int CapSyncPeerCrewId = 9752;
    public const int CapSyncFactionId = 9753;
    public const string CapSyncOwnerCrewName = "QACsrCrew";
    public const string CapSyncPeerCrewName = "QAPeerCrew";
    public const string CapSyncFactionName = "QACapSyncFac";

    public static Task<object> HelperLeaveCrewAsync(HeadlessPlayer actor)
    {
        actor.SkipReceived();
        actor.SendRpc("71 02");
        return Task.FromResult<object>(new { actor = actor.Handle, leftCrew = true });
    }

    public static async Task ProveFactionCaptainSyncParityAsync(
        HeadlessPlayer csr, HeadlessPlayer mate, HeadlessPlayer peer, ThrowawayDatabase db)
    {
        // 1. Make Captain (75 02) on a faction-leading crew must send 7e (FactionCrewCaptain) to ALL faction members
        //    — including CSR (outgoing captain) and mate (new captain), not just peer — with zero redundant 7c.
        int csr7cBefore = csr.Received("7c").Count;
        int mate7cBefore = mate.Received("7c").Count;
        int peer7cBefore = peer.Received("7c").Count;
        csr.SkipReceived();
        mate.SkipReceived();
        peer.SkipReceived();

        csr.SendRpc($"75 02 {Le(mate.CharId)}");
        await csr.WaitForRpcAsync($"75 02 {Le(mate.CharId)}");
        await mate.WaitForRpcAsync($"75 02 {Le(mate.CharId)}");

        string capToMate = $"7e {Le((uint)CapSyncOwnerCrewId)} {Le(mate.CharId)}";
        foreach (var (viewer, before7c) in new[] { (csr, csr7cBefore), (mate, mate7cBefore), (peer, peer7cBefore) })
        {
            var capRpc = await viewer.WaitForRpcAsync(capToMate);
            Check.Equal(42, capRpc.Bytes.Length, $"{viewer.Handle} receives 42-byte 7e after Make Captain");
            Check.Equal(mate.Handle, Encoding.ASCII.GetString(capRpc.Bytes, 9, 32).TrimEnd('\0'),
                $"{viewer.Handle} 7e names {mate.Handle} as new captain");
            Check.Equal((byte)1, capRpc.Bytes[41], $"{viewer.Handle} 7e marks {mate.Handle} online");
            Check.Equal(before7c, viewer.Received("7c").Count,
                $"{viewer.Handle} receives zero redundant 7c after Make Captain");
        }
        Check.Equal(mate.Handle, await db.ScalarAsync($"SELECT master_player_handle FROM factions WHERE id={CapSyncFactionId}"),
            "Faction master persisted as mate after Make Captain");

        // 2. Captain Leave Crew (71 02) handing leadership back to CSR must send incremental 7e to CSR and peer
        //    instead of re-sending full 7c mode 1+2 (which would re-print "<crew> has joined the faction." and duplicate rows).
        int csr7cBeforeLeave = csr.Received("7c").Count;
        int peer7cBeforeLeave = peer.Received("7c").Count;
        csr.SkipReceived();
        peer.SkipReceived();

        await HelperLeaveCrewAsync(mate);
        await csr.WaitForRpcAsync($"72 02 {Le(mate.CharId)}");
        await csr.WaitForRpcAsync($"75 02 {Le(csr.CharId)}");

        string capBackToCsr = $"7e {Le((uint)CapSyncOwnerCrewId)} {Le(csr.CharId)}";
        foreach (var (viewer, before7c) in new[] { (csr, csr7cBeforeLeave), (peer, peer7cBeforeLeave) })
        {
            var capRpc = await viewer.WaitForRpcAsync(capBackToCsr);
            Check.Equal(42, capRpc.Bytes.Length, $"{viewer.Handle} receives 42-byte 7e after Captain Leave Crew");
            Check.Equal(csr.Handle, Encoding.ASCII.GetString(capRpc.Bytes, 9, 32).TrimEnd('\0'),
                $"{viewer.Handle} 7e names {csr.Handle} as restored captain");
            Check.Equal((byte)1, capRpc.Bytes[41], $"{viewer.Handle} 7e marks {csr.Handle} online");
            Check.Equal(before7c, viewer.Received("7c").Count,
                $"{viewer.Handle} receives zero redundant 7c on Captain Leave Crew");
        }
        Check.Equal(csr.Handle, await db.ScalarAsync($"SELECT master_player_handle FROM factions WHERE id={CapSyncFactionId}"),
            "Faction master persisted back to CSR after Captain Leave Crew");
        Check.Equal(0L, await db.LongAsync($"SELECT crewId FROM characters WHERE charId={mate.CharId}"),
            "Departed captain is now unaffiliated");
    }

    private static async Task FactionCaptainSyncParity(ScenarioContext context)
    {
        var db = context.Database;
        await db.ExecuteAsync($"""
            INSERT INTO factions(id,name,master_player_handle,money)
            VALUES ({CapSyncFactionId},'{CapSyncFactionName}','CapSyncCsr',500);
            INSERT INTO crews(id,crew_name,master_player_handle,money,org,faction_id,faction_rank)
            VALUES ({CapSyncOwnerCrewId},'{CapSyncOwnerCrewName}','CapSyncCsr',200,1,{CapSyncFactionId},1),
                   ({CapSyncPeerCrewId},'{CapSyncPeerCrewName}','QAOther',100,1,{CapSyncFactionId},5);
            """);

        var csr = await context.AddPlayerAsync(new CharacterSeed("CapSyncCsr")
        {
            X = CapSyncOwnerX, Y = CapSyncY, Z = CapSyncZ,
            CrewId = CapSyncOwnerCrewId, FactionId = CapSyncFactionId, Info = 1000
        });
        var mate = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = CapSyncMateX, Y = CapSyncY, Z = CapSyncZ,
            CrewId = CapSyncOwnerCrewId, FactionId = CapSyncFactionId, Info = 500
        });
        var peer = await context.AddPlayerAsync(new CharacterSeed("QAOther")
        {
            X = CapSyncPeerX, Y = CapSyncY, Z = CapSyncPeerZ,
            CrewId = CapSyncPeerCrewId, FactionId = CapSyncFactionId, Info = 500
        });
        await db.ExecuteAsync($"""
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
            VALUES ({CapSyncOwnerCrewId},{csr.CharId},1,0,NOW()),
                   ({CapSyncOwnerCrewId},{mate.CharId},0,1,NOW()),
                   ({CapSyncPeerCrewId},{peer.CharId},1,0,NOW());
            """);

        await mate.EnterWorldAsync();
        await peer.EnterWorldAsync();
        await csr.EnterWorldAsync();
        await ProveFactionCaptainSyncParityAsync(csr, mate, peer, db);
    }
}
