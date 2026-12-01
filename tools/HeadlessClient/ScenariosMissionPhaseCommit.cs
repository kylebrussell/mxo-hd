using System.Globalization;
using System.Text.Json;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// After an ordinary exit, waits for <paramref name="phase"/> to be committed, then for its waypoint. Any 80 9e is no
    /// sign of the next phase: the lobby's street waypoint (#269) arrives first, and the next area is chosen and planned off
    /// the mission tick (#1517, #1548) before the phase commits. The waypoint must point at the new phase's way in, or, while
    /// the player is still in a street-guided building, that building's public door, and come after the phase's briefing (80 a3).
    /// </summary>
    private static async Task<MissionProgress.SavedState> WaitForCommittedPhase(ScenarioContext context,HeadlessPlayer player,int phase,int rpcCursor)
    {
        string wanted=phase.ToString(CultureInfo.InvariantCulture);
        await player.WaitUntilAsync(()=>context.Database.ScalarAsync($"SELECT IFNULL((SELECT JSON_EXTRACT(payload,'$.Phase') FROM char_active_missions WHERE charId={player.CharId}),'NULL')").GetAwaiter().GetResult()==wanted,
            "phase "+phase+" committed after the ordinary exit",TimeSpan.FromSeconds(30));
        var now=await MissionCheckpoint(context,player);Check.Equal(phase,now.Phase,"Committed phase after the ordinary exit");
        var guided=now.Waypoints.Select(w=>new[]{w.x,w.y,w.z}).ToList();Check.That(guided.Count>0,"Committed phase has a waypoint");
        if(now.StreetAccess.ValueKind==JsonValueKind.Object)
            foreach(var w in now.StreetAccess.GetProperty("Witnesses").EnumerateArray())
                if(w.TryGetProperty("Context",out var street)&&street.ValueKind==JsonValueKind.Object&&street.TryGetProperty("Door",out var door)&&door.ValueKind==JsonValueKind.Object)
                    guided.Add(door.GetProperty("Position").EnumerateArray().Select(v=>v.GetDouble()).ToArray());
        bool Briefed(byte[] b)=>b.Length>2&&b[0]==0x80&&b[1]==0xa3;
        bool Guided(byte[] b)=>b.Length>=27&&b[0]==0x80&&b[1]==0x9e&&b[2]==0&&guided.Any(g=>Enumerable.Range(0,3).All(i=>BitConverter.ToDouble(b,3+8*i)==g[i]));
        await player.WaitUntilAsync(()=>player.World.RpcSnapshot().Skip(rpcCursor).Select(r=>r.Bytes).SkipWhile(b=>!Briefed(b)).Skip(1).Any(Guided),
            "phase "+phase+" briefing, then its elevator or street-guidance waypoint",TimeSpan.FromSeconds(10));
        return now;
    }
}
