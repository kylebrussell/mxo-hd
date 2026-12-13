using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using hds.shared;

namespace hds
{
    /// <summary>One movement clock for visible ordinary NPCs. Mission actors and pets have their own controllers.</summary>
    public static class MobMotion
    {
        // Retail medians of NPC 02 0e records in research/packet-dumps, in world units per second
        // (research/combat/measure_npc_movement.py -> npc-movement-speeds.json): walk mode 1 169.4 over 4986 legs,
        // run mode 3 436.7 over 257 legs in 14 logs. Wander walks; pursuit runs.
        public const double WalkSpeed = 169.4, ChaseSpeed = 436.7, WanderRadius = 500;
        private const int MinimumIdleSeconds = 8, MaximumIdleSeconds = 15;
        private const double SelectionGraceSeconds = 2;
        private const double ChaseReplanDistance = 100;
        private sealed class Motion
        {
            public double Updated, WaitUntil;
            public double[] Goal;
            public bool HasGoal;
            public double GoalX, GoalY, GoalZ;
            public WorldClient Target;
            public TimedEffects.Active Enrage;
            public NavPoint[] Path;
            public double[] PathTarget;
            public int Waypoint;
            public int Life;
            public bool Walking, Holding, TakeoverPending;
            public bool IntroPursuit;
            public Random Random;

            public void SetGoal(double x, double y, double z)
            {
                HasGoal = true;
                GoalX = x;
                GoalY = y;
                GoalZ = z;
                Goal = null;
            }

            public void SetGoal(double[] coords)
            {
                if (coords == null || coords.Length != 3)
                {
                    ClearGoal();
                    return;
                }
                HasGoal = true;
                GoalX = coords[0];
                GoalY = coords[1];
                GoalZ = coords[2];
                Goal = coords;
            }

            public void ClearGoal()
            {
                HasGoal = false;
                Goal = null;
            }
        }
        private static readonly object sync = new object();
        private static readonly Dictionary<Mob,Motion> moving = new Dictionary<Mob,Motion>();
        private static int activeChaserCount;
        private static long visiblePassCounter;

        private static void SetTarget(Motion state, WorldClient target)
        {
            bool hadTarget = state.Target != null;
            bool hasTarget = target != null;
            if (hadTarget != hasTarget)
            {
                Interlocked.Add(ref activeChaserCount, hasTarget ? 1 : -1);
            }
            state.Target = target;
        }

        internal static int? QaSeed(string dev,string database,string raw) => dev=="1" && database!=null &&
            database.StartsWith("mxotest_",StringComparison.Ordinal) && database.Length>8 &&
            database.All(c=>char.IsAsciiLetterOrDigit(c)||c=='_') && int.TryParse(raw,out int seed) ? seed : (int?)null;

        private static int? ReadQaSeed() => QaSeed(
            Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS"),
            Store.config?.dbParams?.DatabaseName,
            Environment.GetEnvironmentVariable("MXO_QA_MOB_WANDER_SEED"));

        private static Motion New(Mob mob, double now, int? qaSeed = null, bool seedResolved = false)
        {
            var seed = seedResolved ? qaSeed : ReadQaSeed();
            var random=seed.HasValue?new Random(unchecked(seed.Value^(int)mob.getEntityId())):new Random();
            return new Motion{Updated=now,WaitUntil=now+random.Next(MinimumIdleSeconds,MaximumIdleSeconds+1),
                Life=mob.DeathGeneration,Random=random};
        }
        public static bool Chasing(Mob mob)
        {
            if (mob == null || Volatile.Read(ref activeChaserCount) == 0) return false;
            lock(sync) return moving.TryGetValue(mob,out var state)&&state.Target!=null;
        }
        internal static bool HoldingFor(Mob mob,WorldClient client)
        {
            if (mob == null || client == null || Volatile.Read(ref activeChaserCount) == 0) return false;
            lock(sync)
                return moving.TryGetValue(mob,out var state)&&state.Life==mob.DeathGeneration&&
                    state.Holding&&ReferenceEquals(state.Target,client);
        }
        internal static void ResetFixtureMotion(Mob mob)
        {
            lock (sync)
            {
                if (moving.TryGetValue(mob, out var removed))
                {
                    SetTarget(removed, null);
                    moving.Remove(mob);
                }
            }
        }
        private static double[] Position(Mob mob)=>new[]{mob.getXPos(),mob.getYPos(),mob.getZPos()};
        private static double[] Position(WorldClient client)
        {
            double x=0,y=0,z=0;NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(),ref x,ref y,ref z);
            return new[]{x,y,z};
        }
        internal static bool Ordinary(Mob mob)=>mob!=null&&mob.missionInstance==0&&mob.pet==null&&!mob.getIsDead()&&mob.getIsSpawned();
        internal static bool CanPursue(Mob mob)=>mob!=null&&mob.pet==null&&!mob.getIsDead()&&mob.getIsSpawned()&&(mob.missionInstance==0||!mob.isFriendly&&!mob.PassiveTarget);
        internal static bool Step(ushort district,double[] from,double[] target,double seconds,double speed,out NavPoint next)
        {
            next=default;
            if(from?.Length!=3||target?.Length!=3)return false;
            return Step(district,from[0],from[1],from[2],target[0],target[1],target[2],seconds,speed,out next);
        }

