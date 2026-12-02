using System;
using System.Linq;
using System.Text.Json;
using hds.shared;

namespace hds
{
    internal sealed class MissionPlacementRestoreException : InvalidOperationException
    {
        internal readonly MissionProgress Progress;
        internal MissionPlacementRestoreException(MissionProgress progress,string reason):base(reason){Progress=progress;}
    }
    public static class MissionPersistence
    {
        public static bool DevAllowed(string dev,string database,uint character,bool live,bool onWorld,bool dead,string handle) =>
            QaLoadout.Allowed(dev,database,character,live&&onWorld,dead) && !string.Equals(handle,"TheNeo",StringComparison.OrdinalIgnoreCase);
        public static bool Dev(WorldClient client,string[] words)
        {
            if(client.playerData.worldChangePending||client.playerData.DistrictIsLA()||words.Length!=2||!DevAllowed(Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS"),Store.config?.dbParams?.DatabaseName,
                client.playerData.getCharID(),client.Alive,client.playerData.getOnWorld(),client.playerData.isDead,
                StringUtils.charBytesToString_NZ(client.playerInstance.CharacterName.getValue())))return false;
            if(words[1]=="start")
            {
                if(client.playerData.activeMission!=null)return false;
                var mission=DataLoader.getInstance().missions.Find(m=>m.id==2202);
                if(mission==null||client.playerData.getDistrictId()!=mission.district)return false;
                return MissionHandler.Accept(client,mission,0);
            }
            if(words[1]!="status")return false;
            lock(client.playerData.missionSync)
            {
                Save(client);var progress=client.playerData.missionProgress;
                new ServerPackets().sendSystemChatMessage(client,progress==null?"Mission persistence: none":
                    "Mission persistence: "+progress.mission.id+" phase "+(progress.phaseIndex+1)+" owned items "+progress.itemSlots.Count+" NPCs "+client.playerData.missionMobs.Count,"BROADCAST");
                return true;
            }
        }
        [ThreadStatic] private static WorldClient deferredContainerCheckpoint;
        // Container grants and every goal callback commit as one mutation, including a late goal failure.
        internal static T DeferContainerCheckpoint<T>(WorldClient client, Func<T> action)
        {
            var previous = deferredContainerCheckpoint;
            deferredContainerCheckpoint = client;
            try { return action(); }
            finally { deferredContainerCheckpoint = previous; }
        }
        [ThreadStatic] private static WorldClient deferredKill;
        internal static bool MutateKill(WorldClient client,Mob mob,Action action)
        {
            return Mutate(client,()=>
            {
                var previous=deferredKill;deferredKill=client;
                try {action();mob.MissionDeathSettled=true;}
                finally {deferredKill=previous;}
                return true;
            });
        }
        [ThreadStatic] private static WorldClient saving;
        /// <summary>Whether this thread is inside a Mutate action for this client: its checkpoint is saved once, after the action.</summary>
        internal static bool SavesAfterAction(WorldClient client)=>client!=null&&ReferenceEquals(saving,client);
        internal static T Mutate<T>(WorldClient client,Func<T> action,bool beginMission=false,bool abortBlocked=false)
        {
            lock(client.playerData.missionSync)
            {
                if(client.playerData.missionProgress?.restoreRefusal!=null&&!abortBlocked)return default(T);
                if(MissionOutput.Buffered(client.messageQueue)||client.playerData.missionProgress==null&&!beginMission)return action();
                Mob[] previousActors;
                lock(client.playerData.missionMobs)previousActors=client.playerData.missionMobs.ToArray();
                using(var output=MissionOutput.Begin(client.messageQueue))
                {
                    try
                    {
                        var outer=saving;saving=client;T result;
                        try {result=action();}
                        finally {saving=outer;}
                        Save(client,driftMayWait:true);
                        output.Commit();client.FlushQueue();
                        MissionTeamHud.AfterCommit(client);
                        return result;
                    }
                    catch(Exception ex)
                    {
                        output.Dispose();
                        // Never keep uncommitted goal/ownership state, or publish its queued goal/item messages.
                        // The cached payload advances only after a successful SQL commit.
                        MissionRuntime.Detach(client);
                        foreach(var mob in previousActors)Store.world?.DeleteMobViews(mob);
                        WorldEntry(client);
                        if(ex is MySqlConnector.MySqlException || ex is MissionCheckpointException)
                        {
                            Output.WriteLine("[MISSION] Checkpoint action rolled back: "+ex.Message);
                            new ServerPackets().sendSystemChatMessage(client,"Mission progress could not be saved. Please retry the action.","BROADCAST");
                            client.FlushQueue();return default(T);
                        }
                        throw;
                    }
                }
            }
        }
        internal static void Mutate(WorldClient client,Action action,bool beginMission=false)=>Mutate(client,()=>{action();return true;},beginMission);
        internal static bool PendingLootOwner(WorldClient client,Mob mob)
        {
            if(client?.playerData==null||mob==null||!mob.getIsDead()||!mob.getIsLootable())return false;
            var data=client.playerData;
            lock(data.missionSync)
            {
                if(data.missionProgress==null||data.activeMission!=data.missionProgress.mission||mob.missionInstance==0||
                    mob.missionInstance!=data.missionInstanceCounter||!data.missionMobs.Contains(mob))return false;
                lock(data.loot)
                {
                    var corpse=data.loot.Peek(mob.getEntityId());
                    return corpse!=null&&(corpse.Info>0||corpse.MissionItem!=0||corpse.Items.Count>0);
                }
            }
        }
        private static bool Available(WorldClient client) => client?.playerData!=null && Store.dbManager?.WorldDbHandler!=null;
        internal static void LoadCheckpoint(WorldClient client)
        {
            if(!Available(client)||client.playerData.missionCheckpointLoaded)return;
            client.playerData.missionCheckpoint=Store.dbManager.WorldDbHandler.LoadActiveMission(client.playerData.getCharID());
            client.playerData.missionCheckpointLoaded=true;
        }
        internal static int NewComputerHacks(MissionProgress.SavedState previous, MissionProgress.SavedState next,
            Func<int, Mission> find = null)
        {
            if (previous?.Identity == null || next == null || previous.Identity != next.Identity ||
                previous.Mission != next.Mission || next.EverDone.Length <= previous.EverDone.Length)
                return 0;
            var phase = (find ?? MissionDefinitions.Find)(next.Mission)?.phases.ElementAtOrDefault(previous.Phase);
            if (phase == null) return 0;
            var newGoals = next.EverDone.Except(previous.EverDone).ToHashSet();
            return phase.missionObjectives.Count(goal => goal.computerHack && newGoals.Contains(goal.goal));
        }

