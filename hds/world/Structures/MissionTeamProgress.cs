using System;
using System.Linq;
using hds.shared;
using hds.world.Structures;

namespace hds
{
    internal static class MissionTeamProgress
    {
        // serverrules.MissionTeamCheck and OwnTeamExclusive identify the mission/team owning the actual object.
        // NPC ids and instance counters alone are not globally unique across players.
        internal static WorldClient Holder(WorldClient killer,Mob mob)
        {
            if(killer?.playerData==null||mob==null||mob.missionInstance==0||WorldServer.Clients==null)return null;
            WorldClient[] clients;lock(WorldServer.Clients)clients=WorldServer.Clients.Values.ToArray();
            foreach(var owner in clients)
            {
                var data=owner?.playerData;
                if(data==null||!owner.Alive||!data.getOnWorld()||data.waitForRPCShutDown||data.isDead||data.worldChangePending||
                    data.getDistrictId()!=mob.getDistrict()||killer.playerData.getDistrictId()!=mob.getDistrict()||
                    data.missionProgress==null||data.activeMission!=data.missionProgress.mission||data.missionProgress.restoreRefusal!=null||
                    data.missionInstanceCounter!=mob.missionInstance||
                    !SocialGroups.Instance.ShareTeam(data.getCharID(),killer.playerData.getCharID()))continue;
                lock(data.missionMobs)if(data.missionMobs.Contains(mob))return owner;
            }
            return null;
        }

        /// <summary>A teammate's Talk (80 c7 ... 09) on the team holder's mission NPC whose open goal is a Talk: the goal is
        /// the holder's (clientrules.py ties the mission to the team), the conversation is the teammate's own. Returns false
        /// when the view is not the holder's NPC with an open Talk goal, so the ordinary path still runs.</summary>
        internal static bool TryHelperTalk(WorldClient helper,ClientView view)
        {
            var data=helper?.playerData;
            if(data==null||view==null||data.activeMission!=null||data.missionProgress!=null)return false;
            var holder=MissionTeamHud.HolderFor(helper);
            if(holder==null||ReferenceEquals(holder,helper)||data.getDistrictId()!=holder.playerData.getDistrictId())return false;
            var owner=holder.playerData;
            Mob npc=MissionRuntime.FindMissionMob(owner,view.entityId);
            MissionObjective objective;
            lock(owner.missionSync)objective=npc==null?null:owner.missionProgress?.FindOpenFor(npc.missionNpcId);
            if(objective==null||objective.type!=MissionGoalType.Talk)return false;

            var previous=Store.currentClient;
            bool done;
            try
            {
                Store.currentClient=holder;
                MissionRuntime.OnTalk(holder,npc,helper);
                lock(owner.missionSync)done=owner.missionProgress==null||owner.missionProgress.IsDone(objective.goal);
            }
            finally {Store.currentClient=previous;}
            if(done)
            {
                new ServerPackets().sendSystemChatMessage(holder,MissionTeamHud.Handle(helper)+" talked to "+npc.getName()+" for your team.","BROADCAST");
                holder.FlushQueue();
            }
            Output.WriteDebugLog($"[MISSION] Teammate {data.getCharID()} Talk for holder {owner.getCharID()} goal {objective.goal} done={done}");
            return true;
        }

        /// <summary>A teammate's right-click Get (80 c7 ... 0d) on the team leader's mission NPC. clientrules.py ties the
        /// mission to the team (subject.MissionTeam.MissionKey), so the goal is the holder's. The holder's progress owns
        /// mission items and their checkpoint, so the item goes to the holder's backpack (ours: no capture shows team item
        /// routing). Returns false when the view is not the holder's open Get, so the ordinary path still runs.</summary>
        internal static bool TryHelperGet(WorldClient helper,ClientView view)
        {
            var data=helper?.playerData;
            if(data==null||view==null||data.activeMission!=null||data.missionProgress!=null)return false;
            var holder=MissionTeamHud.HolderFor(helper);
            if(holder==null||data.getDistrictId()!=holder.playerData.getDistrictId())return false;
            var owner=holder.playerData;
            Mob npc=MissionRuntime.FindMissionMob(owner,view.entityId);
            MissionObjective objective;
            lock(owner.missionSync)objective=npc==null?null:owner.missionProgress?.FindOpen(MissionGoalType.Get,npc.missionNpcId);
            if(objective==null)return false;

            var previous=Store.currentClient;
            bool done;
            try
            {
                // Inventory and checkpoint code reads Store.currentClient (GetFirstNewSlot); it is the holder's bag.
                Store.currentClient=holder;
                MissionRuntime.OnGet(holder,npc);
                lock(owner.missionSync)done=owner.missionProgress==null||owner.missionProgress.IsDone(objective.goal);
            }
            finally {Store.currentClient=previous;}

            string holderName=MissionTeamHud.Handle(holder),helperName=MissionTeamHud.Handle(helper);
            var packets=new ServerPackets();
            if(done)
            {
                packets.sendSystemChatMessage(helper,"The mission item went to "+holderName+"'s backpack.","BROADCAST");
                packets.sendSystemChatMessage(holder,helperName+" got the mission item for your team.","BROADCAST");
                holder.FlushQueue();
            }
            else packets.sendSystemChatMessage(helper,holderName+"'s backpack has no room for the mission item.","BROADCAST");
            helper.FlushQueue();
            Output.WriteDebugLog($"[MISSION] Teammate {data.getCharID()} Get for holder {owner.getCharID()} goal {objective.goal} done={done}");
            return true;
        }
    }
}