        internal static bool Step(ushort district,double fx,double fy,double fz,double tx,double ty,double tz,double seconds,double speed,out NavPoint next)
        {
            next=default;
            if(!double.IsFinite(fx)||!double.IsFinite(fy)||!double.IsFinite(fz)||
                !double.IsFinite(tx)||!double.IsFinite(ty)||!double.IsFinite(tz)||
                !double.IsFinite(seconds)||seconds<=0||!double.IsFinite(speed)||speed<=0||Math.Abs(fy-ty)>150)return false;
            double dx=tx-fx,dz=tz-fz,distance=Math.Sqrt(dx*dx+dz*dz);
            if(distance<.01)return false;
            double fraction=Math.Min(1,speed*Math.Min(seconds,1)/distance);
            double x=fx+dx*fraction,z=fz+dz*fraction;
            if(!NavMesh.Locate(district,fx,fy,fz,out var origin)||
                !NavMesh.Locate(district,x,fy,z,out var at)||Math.Abs(at.floorY-origin.floorY)>150)return false;
            next=new NavPoint{x=x,y=at.floorY+95,z=z,location=at};
            // Check the whole segment, not only its endpoint; a wall can have mapped floor on both sides.
            return NavMesh.HasSightPath(district,fx,fy,fz,next.x,next.y,next.z);
        }
        internal static bool BeginChase(WorldClient client,Mob mob,TimedEffects.Active enrage=null,bool introPursuit=false)
        {
            if(!CanPursue(mob)||client?.playerData==null)return false;
            lock(sync)
            {
                if(!moving.TryGetValue(mob,out var state))moving[mob]=state=New(mob,TimeUtils.GetSimTimeSeconds());
                if(state.Target!=null&&!ReferenceEquals(state.Target,client))return false;
                var from=Position(mob);var target=Position(client);
                double distSq=DistanceSquared(from,target);
                bool canFireFromHere=enrage==null&&MobSupportingFire.CanFireAt(mob,Math.Sqrt(distSq))&&CombatSight.Between(client,mob);
                if(!canFireFromHere&&(!NavMesh.HasSightPath(mob.getDistrict(),from[0],from[1],from[2],target[0],target[1],target[2]) ||
                    (!MobAggro.ReachedMeleeDistance(distSq) &&
                     !Step(mob.getDistrict(),from,target,.5,ChaseSpeed,out _))))
                {
                    if(!PlanChase(mob.getDistrict(), state, from, target))return false;
                }
                else state.Path = null;
                SetTarget(state, client); state.Enrage=enrage;state.IntroPursuit=introPursuit;state.ClearGoal();return true;
            }
        }

        private static bool PlanChase(ushort district, Motion state, double[] from, double[] target)
        {
            state.Path = NavMesh.WalkingPath(district, from, target);
            state.PathTarget = target;
            state.Waypoint = 0;
            return state.Path.Length != 0;
        }

        private static double DistanceSquared(double[] a, double[] b)
        {
            double dx = a[0] - b[0], dz = a[2] - b[2];
            return dx * dx + dz * dz;
        }