        /// <summary>The hack part of a capped credit: kill experience is credited first, so a cap trims the hack part.</summary>
        internal static uint HackShare(uint credited, long requested, long hack) =>
            (uint)Math.Clamp(Math.Min(hack, credited - Math.Max(0, Math.Min(credited, requested - hack))), 0, credited);

        /// <summary>One 80 e6 line per reason: kills "from fighting", computer hacks "from hacking a computer".</summary>
        internal static (uint Fighting, uint Hacking) ExperienceLines(MissionAccountUpdate account)
        {
            uint hacking = Math.Min(account.ComputerHackExperienceCredited, account.ExperienceCredited);
            return (account.ExperienceCredited - hacking, hacking);
        }

        internal static uint ComputerHackExperience(int playerLevel)
        {
            // serverrules.py ComputerHack uses the weakling multiplier without the kill level-difference factor.
            int level = Math.Max(1, playerLevel - 1);
            return (uint)(KillExperience.WeaklingMultiplier + KillExperience.XPKnob *
                (level * KillExperience.WeaklingMultiplier * KillExperience.XPConstantMultiplier - KillExperience.WeaklingMultiplier));
        }

        /// <summary>
        /// How long a Mutate may leave a checkpoint whose only changes are drift: where living enemies stand and how hurt they
        /// are, and how long its running clocks (an NPC's or wave's trigger, a timed goal) have run. Both change on every tick
        /// once anything has been triggered, and each commit is a SQL transaction (~60 ms on the tick). Anything else (a goal,
        /// item, death, reward, arrival, flag, phase, a friendly NPC moving) still commits at once, as does every Save outside
        /// a Mutate (disconnect, teleport, staging). OURS: a crash can lose up to this much enemy movement and clock time, so a
        /// restored spawn delay or time limit can run up to this much longer.
        /// </summary>
        internal const long DriftSaveIntervalMs = 5000;
        internal static Func<long> ClockMs = () => Environment.TickCount64;
        /// <summary>The checkpoint with its drift blanked: living enemies' positions, rotation and health, and every running
        /// clock's elapsed time (the clocks themselves are kept). Changes <paramref name="state"/>.</summary>
        internal static string DriftKey(MissionProgress.SavedState state)
        {
            foreach(var mob in state.Mobs)
                if(!mob.Friendly&&!mob.Dead){mob.X=0;mob.Y=0;mob.Z=0;mob.Rotation=0;mob.Health=0;}
            foreach(var key in state.NpcElapsed.Keys.ToArray())state.NpcElapsed[key]=0;
            foreach(var key in state.WaveElapsed.Keys.ToArray())state.WaveElapsed[key]=0;
            foreach(var key in state.GoalElapsed.Keys.ToArray())state.GoalElapsed[key]=0;
            return JsonSerializer.Serialize(state,MissionProgress.SaveJson);
        }
        /// <param name="driftMayWait">From a Mutate after its action: a change that is only drift may wait up to
        /// DriftSaveIntervalMs since the last commit.</param>
        public static void Save(WorldClient client, bool clear = false, bool driftMayWait = false)
        {
            if(!Available(client)||deferredKill==client||deferredContainerCheckpoint==client)return;
            lock(client.playerData.missionSync)
            {
                var data=client.playerData;
                if(data.missionProgress?.restoreRefusal!=null&&!clear)return;
                if(data.missionProgress==null&&!clear)return;
                // Death presentation precedes its reward callback. Never checkpoint that transient dead/unpaid gap.
                if(data.missionProgress!=null)
                    lock(data.missionMobs)if(data.missionMobs.Any(m=>(m.getIsDead()||m.getHealthC()==0)&&!m.ScriptedCorpse&&!m.MissionDeathSettled))return;
                LoadCheckpoint(client);
                string next=null;MissionProgress.SavedState captured=null;
                if(data.missionProgress!=null)
                {
                    lock(data.missionMobs)
                    {
                        captured=data.missionProgress.Capture(data.missionInstanceCounter,data.missionMobs,data.loot);
                        next=JsonSerializer.Serialize(captured,MissionProgress.SaveJson);
                    }
                }
                if(next==data.missionCheckpoint)return;
                string drift=captured==null?null:DriftKey(captured);
                if(driftMayWait&&drift!=null&&ReferenceEquals(data.missionCheckpointDriftOf,data.missionCheckpoint)&&drift==data.missionCheckpointDriftKey&&
                    ClockMs()-data.missionCheckpointCommittedAt<DriftSaveIntervalMs)return;
                var account=Store.dbManager.WorldDbHandler.CommitActiveMission(data.getCharID(),data.missionCheckpoint,next);
                data.missionCheckpoint=next;data.missionCheckpointDriftKey=drift;data.missionCheckpointDriftOf=next;data.missionCheckpointCommittedAt=ClockMs();
                if(account!=null)
                {
                    data.setExperience(account.ExperienceTotal);data.setInfo(account.InfoTotal);
                    if(account.ExperienceCredited>0)
                    {
                        var (fighting,hacking)=ExperienceLines(account);
                        if(fighting>0)new ServerPackets().SendEXPGain(client,fighting);
                        if(hacking>0)new ServerPackets().SendEXPGain(client,hacking,ServerPackets.ExpGainHackComputer);
                        client.messageQueue.addRpcMessage(ServerPackets.BuildEXPTotal((uint)account.ExperienceTotal,
                            fighting>0?ServerPackets.ExpGainFighting:ServerPackets.ExpGainHackComputer));
                        PlayerProgression.ApplyLevelUps(client);
                    }
                }
            }
        }
        internal static bool MoveItem(WorldClient client,ushort from,ushort to)
        {
            lock(client.playerData.missionSync)
            {
                var data=client.playerData;var progress=data.missionProgress;
                if(progress==null||!progress.itemSlots.Values.Contains(from))return false;
                var owned=progress.itemSlots.Single(p=>p.Value==from);
                progress.itemSlots[owned.Key]=to;
                try
                {
                    string next;
                    if(progress.restoreRefusal!=null)next=MoveQuarantinedItem(data.missionCheckpoint,owned.Key,from,to);
                    else lock(data.missionMobs)next=JsonSerializer.Serialize(progress.Capture(data.missionInstanceCounter,data.missionMobs,data.loot),MissionProgress.SaveJson);
                    Store.dbManager.WorldDbHandler.CommitActiveMission(data.getCharID(),data.missionCheckpoint,next,from,to);
                    data.missionCheckpoint=next;
                }
                catch {progress.itemSlots[owned.Key]=from;throw;}
                return true;
            }
        }
        internal static string MoveQuarantinedItem(string checkpoint,uint item,ushort from,ushort to)
        {
            var saved=System.Text.Json.Nodes.JsonNode.Parse(checkpoint);
            var items=saved?["Items"]?.AsObject();string key=item.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if(items==null||items[key]?.GetValue<ushort>()!=from)throw new InvalidOperationException("Quarantined mission item ownership changed");
            items[key]=to;return saved.ToJsonString(); // Preserve withheld actors, loot, timers and fixed geometry verbatim as JSON values.
        }
        // Used on disconnect only: inventory ownership is kept. Abandon/complete still use End.
        public static void Suspend(WorldClient client)
        {
            lock(client.playerData.missionSync)
            {
                Save(client);
                MissionRuntime.Detach(client);
            }
        }
        public static void WorldEntry(WorldClient client)
        {
            if(!Available(client)||client.playerData.DistrictIsLA())return;
            lock(client.playerData.missionSync)
            {
                var data=client.playerData;
                if(data.missionProgress!=null)
                {
                    // World changes rebuild client-local object views, but never reroll placements or replay item grants.
                    SocialHandler.RestoreMissionTeam(client);
                    MissionRuntime.Reannounce(client);
                    return;
                }
                LoadCheckpoint(client);
                if(data.missionCheckpoint==null)return;
                var saved=JsonSerializer.Deserialize<MissionProgress.SavedState>(data.missionCheckpoint,MissionProgress.SaveJson);
                var mission=MissionDefinitions.Find(saved.Mission);
                if(mission==null)throw new InvalidOperationException("Saved mission definition not found: "+saved.Mission);
                var progress=RestoreForWorld(mission,saved);
                data.activeMission=mission;data.missionProgress=progress;data.missionInstanceCounter=saved.Instance;
                if(progress.restoreRefusal!=null)
                {
                    Output.WriteDebugLog("[MISSION] Saved placement quarantined without checkpoint mutation: "+progress.restoreRefusal);
                    SocialHandler.RestoreMissionTeam(client);
                    MissionRuntime.Reannounce(client);
                    return;
                }
                foreach(var record in saved.Mobs)
                {
                    var mob=new Mob();mob.setEntityId(WorldServer.NextEntityId());mob.setDistrict(mission.district);mob.setDistrictName(mission.districtName);
                    mob.setName(record.Name);mob.setRsiHex(record.Rsi);mob.setLevel(record.Level);mob.setHealthM(record.MaxHealth);mob.setHealthC(record.Health);
                    mob.setWeapon(record.Weapon);mob.setRotation(record.Rotation);mob.setXPos(record.X);mob.setYPos(record.Y);mob.setZPos(record.Z);
                    mob.xBase=record.X;mob.yBase=record.Y;mob.zBase=record.Z;mob.setIsDead(record.Dead);mob.setIsLootable(record.Lootable);
                    mob.MissionPersistenceId=record.Identity;mob.MissionRewardExperience=record.RewardExperience;mob.MissionDeathSettled=record.Dead;
                    mob.isFriendly=record.Friendly;mob.missionNpcId=record.Npc;mob.missionPhase=record.Phase;mob.missionInstance=saved.Instance;
                    mob.missionAlarmArrival=record.AlarmArrival;
                    mob.missionGiver=record.Giver;mob.missionTaker=record.Taker;
                    // Only the original definition grants attacks-on-sight. Generated hostile templates use their baseline.
                    var def=mission.npcs.Find(n=>n.id==record.Npc);
                    mob.aggroKind=record.Aggro;
                    mob.ScriptedCorpse=record.ScriptedCorpse || def?.dead==true;
                    mob.setMobId(record.Npc);
                    lock(WorldServer.mobs.SyncRoot)WorldServer.mobs.Add(mob);
                    lock(WorldServer.gameServerEntities.SyncRoot)WorldServer.gameServerEntities.Add(mob);
                    MissionRuntime.AddMob(client,mob);
                    if(record.Loot!=null)lock(data.loot)data.loot.Add(mob,record.Loot.Info,record.Loot.MissionItem,record.Loot.Items);
                    if(record.Hostile)progress.hostiles.Add(mob);
                    if(record.Wave.HasValue)progress.hostileWave[mob]=record.Wave.Value;
                }
                lock(data.loot)data.loot.Close();
                SocialHandler.RestoreMissionTeam(client);
                MissionRuntime.Reannounce(client);
                Output.WriteDebugLog("[MISSION] Restored "+mission.id+" phase "+progress.phaseIndex+" instance "+saved.Instance);
            }
        }
        internal static MissionProgress RestoreForWorld(Mission mission,MissionProgress.SavedState saved,
            System.Collections.Generic.IReadOnlyList<MissionSite> sites=null)
        {
            try{return sites==null?MissionProgress.Restore(mission,saved):MissionProgress.RestoreFromCatalog(mission,saved,sites);}
            catch(MissionPlacementRestoreException ex){ex.Progress.restoreRefusal=ex.Message;return ex.Progress;}
        }
    }
}
