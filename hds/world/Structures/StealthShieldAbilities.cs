using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using hds.shared;
using System.Runtime.CompilerServices;

namespace hds
{
    /// <summary>spy/sneaks.py172, spy/misc.py719 and tempmods.py2380. Shield resistance/520 is not reconstructed.</summary>
    public static class StealthShieldAbilities
    {
        public const ushort BullDog=1110, DisableEvasion=1125, NullTarget=710;
        public const byte Aggro=12, KnifeThrow=64;
        public const double RestealthSeconds=1.5, MotionSeconds=1.5; // OURS replay/cleanup window; native clip duration is not recovered.
        private static readonly Lazy<HashSet<uint>> tools=new Lazy<HashSet<uint>>(()=>
        {
            using var doc=JsonDocument.Parse(File.ReadAllText(DataLoader.DataPath("stealth_throw_tools.json")));
            return doc.RootElement.GetProperty("tools").EnumerateArray().Select(e=>e.GetUInt32()).ToHashSet();
        });
        public static bool IsTool(uint goid)=>tools.Value.Contains(goid);
        private sealed class Session { internal int Action; internal Motion Motion; }
        private sealed class Motion { internal int Token,World,Life;internal ulong Target;internal ushort Ability;internal byte Counter,PreviousStance,Action=KnifeThrow;internal double Until; internal readonly Dictionary<WorldClient,(uint Actor,uint Target)> Sent=new Dictionary<WorldClient,(uint Actor,uint Target)>(); }
        private static readonly ConditionalWeakTable<WorldClient,Session> sessions=new ConditionalWeakTable<WorldClient,Session>();
        private static readonly object activeMotionsSync=new object();
        private static readonly HashSet<WorldClient> activeMotionCasters=new HashSet<WorldClient>();
        private static int activeMotionCount;
        private static Session Of(WorldClient c)=>sessions.GetValue(c,_=>new Session());
        private static void RegisterActiveMotion(WorldClient caster)
        {
            if(caster==null)return;
            lock(activeMotionsSync){activeMotionCasters.Add(caster);Volatile.Write(ref activeMotionCount,activeMotionCasters.Count);}
        }
        private static void UnregisterActiveMotion(WorldClient caster)
        {
            if(caster==null||Volatile.Read(ref activeMotionCount)==0)return;
            lock(activeMotionsSync){if(activeMotionCasters.Remove(caster))Volatile.Write(ref activeMotionCount,activeMotionCasters.Count);}
        }
        internal static void OnDisconnect(WorldClient caster)
        {
            if(caster==null)return;
            UnregisterActiveMotion(caster);
            if(sessions.TryGetValue(caster,out Session s))s.Motion=null;
        }
        internal static int ActiveMotionCountForTesting => Volatile.Read(ref activeMotionCount);
        public sealed class Cast
        {
            internal int World,Life,Action,StealthVersion,Level;
            internal float InvisibleRemaining; internal double InvisibleExpires;
            internal bool Invisible;
            internal object Target; internal int TargetWorld,TargetLife,TargetDeath;
        }
        public static string Describe(ushort id)=>AbilityCatalog.Canonical(id) switch
        {
            BullDog=>"NeutralDOT terminal at .5s: raw10 once (OURS absent-interval fallback, not retail-exact); builtin Aggro12/KnifeThrow64 per-view target; native damage/clip timing unresolved",
            DisableEvasion=>"normal hostile cast retains original stealth until validated4s landing: active EvasionState624 target + ITOt tool; suppress only217 child for8s; caster681 marker1.5s then guarded invis/sneak reapply; stock throw attack and defense contest; current217 meter and bonus retained across suppression",
            EvasionShield.Parent=>"parent217 and record IDs retained while1125 suppresses624; own/observer/late-view shield/state updates; live PvP entry uses 520 and charges 2â€“10 IS on resistance; meter depletes on resisted entry; depletion or IS shortfall ends the shield with 30s reuse; retail entry predicate and internal scale still open",
            _=>null
        };
        public static bool Handles(ushort id)=>AbilityCatalog.Canonical(id)==BullDog || AbilityCatalog.Canonical(id)==DisableEvasion;
        public static string Refusal(WorldClient caster,ushort id,ushort view)
        {
            if(!Handles(id))return null;
            if(!Stealth.IsHidden(caster))return "This stealth throw requires Sneak or Invisibility.";
            if(id==DisableEvasion)
            {
                if(!Store.dbManager.WorldDbHandler.GetInventoryItems(caster.playerData.getCharID()).Any(i=>i.Slot<97&&IsTool(i.Goid)))
                    return "Disable Evasion requires a carried ITOt tool.";
                var victim=PvpCombat.PlayerInView(caster,view);
                bool evasion=victim!=null&&EvasionShield.HasState(victim);
                if(!evasion)return "Disable Evasion requires an active Evasion State.";
            }
            return null;
        }
        public static Cast Capture(WorldClient caster,ushort targetView=0)
        {
            var state=Stealth.Current(caster);
            bool invis=state?.Def.Kind==Stealth.Kind.Invisibility || state?.Def.Kind==Stealth.Kind.Imparted;
            var target=targetView>2?PvpCombat.PlayerInView(caster,targetView):null;
            var mob=targetView>2&&target==null?AbilityTargets.FindMob(caster,targetView,out _):null;
            return new Cast {Target=(object)target??mob,TargetWorld=target?.playerData.worldGeneration??0,TargetLife=target?.playerData.lifeGeneration??0,TargetDeath=mob?.DeathGeneration??0,World=caster.playerData.worldGeneration,Life=caster.playerData.lifeGeneration,Level=state?.Level??1,
                Invisible=invis,InvisibleExpires=state?.Expires??0,InvisibleRemaining=invis?(float)Math.Max(0,state.Expires-TimeUtils.GetSimTimeSeconds()):0};
        }
        public static void Arm(WorldClient caster,Cast cast)
        { cast.Action=Of(caster).Action;cast.StealthVersion=Stealth.Version(caster); }
        public static bool Live(WorldClient caster,Cast cast)=>caster!=null && caster.Alive && caster.playerData.getOnWorld() &&
            !caster.playerData.isDead && !caster.playerData.duelDeath && caster.playerData.worldGeneration==cast.World && caster.playerData.lifeGeneration==cast.Life;
        internal static int ActionVersion(WorldClient caster)=>Of(caster).Action;
        public static void ActionTaken(WorldClient caster)
        {
            var session=Of(caster);session.Action++;
            if(session.Motion!=null){var motion=session.Motion;session.Motion=null;UnregisterActiveMotion(caster);
                if(caster.playerData.getOnWorld()&&!caster.playerData.isDead&&!caster.playerData.duelDeath)ResetMotion(caster,motion.PreviousStance);}
        }
        internal static bool TargetCurrent(Cast cast,WorldClient target,Mob mob)=>ReferenceEquals(cast.Target,(object)target??mob)&&
            (target==null||target.playerData.worldGeneration==cast.TargetWorld&&target.playerData.lifeGeneration==cast.TargetLife)&&
            (mob==null||mob.DeathGeneration==cast.TargetDeath);
        public static void Execute(WorldClient caster,AbilityItem ability,ushort targetView,Cast cast)
        {
            ushort id=ability.getAbilityID();
            void Refused(string reason)=>Output.WriteDebugLog("[STEALTH-FREE]"+id+" landing refused: "+reason+"; caster="+TimedEffects.PlayerName(caster)+" view="+targetView);
            if(!Live(caster,cast)){Refused("caster lifecycle changed");return;}
            if(!ControlActions.CanUseAbilities(caster)){Refused("caster controls prevent abilities");return;}
            if(Of(caster).Action!=cast.Action){Refused("caster action changed");return;}
            if(id==DisableEvasion&&(!Stealth.IsHidden(caster)||Stealth.Version(caster)!=cast.StealthVersion)){Refused("original hidden state ended or changed");return;}
            Mob mob=AbilityTargets.FindMob(caster,targetView,out var mobView);
            WorldClient target=mob==null?PvpCombat.PlayerInView(caster,targetView):null;
            if(!TargetCurrent(cast,target,mob)){Refused("target identity/world/life changed");return;}
            if(mob==null && (target==null || PvpCombat.Check(caster,target)!=PvpRules.Verdict.Allowed))
            {Refused("PvP "+(target==null?"target missing":PvpCombat.Check(caster,target)+" casterOrg="+PvpCombat.SubjectOf(caster).Organization+" targetOrg="+PvpCombat.SubjectOf(target).Organization+" targetFlag="+target.playerData.pvpFlag));return;}
            if(mob!=null && (mob.getIsDead()||mob.isFriendly)){Refused("NPC dead or friendly");return;}
            if(target!=null && (target.playerData.isDead||target.playerData.duelDeath)){Refused("target dead");return;}
            double range=AbilityCatalog.Find(id)?.Number("Ability/SelectionRange")??0;
            double distance=target!=null?PvpCombat.MetresBetween(caster,target):CombatCalculator.CalculateDistanceMetres(caster.playerInstance.Position.getValue(),mob.getXPos(),mob.getYPos(),mob.getZPos());
            if(range>0 && distance>range){Refused("range "+distance+" > "+range);return;}
            if(id==DisableEvasion && (target==null||!EvasionShield.HasState(target)||!Store.dbManager.WorldDbHandler.GetInventoryItems(caster.playerData.getCharID()).Any(i=>i.Slot<97&&IsTool(i.Goid))))
            {Refused("target217/624 state or carried ITOt tool missing");return;}
            if (id == DisableEvasion && !StealthShieldThrowContest.Hit(caster, target)) return;
            var subject=target!=null?(TimedEffects.Subject)TimedEffects.ForPlayer(target):TimedEffects.ForMob(mob);
            int targetWorld=target?.playerData.worldGeneration??0,targetLife=target?.playerData.lifeGeneration??0;
            int death=mob?.DeathGeneration??0;
            double now=TimeUtils.GetSimTimeSeconds();
            PvpFlag.OnFightStarts(caster,target!=null);
            if(id==BullDog)
            {
                PlayThrow(caster,target?.playerData.getEntityId()??mob.getEntityId(),id);
                var effect=new TempMods.Effect{Ability=id,Mods=new[]{new TempMods.Mod{Kind=TempMods.KindLinked,Target=NullTarget,
                    MinValue=10,MaxValue=10,Seconds=.5f,Proc=TempMods.Proc.Terminal}}};
                TimedEffects.Apply(subject,effect,now,caster,TimedEffects.PlayerName(caster),targetView,configure:m=>m.OnExpired=(s,a)=>
                {
                    // OURS:1110 omits UpdateFuncInterval. Use its raw10 once on expiry, not guessed50/instant base damage.
                    if(!Live(caster,cast)||target!=null&&(target.playerData.worldGeneration!=targetWorld||target.playerData.lifeGeneration!=targetLife)||
                        mob!=null&&(mob.getIsDead()||mob.DeathGeneration!=death))return;
                    if(target!=null && PvpCombat.Check(caster,target)!=PvpRules.Verdict.Allowed)return;
                    s.Ticked(a,10);
                    Output.WriteDebugLog("[STEALTH-FREE]1110 terminal10 OURS on "+(target!=null?TimedEffects.PlayerName(target):mob.getName()));
                });
            }
            else if(id==DisableEvasion)
            {
                // Sneak-free cast retains its original stealth until successful landing, not the generic used-ability break.
                cast.InvisibleRemaining=cast.Invisible?(float)Math.Max(0,cast.InvisibleExpires-now):0;
                Stealth.BreakForAction(caster,"landed ability1125");Arm(caster,cast);
                var effect=new TempMods.Effect{Ability=id,Mods=new[]{new TempMods.Mod{Kind=TempMods.KindStat,Target=NullTarget,
                    Seconds=8,Proc=TempMods.Proc.Terminal}}};
                TimedEffects.Apply(subject,effect,now,caster,TimedEffects.PlayerName(caster),targetView);
                // Native script schedules the self marker after a successful throw. We do so on landed/validated cast.
                var marker=new TempMods.Effect{Ability=id,Mods=new[]{new TempMods.Mod{Kind=TempMods.KindStat,Target=Stealth.ISDrainTargetAbility,
                    Seconds=(float)RestealthSeconds,Proc=TempMods.Proc.Terminal,MinValue=cast.Invisible?(int)cast.InvisibleRemaining:-1,MaxValue=cast.Invisible?(int)cast.InvisibleRemaining:-1}}};
                TimedEffects.Apply(TimedEffects.ForPlayer(caster),marker,now,caster,TimedEffects.PlayerName(caster),configure:m=>m.OnExpired=(s,a)=>Restore(caster,cast,a.Value));
                Output.WriteDebugLog("[STEALTH-FREE]1125 landed; target suppression8s; caster restealth1.5s");
            }
            caster.FlushQueue();target?.FlushQueue();
        }
        internal static bool CanRestore(WorldClient caster,Cast cast)=>Live(caster,cast)&&Of(caster).Action==cast.Action &&
            Stealth.Version(caster)==cast.StealthVersion && caster.playerData.stance!=8 &&
            !(caster.playerInstance.JumpEndTime.getValue() is byte[] jump && jump.Length>=4 && BitConverter.ToUInt32(jump,0)>CombatHandler.CombatStartTime());
        internal static bool PendingRestealth(WorldClient caster)=>TimedEffects.ForPlayer(caster).Effects.Snapshot().Exists(m=>
            m.Parent==DisableEvasion&&m.Target==Stealth.ISDrainTargetAbility&&m.Expires>TimeUtils.GetSimTimeSeconds());
        private static void Restore(WorldClient caster,Cast cast,int markerValue)
        {
            if(!CanRestore(caster,cast)){Output.WriteDebugLog("[STEALTH-FREE]1125 restealth cancelled: lifecycle/action/stealth/stance guard; caster="+TimedEffects.PlayerName(caster));return;}
            ushort ability=markerValue>0?Stealth.InvisibilityGrantAbility:Stealth.SneakGrantAbility;
            // misc.py303 consumes GhostStrike's signed integer value as the override duration.
            Stealth.Begin(caster,Stealth.Defs[ability],cast.Level,durationOverride:markerValue>0?(float?)markerValue:null);
            caster.FlushQueue();
            Output.WriteDebugLog("[STEALTH-FREE]1125 restored "+ability);
        }
        public static byte[] BuildThrow(bool own,byte counter,ushort ability,uint target,byte action=KnifeThrow)
        {
            var bytes=new List<byte>();if(own)bytes.AddRange(new byte[]{2,0});
            // Reader6267192c: built-in action byte64 has no named-action25 u16 prefix.
            // Target kind1 resolves a receiver-local view/spawn handle (62671a21..55); bit0x40 would name a GOID.
            bytes.AddRange(new byte[]{1,0x20,counter,1,Aggro,action});bytes.AddRange(BitConverter.GetBytes(ability));bytes.AddRange(BitConverter.GetBytes(target));return bytes.ToArray();
        }
        internal static void PlayThrow(WorldClient caster,ulong target,ushort ability,byte action=KnifeThrow)
        {
            if (target == 0 || caster.viewMan == null) return;
            var state=Of(caster);var motion=new Motion{Token=state.Action,World=caster.playerData.worldGeneration,
                Life=caster.playerData.lifeGeneration,Target=target,Ability=ability,
                Counter=++caster.playerData.emoteCounter,PreviousStance=caster.playerData.stance,Action=action,Until=TimeUtils.GetSimTimeSeconds()+MotionSeconds};
            state.Motion=motion;
            RegisterActiveMotion(caster);
            var ownTarget=caster.viewMan.FindViewForEntity(target);
            // Flush now: the own motion used to wait for the caster's next flush (seconds later after 454's stun records).
            if(ownTarget?.viewCreated==true){caster.messageQueue.addObjectMessage(BuildThrow(true,motion.Counter,motion.Ability,DuelPackets.Handle(ownTarget.ViewID,ownTarget.spawnId),motion.Action),false);caster.FlushQueue();}
            foreach(var observer in SocialHandler.OnlineWhere(c=>c!=caster&&c.playerData.getDistrictId()==caster.playerData.getDistrictId()))
            {var actor=observer.viewMan.FindViewForEntity(caster.playerData.getEntityId());if(actor?.viewCreated==true)SendMotion(observer,caster,actor.ViewID,motion);}
            DelayedActions.AfterFor(caster,MotionSeconds,()=>
            {
                if(!caster.Alive || caster.playerData.isDead || caster.playerData.duelDeath ||
                    caster.playerData.worldGeneration!=motion.World || caster.playerData.lifeGeneration!=motion.Life || state.Motion!=motion)
                {
                    if(state.Motion==motion){state.Motion=null;UnregisterActiveMotion(caster);}
                    return;
                }
                state.Motion=null;
                UnregisterActiveMotion(caster);
                ResetMotion(caster,motion.PreviousStance);
            });
        }
        private static void SendMotion(WorldClient observer,WorldClient caster,ushort actor,Motion motion)
        {
            if(Of(caster).Motion!=motion||Of(caster).Action!=motion.Token||motion.Until<=TimeUtils.GetSimTimeSeconds()||
                caster.playerData.worldGeneration!=motion.World||caster.playerData.lifeGeneration!=motion.Life||caster.playerData.isDead||caster.playerData.duelDeath)return;
            var target=observer.viewMan.FindViewForEntity(motion.Target);if(target?.viewCreated!=true)return;
            var actorView=observer.viewMan.getViewById(actor);if(actorView?.viewCreated!=true)return;
            uint actorHandle=DuelPackets.Handle(actor,actorView.spawnId);
            uint targetHandle=DuelPackets.Handle(target.ViewID,target.spawnId);
            lock(motion.Sent){if(motion.Sent.TryGetValue(observer,out var sent)&&sent==(actorHandle,targetHandle))return;motion.Sent[observer]=(actorHandle,targetHandle);}
            observer.messageQueue.addObjectMessage(WorldServer.BuildViewUpdate(actor,BuildThrow(false,motion.Counter,motion.Ability,DuelPackets.Handle(target.ViewID,target.spawnId),motion.Action)),false);observer.FlushQueue();
        }
        private static void ResetMotion(WorldClient caster,byte stance)
        {
            double x=0,y=0,z=0;NumericalUtils.LtVector3dToDoubles(caster.playerInstance.Position.getValue(),ref x,ref y,ref z);
            byte counter=++caster.playerData.emoteCounter;
            caster.messageQueue.addObjectMessage(DeathPresentation.Build(true,counter,stance,0,DeathPresentation.NoAbility,(float)x,(float)y,(float)z,CombatHandler.CombatStartTime()),false);
            PvpFlag.ToWatchers(caster,DeathPresentation.Build(false,counter,stance,0,DeathPresentation.NoAbility,(float)x,(float)y,(float)z));caster.FlushQueue();
        }
        public static void CheckObservers()
        {
            if(Volatile.Read(ref activeMotionCount)==0)return;
            WorldClient[] casters;
            lock(activeMotionsSync)
            {
                if(activeMotionCasters.Count==0)return;
                casters=activeMotionCasters.ToArray();
            }
            double now=TimeUtils.GetSimTimeSeconds();
            for(int i=0;i<casters.Length;i++)
            {
                var caster=casters[i];
                if(caster==null||!sessions.TryGetValue(caster,out Session state)){UnregisterActiveMotion(caster);continue;}
                var motion=state.Motion;
                if(motion==null||!caster.Alive||motion.World!=caster.playerData.worldGeneration||motion.Life!=caster.playerData.lifeGeneration||
                    caster.playerData.isDead||motion.Until<=now)
                {
                    if(motion!=null&&state.Motion==motion)state.Motion=null;
                    UnregisterActiveMotion(caster);
                    continue;
                }
                foreach(var observer in SocialHandler.OnlineWhere(c=>c!=caster&&c.playerData.getDistrictId()==caster.playerData.getDistrictId()))
                {var actor=observer.viewMan.FindViewForEntity(caster.playerData.getEntityId());if(actor?.viewCreated==true)SendMotion(observer,caster,actor.ViewID,motion);}
            }
        }
        public static void AfterSpawn(WorldClient observer,WorldClient caster,ushort actor)
        {
            if(caster==null||!sessions.TryGetValue(caster,out Session state))return;
            var motion=state.Motion;
            if(motion!=null&&motion.World==caster.playerData.worldGeneration&&motion.Life==caster.playerData.lifeGeneration&&
                !caster.playerData.isDead&&motion.Until>TimeUtils.GetSimTimeSeconds())SendMotion(observer,caster,actor,motion);
        }
    }
}