        private static bool ChaseGoal(ushort district, Motion state, double[] from, double[] target, bool straight)
        {
            if (straight)
            {
                MobAggro.StopPoint(target[0], target[2], from[0], from[2], MobAggro.MeleeDistanceUnits, out double x, out double z);
                state.SetGoal(x, target[1], z);
                state.Path = null;
                return true;
            }

            bool routeExpired = state.Path == null || state.Waypoint >= state.Path.Length ||
                DistanceSquared(state.PathTarget, target) >= ChaseReplanDistance * ChaseReplanDistance;
            if (routeExpired && !PlanChase(district, state, from, target)) return false;
            while (state.Waypoint < state.Path.Length)
            {
                var goal = state.Path[state.Waypoint].Position;
                if (DistanceSquared(from, goal) > 0.0001)
                {
                    state.SetGoal(goal);
                    return true;
                }
                state.Waypoint++;
            }
            return false;
        }
        private static void Stop(Mob mob,Motion state,double now,bool publishArrival=false,List<WorldClient> recipientsOverride=null)
        {
            if(state.Walking||publishArrival)
            {
                mob.currentState=(int)Mob.statusList.STANDING;
                mob.updateAnimation((byte)Mob.Animations.STAND, recipientsOverride);
            }
            state.Walking=false;state.Holding=false;state.TakeoverPending=false;state.ClearGoal();SetTarget(state, null);state.Enrage=null;state.Path=null;
            state.WaitUntil=now+state.Random.Next(MinimumIdleSeconds,MaximumIdleSeconds+1);
        }
        private static void QueueTakeover(Mob mob,Motion state,WorldClient target,ClientView view)
        {
            if(state.TakeoverPending)return;
            state.TakeoverPending=true;
            var owner=target.playerData;
            var epoch=target.TransportFence.Capture();
            DelayedActions.AfterFor(target,.15,()=>
            {
                lock(sync)
                {
                    state.TakeoverPending=false;
                    double now=TimeUtils.GetSimTimeSeconds();
                    if(!moving.TryGetValue(mob,out var current)||current!=state||!state.Holding||
                        state.Life!=mob.DeathGeneration||target.playerData!=owner||target.TransportFence.Capture()!=epoch||
                        !ReferenceEquals(state.Target,target)||!MobAggro.RetryReady(target,now)||
                        !CombatManager.GetHandler(target).CanStartNpcAggro||Stealth.Current(target)!=null||
                        mob.getDistrict()!=owner.getDistrictId()||target.viewMan.FindViewForEntity(mob.getEntityId())!=view)
                        return;

                    var to=Position(target);
                    double distanceSquared=DistanceSquared(to,Position(mob));
                    bool canMelee=MobAggro.ReachedMeleeDistance(distanceSquared)&&NavMesh.HasSightPath(mob.getDistrict(),mob.getXPos(),mob.getYPos(),mob.getZPos(),to[0],to[1],to[2]);
                    bool canFire=MobSupportingFire.CanFireAt(mob,Math.Sqrt(distanceSquared))&&CombatSight.Between(target,mob);
                    if(!(canMelee||canFire)||
                        !MobAggro.SameFloor(to[1],mob.getYPos())||
                        ControlActions.Incapacitated(mob))
                        return;
                    Stop(mob,state,now);
                    MobAggro.Attack(target,mob,view,to[0],to[1],to[2]);
                }
            });
        }
        [ThreadStatic] private static List<Mob> visibleListScratch;
        [ThreadStatic] private static HashSet<Mob> selectedScratch;
        [ThreadStatic] private static double[] fromScratch;

