using MxoHd.PacketResearch;
using hds;
namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>A mission's keyed hostile is not a passer-by's opponent (client.dll IsOpponent's MissionKey test, retail
    /// serverrules.MissionTeamCheck): it neither attacks them on sight nor accepts their 40, which is refused with 4d
    /// reason 24; its holder still fights and defeats it.</summary>
    private static async Task MissionOutsiderNotOpponent(ScenarioContext context)
    {
        const string Guard = "Keyed Guard";
        var holderSeed=new CharacterSeed("KeyHolder"){Level=50,Organization=3,X=23828,Y=495,Z=10984};
        var players=await context.AddPlayersInWorldAsync(holderSeed,holderSeed with {Handle="KeyOutsider",Z=14234,
            Experience=(int)PlayerProgression.ExperienceForLevel(50),Health=5000,MaxHealth=5000,InnerStrength=2000,MaxInnerStrength=2000,
            OwnedLoadedAbilities=new ushort[]{2,17,158,330,493,1006}.Select(id=>(id,(ushort)50)).ToArray()});
        var holder=players[0];var outsider=players[1];
        int logStart=context.Server.DebugLog().Length;
        holder.SendRpc("80 94 05 00 03");await holder.WaitForTextAsync("Mission Outsider Fixture");await holder.WaitForRpcAsync("80 97 05 00");
        holder.SendRpc("80 98 06 00 00 00 01 02 00");await holder.WaitForRpcAsync("80 99");
        holder.SendRpc("80 9b 07 00 01");await holder.WaitForRpcAsync("80 9c");
        var seen=await outsider.WaitForViewNamedAsync(Guard);
        Check.That(seen.Attributes.TryGetValue("MissionKey",out var key)&&key.Length==4&&key[3]==2,"The passer-by sees the guard with its mission key");

        // Half a metre from an attacks-on-sight hostile for several aggro checks: another mission's NPC leaves them alone.
        await Task.Delay(TimeSpan.FromSeconds(8));
        string quiet=context.Server.DebugLog()[logStart..];
        Check.That(!quiet.Contains($"[AGGRO] {Guard}",StringComparison.Ordinal),"Another player's mission hostile does not aggro the passer-by (from its spawn on)");

        int outsiderStart=outsider.World.RpcSnapshot().Count;
        outsider.SendRpc("3d 01");
        outsider.SendRpc($"40 {Le(seen.ViewId)} {Le((ushort)seen.SpawnId)} 00 00 00 00 00 00 00");
        await outsider.WaitForRpcAsync($"4d 18 00 00 00 {Le(seen.ViewId)} {Le((ushort)seen.SpawnId)}");
        Check.That(!context.Server.DebugLog()[logStart..].Contains("Round 1",StringComparison.Ordinal),"No interlock starts for the passer-by");

        // An attack ability is refused the same way, and lands nothing.
        outsider.SendRpc(new AbilityUseRecord(330,DuelPackets.Handle(seen.ViewId,seen.SpawnId),0,0,0,0,0x6b,0x6b,0,0).Encode());
        await outsider.WaitForRpcAsync($"4d 18 00 00 00 {Le(seen.ViewId)} {Le((ushort)seen.SpawnId)}",TimeSpan.FromSeconds(15));
        await Task.Delay(TimeSpan.FromSeconds(1));
        Check.That(!context.Server.DebugLog()[logStart..].Contains($"[ABILITY] 330 lands on view {seen.ViewId} ",StringComparison.Ordinal),
            "The passer-by's attack ability does not land on another player's mission hostile");

        var mine=await holder.WaitForViewNamedAsync(Guard);
        Check.That(mine.Attributes.TryGetValue("MissionKey",out var own)&&own.SequenceEqual(key),"Holder and passer-by see the same key");
        holder.SendRpc("3d 01");
        holder.SendRpc($"40 {Le(mine.ViewId)} {Le((ushort)mine.SpawnId)} 00 00 00 00 00 00 00");
        await holder.WaitForRpcAsync("80 a0 01 06 00 01",TimeSpan.FromSeconds(60));
        Check.Equal(0,outsider.World.RpcSnapshot().Skip(outsiderStart).Count(r=>r.Bytes.Length>1&&r.Bytes[0]==0x80&&r.Bytes[1]==0xa0),"The passer-by gets no mission progress");
    }
}
