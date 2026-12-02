using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
using hds.world.Structures;

namespace hds
{
    /// <summary>
    /// Shows the mission team leader's active mission on each teammate's own Mission HUD.
    /// The shipped client scripts give the mission to the team, not to one member: clientrules/followvalidate read
    /// <c>subject.MissionTeam.MissionKey</c>, HardlineExit reports to <c>MissionTeamObjectLocator</c>, and the native
    /// Mission window asks a non-leader "leave your team?" from Abort. The records are the holder's own ones
    /// (own-view MissionKey, 809c, 80a3, 809e, 80a0, 80a2); nothing here changes the holder's progress, items or receipts.
    /// Which teammate sees which mission is ours: the leader's mission, for members in its district with no own mission.
    /// </summary>
    internal static class MissionTeamHud
    {
        /// <summary>A row must exist in an earlier batch before its completed state (MissionObjectiveReplay).</summary>
        internal const double CompletionDelaySeconds = MissionObjectiveReplay.CompletionDelaySeconds;
        internal static Func<double> Clock = () => Environment.TickCount64 / 1000.0;

        internal sealed class Shown
        {
            internal uint Holder;
            internal MissionProgress Progress;
            internal ushort Instance;
            internal int Phase = -1, World;
            internal readonly Dictionary<int, (byte State, double At)> Rows = new Dictionary<int, (byte, double)>();
        }

        private static readonly object sync = new object();
        private static readonly Dictionary<uint, Shown> shown = new Dictionary<uint, Shown>();
        private static readonly ConditionalWeakTable<MissionProgress, object> completed = new ConditionalWeakTable<MissionProgress, object>();
        private static readonly ConditionalWeakTable<MissionProgress, StrongBox<byte>> failedStatuses = new ConditionalWeakTable<MissionProgress, StrongBox<byte>>();

        internal static Shown For(uint charId) { lock (sync) return shown.TryGetValue(charId, out var s) ? s : null; }

        /// <summary>The holder's mission finished successfully: teammates get the completion screen, not an abort.</summary>
        internal static void NoteCompleted(MissionProgress progress)
        {
            if (progress != null) completed.AddOrUpdate(progress, progress);
        }

        /// <summary>The holder's mission failed (1 = failed, 2 = timed out): teammates get the same 80 a2 status.</summary>
        internal static void NoteFailed(MissionProgress progress, byte status)
        {
            if (progress != null) failedStatuses.AddOrUpdate(progress, new StrongBox<byte>(status));
        }

        /// <summary>Forwards a stock 80 a5 timer notice to teammates currently viewing the leader's mission HUD.</summary>
        internal static void BroadcastTimer(WorldClient holder, uint secondsRemaining)
        {
            if (holder?.playerData == null || secondsRemaining == 0) return;
            try
            {
                uint leaderId = holder.playerData.getCharID();
                var team = SocialGroups.Instance.FindTeamOf(leaderId);
                if (team == null || team.LeaderCharId != leaderId) return;
                var progress = holder.playerData.missionProgress;
                if (progress == null) return;
                var packets = new ServerPackets();
                foreach (uint memberId in team.MemberIds().Where(id => id != leaderId))
                {
                    Shown s = For(memberId);
                    if (s == null || s.Holder != leaderId || !ReferenceEquals(s.Progress, progress)) continue;
                    var member = SocialHandler.FindOnlineByCharId(memberId);
                    if (member == null || !member.Alive || !member.playerData.getOnWorld() || member.playerData.worldChangePending) continue;
                    packets.SendMissionTimeRemaining(member, secondsRemaining);
                    member.FlushQueue();
                }
            }
            catch (Exception ex)
            {
                Output.WriteLine("[MISSION] Team HUD timer broadcast failed: " + ex.Message);
            }
        }

        /// <summary>The leader of the member's team, while that leader has a mission a teammate can see.</summary>
        internal static WorldClient HolderFor(WorldClient member)
        {
            var data = member?.playerData;
            if (data == null) return null;
            uint me = data.getCharID();
            var team = SocialGroups.Instance.FindTeamOf(me);
            if (team == null || team.LeaderCharId == me) return null;
            var holder = SocialHandler.FindOnlineByCharId(team.LeaderCharId);
            return Shareable(holder) ? holder : null;
        }

        private static bool Shareable(WorldClient holder)
        {
            var h = holder?.playerData;
            var progress = h?.missionProgress;
            return h != null && holder.Alive && h.getOnWorld() && progress != null && h.activeMission == progress.mission &&
                   progress.restoreRefusal == null && progress.Phase != null && h.getDistrictId() == progress.mission.district;
        }

        /// <summary>After a committed mission mutation. A leader's teammates follow its mission; a member's own mission
        /// replaces whatever it was shown.</summary>
        internal static void AfterCommit(WorldClient client)
        {
            try
            {
                var data = client?.playerData;
                if (data == null) return;
                uint me = data.getCharID();
                if (data.activeMission != null) Forget(me);
                var team = SocialGroups.Instance.FindTeamOf(me);
                if (team == null || team.LeaderCharId != me) return;
                foreach (uint member in team.MemberIds().Where(id => id != me)) Refresh(member);
            }
            catch (Exception ex)
            {
                Output.WriteLine("[MISSION] Team HUD refresh failed: " + ex.Message);
            }
        }

        /// <summary>After a team membership or leadership change.</summary>
        internal static void RefreshMembers(IEnumerable<uint> members, WorldClient leaver = null)
        {
            try
            {
                if (leaver?.playerData != null) Refresh(leaver);
                foreach (uint member in members.Distinct())
                    if (leaver?.playerData == null || member != leaver.playerData.getCharID()) Refresh(member);
            }
            catch (Exception ex)
            {
                Output.WriteLine("[MISSION] Team HUD refresh failed: " + ex.Message);
            }
        }