        internal static void Tick(List<WorldClient> clients,Dictionary<ulong,Mob> mobs,double now,int worldCacheGeneration = 0)
        {
            List<Mob> visible = visibleListScratch;
            if (visible == null) visibleListScratch = visible = new List<Mob>(64);
            HashSet<Mob> selected = selectedScratch;
            if (selected == null) selectedScratch = selected = new HashSet<Mob>(16);
            visible.Clear();
            selected.Clear();
            long passId = Interlocked.Increment(ref visiblePassCounter);
            bool qaSeedResolved = false;
            int? qaSeed = null;
            try
            {
            for(int ci=0;ci<clients.Count;ci++)
            {
                var client=clients[ci];
                if(client?.playerData!=null&&client.Alive&&client.playerData.getOnWorld()&&!client.playerData.waitForRPCShutDown)
                {
                    var data=client.playerData;
                    // The native client selects the NPC when opening its radial.
                    client.viewMan.CollectVisibleMobs(mobs,worldCacheGeneration,data.getDistrictId(),data.isDead,
                        data.currentSelectedTargetViewId,data.currentSelectedTargetSpawnId,passId,visible,selected);
                }
            }
            bool anySelected = selected.Count > 0;
            lock(sync)
            {
                List<Mob> stale=null;
                foreach(var kv in moving)
                {
                    if(kv.Key.LastVisiblePassId != passId)
                    {
                        if(stale==null)stale=new List<Mob>();
                        stale.Add(kv.Key);
                    }
                }
                if(stale!=null)
                {
                    for(int i=0;i<stale.Count;i++)
                    {
                        Mob staleMob = stale[i];
                        if (moving.TryGetValue(staleMob, out var removed))
                        {
                            SetTarget(removed, null);
                            moving.Remove(staleMob);
                        }
                    }
                }
                for(int vi=0;vi<visible.Count;vi++)
                {
                    Mob mob = visible[vi];
                    if(!moving.TryGetValue(mob,out var state)||state.Life!=mob.DeathGeneration)
                    {
                        if (state != null) SetTarget(state, null);
                        if (!qaSeedResolved)
                        {
                            qaSeed = ReadQaSeed();
                            qaSeedResolved = true;
                        }
                        moving[mob]=state=New(mob,now,qaSeed,true);
                    }
                    double elapsed=now-state.Updated;state.Updated=now;
                    if(mob.getCombatTarget()!=null){state.ClearGoal();SetTarget(state, null);state.Enrage=null;state.Path=null;state.Walking=false;state.Holding=false;state.TakeoverPending=false;continue;}
                    if(state.Target==null&&anySelected&&selected.Contains(mob))
                    {
                        if(state.HasGoal||state.Walking)Stop(mob,state,now,recipientsOverride:clients);
                        state.WaitUntil=Math.Max(state.WaitUntil,now+SelectionGraceSeconds);
                        continue;
                    }
                    if(!ControlActions.CanMove(mob))
                    {
                        if(state.Walking)
                        {
                            mob.currentState=(int)Mob.statusList.STANDING;
                            mob.updateAnimation((byte)Mob.Animations.STAND,clients);
                            state.Walking=false;
                        }
                        continue;
                    }
                    // Fast exit for idle standing mobs that are neither chasing, walking, nor ready to wander:
                    // avoids touching NavMesh or allocating per-tick buffers on every 500 ms visibility pass.
                    if (state.Target == null && !state.HasGoal && (!Mob.WanderEnabled || !Ordinary(mob) || now < state.WaitUntil))
                    {
                        continue;
                    }
                    double fx=mob.getXPos(),fy=mob.getYPos(),fz=mob.getZPos();
                    double speed=WalkSpeed;
                    if(state.Target!=null)
                    {
                        var target=state.Target;
                        var enrage=state.Enrage;
                        if(!target.Alive||target.playerData.isDead||target.playerData.duelDeath||!target.playerData.getOnWorld()||
                            target.playerData.waitForRPCShutDown||target.playerData.worldChangePending||
                            target.playerData.getDistrictId()!=mob.getDistrict()||Stealth.Current(target)!=null||
                            enrage!=null&&!TimedEffects.ForMob(mob).Effects.IsCurrent(enrage,now))
                        {Stop(mob,state,now,recipientsOverride:clients);continue;}
                        var to=Position(target);
                        double leashDx=to[0]-mob.xBase,leashDz=to[2]-mob.zBase;
                        if(Math.Abs(fy-to[1])>150||leashDx*leashDx+leashDz*leashDz>25000000)
                        {Stop(mob,state,now,recipientsOverride:clients);continue;}
                        bool straight=NavMesh.HasSightPath(mob.getDistrict(),fx,fy,fz,to[0],to[1],to[2]);
                        double dxTo=to[0]-fx,dzTo=to[2]-fz;
                        double distanceSquared=dxTo*dxTo+dzTo*dzTo;
                        bool meleeReached=straight&&MobAggro.ReachedMeleeDistance(distanceSquared);
                        var handler=CombatManager.GetHandler(target);
                        bool inNpcFight=MobAggro.HasActiveNpcFight(target);
                        if(state.IntroPursuit && (inNpcFight || !straight || distanceSquared > 1000 * 1000 ||
                            StreetEncounters.AtHardline(mob.getDistrict(),to[0],to[1],to[2])))
                        {
                            Stop(mob,state,now,recipientsOverride:clients);
                            continue;
                        }
                        double distTo=Math.Sqrt(distanceSquared);
                        bool firingPosition=enrage==null&&MobSupportingFire.CanFireAt(mob,distTo)&&CombatSight.Between(target,mob);
                        if(inNpcFight&&firingPosition)
                            MobSupportingFire.TryFire(target,mob,distTo,now);
                        if(meleeReached||firingPosition)
                        {
                            var view=target.viewMan.FindViewForEntity(mob.getEntityId());
                            if(view?.viewCreated!=true||view.viewNeedsToBeDeleted)
                            {Stop(mob,state,now,recipientsOverride:clients);continue;}
                            if(inNpcFight&&enrage==null)
                            {
                                if(!state.Holding)
                                {
                                    mob.currentState=(int)Mob.statusList.STANDING;
                                    mob.updateAnimation((byte)Mob.Animations.STAND,clients);
                                    if(!firingPosition)
                                        Output.WriteDebugLog($"[AGGRO] {mob.getName()} holds at melee range of {target.playerData.getCharID()} (view {view.ViewID})");
                                }
                                state.Walking=false;state.Holding=true;state.ClearGoal();
                            }
                            else if(state.Holding&&handler.CanStartNpcAggro)
                            {
                                if(MobAggro.RetryReady(target,now)) QueueTakeover(mob,state,target,view);
                            }
                            else
                            {
                                Stop(mob,state,now,recipientsOverride:clients);
                                DelayedActions.AfterFor(target,0,()=>MobAggro.Attack(target,mob,view,to[0],to[1],to[2],enrage));
                            }
                            continue;
                        }
                        state.Holding=false;
                        double[] fromArr = fromScratch ?? (fromScratch = new double[3]);
                        fromArr[0]=fx;fromArr[1]=fy;fromArr[2]=fz;
                        if(!ChaseGoal(mob.getDistrict(),state,fromArr,to,straight)){Stop(mob,state,now,recipientsOverride:clients);continue;}
                        speed=ChaseSpeed;
                    }
                    else if(!state.HasGoal&&Mob.WanderEnabled&&Ordinary(mob)&&now>=state.WaitUntil)
                    {
                        double[] fromArr = fromScratch ?? (fromScratch = new double[3]);
                        fromArr[0]=fx;fromArr[1]=fy;fromArr[2]=fz;
                        for(int attempt=0;attempt<12;attempt++)
                        {
                            double angle=state.Random.NextDouble()*Math.PI*2,radius=WanderRadius*Math.Sqrt(state.Random.NextDouble());
                            if(NavMesh.Project(mob.getDistrict(),mob.xBase+Math.Cos(angle)*radius,mob.yBase,mob.zBase+Math.Sin(angle)*radius,
                                out var goal,maxDistance:25,reachableFrom:fromArr,requireDirect:true,outdoorsOnly:true)&&!goal.location.indoors&&Math.Abs(goal.y-fy)<=150)
                            {state.SetGoal(goal.x,goal.y,goal.z);break;}
                        }
                        if(!state.HasGoal)state.WaitUntil=now+MinimumIdleSeconds;
                    }
                    if(!state.HasGoal)continue;
                    double goalX=state.GoalX,goalY=state.GoalY,goalZ=state.GoalZ;
                    if(!Step(mob.getDistrict(),fx,fy,fz,goalX,goalY,goalZ,elapsed,speed,out var next)){Stop(mob,state,now,recipientsOverride:clients);continue;}
                    mob.setXPos(next.x);mob.setYPos(next.y);mob.setZPos(next.z);
                    mob.setRotation(MobAggro.YawTowards(fx,fz,goalX,goalZ));
                    double goalDx=next.x-goalX,goalDz=next.z-goalZ;
                    if(state.Target==null&&goalDx*goalDx+goalDz*goalDz<1)
                    {
                        Stop(mob,state,now,publishArrival:true,recipientsOverride:clients);
                        continue;
                    }
                    mob.currentState=(int)Mob.statusList.WALKING;state.Walking=true;
                    mob.updateAnimation((byte)(state.Target!=null?Mob.Animations.RUN:Mob.Animations.WALK),clients);
                }
            }
            }
            finally
            {
                visible.Clear();
                selected.Clear();
            }
        }
    }
}
