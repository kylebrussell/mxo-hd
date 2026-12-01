using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Diagnostics;
using System.Linq;
using G=hds.MissionOpenFloorResolver;
namespace hds
{
    internal static class MissionOpenFloorPhasePlanner
    {
        // OURS computational admission policy, not a retail geometry or feasibility claim.
        internal const int SearchPolicyVersion=6;
        internal sealed class Limits
        {
            internal int BodyNodes {get;} internal int RouteGraphs {get;}
            internal Limits(int bodyNodes,int routeGraphs){if(bodyNodes<1||routeGraphs<1)throw new ArgumentOutOfRangeException();BodyNodes=bodyNodes;RouteGraphs=routeGraphs;}
            internal static readonly Limits Default=new Limits(4096,32);
        }
        internal sealed class Work {internal int BodyNodes,RouteGraphs,StaticRootGraphs;}
        internal sealed class Input
        {
            internal ushort ObjectId {get;} internal G.Request Request {get;}
            internal Input(ushort objectId,G.Request request){ObjectId=objectId;Request=request;}
        }
        internal sealed class Plan
        {
            internal IReadOnlyDictionary<ushort,G.Result> Results {get;} internal IReadOnlyList<ushort> Order {get;} internal int Attempts {get;} internal long Milliseconds {get;}
            internal long BodyNodes {get;} internal long RouteGraphs {get;}
            internal int StaticRootGraphs {get;} internal bool DirectSingle {get;}
            internal Plan(IDictionary<ushort,G.Result> results,IEnumerable<ushort> order,int attempts,long milliseconds,long bodyNodes,long routeGraphs,int staticRootGraphs=0,bool directSingle=false)
            {Results=new ReadOnlyDictionary<ushort,G.Result>(new Dictionary<ushort,G.Result>(results));Order=Array.AsReadOnly(order.ToArray());Attempts=attempts;Milliseconds=milliseconds;BodyNodes=bodyNodes;RouteGraphs=routeGraphs;StaticRootGraphs=staticRootGraphs;DirectSingle=directSingle;}
        }
        // Bounded deterministic search family: every authored cyclic rotation, then reverse rotations.
        // At most2n orders per root/all-candidate wave, first feasible. No source/site reroll,
        // timeout, margin relaxation or post-admission repacking.
        internal static IEnumerable<int[]> Orders(int count)
        {
            if(count<1)yield break;var seen=new HashSet<string>(StringComparer.Ordinal);
            foreach(bool reverse in new[]{false,true})for(int shift=0;shift<count;shift++)
            {
                var order=Enumerable.Range(0,count).Select(i=>(shift+(reverse?count-i:i))%count).ToArray();
                if(seen.Add(string.Join(",",order)))yield return order;
            }
        }
        internal static bool TryPlan(IReadOnlyList<Input> inputs,out Plan plan,out string refusal)
            =>TryPlan(inputs,out plan,out refusal,out _,Limits.Default);
        internal static bool TryPlan(IReadOnlyList<Input> inputs,out Plan plan,out string refusal,out Work work,Limits limits,bool directSingle=true)
        {
            work=new Work();var measured=work;if(limits==null)throw new ArgumentNullException(nameof(limits));
            plan=null;refusal="NoWholePhasePlacement";
            if(inputs==null||inputs.Count==0||inputs.Any(i=>i?.Request==null)||inputs.Select(i=>i.ObjectId).Distinct().Count()!=inputs.Count)return false;
            var watch=Stopwatch.StartNew();int attempts=0;
            if(inputs.Count==1&&directSingle)
            {
                // Positive probe only. Do not spend the whole phase budget searching direct candidates
                // before the expanded family can try its already-proven root-component alternatives.
                var input=inputs[0];var direct=G.Plan(input.Request,1,1,out int nodes,out int graphs);
                measured.BodyNodes=nodes;measured.RouteGraphs=graphs;
                if(direct.HasPlan&&G.ValidateRouteIds(input.Request,direct.RoutePolygons,direct.Route)&&G.ValidateSet(new[]{direct},out _))
                {
                    plan=new Plan(new Dictionary<ushort,G.Result>{{input.ObjectId,direct}},new[]{input.ObjectId},1,watch.ElapsedMilliseconds,nodes,graphs,0,true);refusal=null;return true;
                }
                // Probe-local exhaustion is not global exhaustion; carry its exact consumed work onward.
                if(measured.BodyNodes>=limits.BodyNodes){refusal="SearchExhausted:BodyNodes";return false;}
                if(measured.RouteGraphs>=limits.RouteGraphs){refusal="SearchExhausted:RouteGraphs";return false;}
            }
            var candidates=new Dictionary<ushort,G.ReplayableBodies>();
            // Each object's body sequence reads only its own request and the shared read-only scene, so they are prepared at
            // once (0.5-1 s each for an Office floor's Boxes). Taken in input order, so the first refusal or exception and the
            // counts are the ones the one-by-one loop gave.
            var prepared=new (bool Available,G.ReplayableBodies Values,string Refusal,bool GraphBuilt,System.Runtime.ExceptionServices.ExceptionDispatchInfo Error)[inputs.Count];
            System.Threading.Tasks.Parallel.For(0,inputs.Count,i=>
            {
                try
                {
                    bool available=G.TryBodySequence(inputs[i].Request,out var values,out var why,out bool graphBuilt);
                    prepared[i]=(available,values,why,graphBuilt,null);
                }
                catch(Exception ex){prepared[i]=(false,null,null,false,System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(ex));}
            });
            for(int i=0;i<inputs.Count;i++)
            {
                var (available,values,why,graphBuilt,error)=prepared[i];error?.Throw();refusal=why;if(graphBuilt)measured.StaticRootGraphs++;
                if(!available){refusal=refusal??"NoGeometricBodyCandidates";return false;}candidates.Add(inputs[i].ObjectId,values);
            }
            string lastRefusal="NoDisjointBodySet",exhausted=null;G.Result[] accepted=null;
            var testedSets=new HashSet<string>(StringComparer.Ordinal);
            foreach(int wave in new[]{0,1})
            {
                // Each existing order is a resumable DFS. One complete body set per turn
                // prevents the first order's final object from consuming every route graph.
                // The first trial is unchanged. All streams share the SAME work counters.
                var orders=Orders(inputs.Count).ToArray();
                var streams=new List<IEnumerator<G.BodyCandidate[]>>();
                IEnumerable<G.BodyCandidate[]> Sets(int[] order)
                {
                    var bodies=new G.BodyCandidate[inputs.Count];
                    IEnumerable<G.BodyCandidate[]> Search(int depth)
                    {
                        if(depth==order.Length){yield return (G.BodyCandidate[])bodies.Clone();yield break;}
                        int index=order[depth];
                        foreach(var body in candidates[inputs[index].ObjectId].Enumerate(wave==0))
                        {
                            if(wave==0&&!body.RootReachableCentre)continue;
                            if(measured.BodyNodes>=limits.BodyNodes){exhausted="SearchExhausted:BodyNodes";yield break;}
                            measured.BodyNodes++;
                            if(order.Take(depth).Any(i=>!G.BodiesClear(body,bodies[i])))continue;
                            bodies[index]=body;
                            foreach(var set in Search(depth+1))yield return set;
                            if(exhausted!=null)yield break;
                        }
                        bodies[index]=null;
                    }
                    foreach(var set in Search(0))yield return set;
                }
                foreach(var order in orders)streams.Add(Sets(order).GetEnumerator());
                var finished=new bool[streams.Count];bool remaining=true;
                try
                {
                    while(remaining)
                    {
                        remaining=false;
                        for(int i=0;i<streams.Count;i++)
                        {
                            if(finished[i])continue;
                            if(!streams[i].MoveNext())
                            {
                                finished[i]=true;
                                if(exhausted!=null){refusal=exhausted;return false;}
                                continue;
                            }
                            remaining=true;attempts++;
                            var bodies=streams[i].Current;
                            string key=string.Join(";",bodies.Select(b=>BitConverter.DoubleToInt64Bits(b.Centre.X)+":"+
                                BitConverter.DoubleToInt64Bits(b.Centre.Y)+":"+BitConverter.DoubleToInt64Bits(b.Centre.Z)));
                            if(!testedSets.Add(key))continue;
                            if(measured.RouteGraphs>=limits.RouteGraphs){refusal="SearchExhausted:RouteGraphs";return false;}
                            measured.RouteGraphs++;
                            if(G.RouteBodySet(bodies,out var result,out var reason))
                            {
                                accepted=result;
                                plan=new Plan(inputs.Select((input,j)=>(input.ObjectId,Result:accepted[j])).ToDictionary(x=>x.ObjectId,x=>x.Result),
                                    orders[i].Select(j=>inputs[j].ObjectId),attempts,watch.ElapsedMilliseconds,measured.BodyNodes,measured.RouteGraphs,measured.StaticRootGraphs);
                                return true;
                            }
                            lastRefusal=reason;
                        }
                    }
                }
                finally{foreach(var stream in streams)stream.Dispose();}
            }
            refusal="NoWholePhasePlacement:"+lastRefusal+";orders="+attempts;return false;
        }
    }
}