        internal static void Refresh(uint charId)
        {
            var member = SocialHandler.FindOnlineByCharId(charId);
            if (member == null) Forget(charId);
            else Refresh(member);
        }

        internal static void Refresh(WorldClient member)
        {
            var data = member.playerData;
            uint me = data.getCharID();
            if (!member.Alive) { Forget(me); return; }
            if (!data.getOnWorld() || data.worldChangePending) return; // shown again on the next refresh after entry
            if (data.activeMission != null || data.missionProgress != null || TutorialMission.Of(member) != null)
            {
                Forget(me); // the member's own mission owns its HUD
                return;
            }

            var holder = HolderFor(member);
            if (holder == null) { Clear(member); return; }
            lock (holder.playerData.missionSync)
            {
                var progress = holder.playerData.missionProgress;
                if (!Shareable(holder) || data.getDistrictId() != progress.mission.district) { Clear(member); return; }
                lock (sync) Show(member, holder, progress);
            }
            member.FlushQueue();
        }

        private static void Show(WorldClient member, WorldClient holder, MissionProgress progress)
        {
            var data = member.playerData;
            uint me = data.getCharID(), holderId = holder.playerData.getCharID();
            ushort instance = holder.playerData.missionInstanceCounter;
            shown.TryGetValue(me, out var s);
            if (s != null && (s.Holder != holderId || !ReferenceEquals(s.Progress, progress) || s.Instance != instance ||
                              s.World != data.worldGeneration))
            {
                if (s.World == data.worldGeneration) SendEnd(member, s);
                shown.Remove(me);
                s = null;
            }

            if (s == null)
            {
                s = new Shown { Holder = holderId, Progress = progress, Instance = instance, World = data.worldGeneration };
                shown[me] = s;
                Mission mission = progress.mission;
                member.messageQueue.addObjectMessage(ServerPackets.BuildMissionKeyUpdate(instance), false);
                member.messageQueue.addRpcMessage(ServerPackets.BuildMissionSetName(0, instance, mission.title, mission.id,
                    mission.contact, MissionContacts.PacketOrg(mission)));
                new ServerPackets().sendSystemChatMessage(member, "Team mission: " + mission.title + " (held by " + Handle(holder) + ").", "BROADCAST");
                Output.WriteDebugLog($"[MISSION] Team HUD shows '{mission.title}' of {holderId} to {me}");
            }

            if (s.Phase != progress.phaseIndex)
            {
                s.Phase = progress.phaseIndex;
                s.Rows.Clear();
                MissionRuntime.SendTeamPhase(member, progress);
                if (progress.CurrentTimerRemaining() is uint remaining)
                    new ServerPackets().SendMissionTimeRemaining(member, remaining);
            }

            double now = Clock();
            var packets = new ServerPackets();
            foreach (MissionObjective objective in progress.Phase.missionObjectives)
            {
                bool known = s.Rows.TryGetValue(objective.goal, out var row);
                if (!known)
                {
                    // A goal completed before this teammate ever saw it stays hidden, as the holder's completed rows are.
                    if (progress.IsOpen(objective))
                    {
                        packets.SendSetMissionObjective((ushort)objective.goal, MissionRuntime.ObjectiveOpen,
                            MissionRuntime.Fill(member, objective.description), member);
                        s.Rows[objective.goal] = (MissionRuntime.ObjectiveOpen, now);
                    }
                    continue;
                }

                if (row.State == MissionRuntime.ObjectiveOpen && progress.IsDone(objective.goal) && now - row.At >= CompletionDelaySeconds)
                {
                    packets.SendSetMissionObjective((ushort)objective.goal, MissionRuntime.ObjectiveDone,
                        MissionRuntime.Fill(member, objective.description), member);
                    s.Rows[objective.goal] = (MissionRuntime.ObjectiveDone, now);
                }
            }
        }

        private static void Clear(WorldClient member)
        {
            Shown s;
            lock (sync)
            {
                uint me = member.playerData.getCharID();
                if (!shown.TryGetValue(me, out s)) return;
                shown.Remove(me);
            }
            SendEnd(member, s);
            member.FlushQueue();
        }

        private static void Forget(uint charId)
        {
            lock (sync) shown.Remove(charId);
        }

        /// <summary>Clears the teammate's MissionKey and ends its HUD mission. A completed mission shows the completion
        /// screen with no payment, because only the holder is paid; anything else ends as retail's abort did.</summary>
        private static void SendEnd(WorldClient member, Shown s)
        {
            var packets = new ServerPackets();
            if (completed.TryGetValue(s.Progress, out _))
            {
                uint seconds = (uint)Math.Max(0, TimeUtils.getUnixTimeUint32() - s.Progress.startedAt);
                packets.SendMissionComplete(member, 0, 0, (ushort)Math.Min(s.Progress.kills, ushort.MaxValue), seconds);
            }
            else if (failedStatuses.TryGetValue(s.Progress, out var failed))
            {
                packets.SendMissionFailed(member, failed.Value);
            }
            else packets.SendMissionAbort(member);
            Output.WriteDebugLog($"[MISSION] Team HUD ended '{s.Progress.mission.title}' for {member.playerData.getCharID()}");
        }

        internal static string Handle(WorldClient client) =>
            client?.playerInstance?.CharacterName?.getValue() == null ? "your team leader" :
                StringUtils.charBytesToString_NZ(client.playerInstance.CharacterName.getValue());

        /// <summary>Test seam only.</summary>
        internal static void ResetForTests() { lock (sync) shown.Clear(); }
    }
}
