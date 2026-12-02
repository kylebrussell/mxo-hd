using System.Text.Json;
using hds;
namespace HeadlessClient;

// Exact RNG inputs and deterministic site identities (re-pinned for #1503 lazy random site admission).
public static class Rollback842Fixture
{
    public const int InitialSeed=1821579883,Phase1Seed=1821541235;
    public const string Phase0Fingerprint="CBA90BD052592F00D5F89B23ACBAF3C5D13A5315357586285D0D2010F5B9BFD9";
    public const string Phase1Fingerprint="4E02169EB5EEA82573AE07C3913721284AD22D9AA6799AEFCE925EA57A79237B";
    public const string ChoiceHash="EDDD72B2CAEA129F5F4C5E404E21CE1CDDB112D6C6B8994D91F6B849F38261C0";
    public static bool MatchesSafe(ViewCreation view,IReadOnlyList<double> centre,string quaternion,ushort instance) =>
        view.Goid==552&&view.Attributes.TryGetValue("Position",out var p)&&p.Length==24&&
        Enumerable.Range(0,3).All(i=>BitConverter.ToDouble(p,i*8)==centre[i])&&
        view.Attributes.TryGetValue("Orientation",out var q)&&q.SequenceEqual(Convert.FromHexString(quaternion))&&
        view.Attributes.TryGetValue("MissionKey",out var key)&&key.SequenceEqual(new byte[]{0xff,(byte)instance,(byte)(instance>>8),2});
    public static void PreGet(double[] position)
    {Check.That(position.SequenceEqual(new double[]{27700,1295,11550}),"Exact failed pre-Get position preserved");}
    public static void Phase0(MissionProgress.SavedState state)
    {
        Check.Equal(399905,state.Mission,"Exact failed mission");Check.Equal(0,state.Phase,"Still phase0 before Get");
        var door=state.SiteDoors.Single();Check.Equal(219152416u,door.mxoStaticId,"Exact initial site door");
        Check.That(new[]{door.pos_x,door.pos_y,door.pos_z}.SequenceEqual(new double[]{28800,1345,14700}),"Exact initial site pose");
        var courier=state.Mobs.Single(m=>m.Name=="Checkpoint Courier");
        PreGet(new[]{courier.X+100,courier.Y,courier.Z});Check.Equal(0,state.Done.Length,"No goal earned before ordinary Get");
    }
    public static void Phase1(MissionProgress.SavedState state)
    {
        Check.Equal(1,state.Phase,"Exact reproduced phase1 admitted");
        var originalSite=state.OpenFloorSites!.Single(s=>s.DoorKey==219152416);
        Check.Equal(Phase0Fingerprint,originalSite.Fingerprint,"Original phase0 catalog fingerprint preserved in v2 history");
        var site=state.OpenFloorSites.Single(s=>s.DoorKey==249561733);
        Check.Equal(Phase1Fingerprint,site.Fingerprint,"Exact failed selected site fingerprint");
        var obj=state.Objects.Single();Check.Equal((ushort)552,obj.Goid,"Same generated Safe");
        Check.Equal(249561304u,obj.Spot.mxoStaticId,"Exact failed source, never seed-hop");
        var choices=new[]{new MissionOpenFloorChoice(obj.Id,obj.Goid,JsonSerializer.Serialize(obj.Spot,new JsonSerializerOptions{IncludeFields=true}))};
        string hash=Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(JsonSerializer.Serialize(choices,new JsonSerializerOptions{IncludeFields=true}))));
        Check.Equal(ChoiceHash,hash,"Exact failed canonical source choices");
    }
}
