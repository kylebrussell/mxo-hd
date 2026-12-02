using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using hds.shared;

namespace hds
{
    public class MissionHandler
    {
        /// <summary>
        /// Client RPC 0x809b: <c>&lt;txn u16&gt; 01</c>. Retail sent no mission id here; the mission is the one
        /// whose info the client asked for last. (The second byte, always 01, used to be read as the id.)
        /// </summary>
        public void ProcessMissionaccept(ref byte[] packet)
        {
            #if DEBUG
            Output.WriteRpcLog("Mission Accept Data:" + StringUtils.bytesToString(packet));
            #endif
            PacketReader reader = new PacketReader(packet);
            UInt16 txn = reader.ReadUInt16(1);

            ClientData data = Store.currentClient.playerData;
            List<Mission> list = data.currentMissionList;
            if (list == null || data.selectedMissionIndex < 0 || data.selectedMissionIndex >= list.Count)
            {
                Output.WriteDebugLog("[MISSION] Accept without a selected mission ignored");
                return;
            }

            Mission mission = list[data.selectedMissionIndex];
            UInt32 refusal = MissionListRefusals.CheckBeforeAccept(Store.currentClient, mission);
            if (refusal != 0)
            {
                Store.currentClient.messageQueue.addRpcMessage(
                    MissionListRefusals.BuildAcceptFailed(MissionListRefusals.AcceptFailedStatus, txn));
                Store.currentClient.FlushQueue();
                Output.WriteDebugLog("[MISSION] Refused accept of '" + mission.title + "' (0x" +
                                     refusal.ToString("x8") + "): " + MissionListRefusals.Describe(refusal));
                return;
            }

            Accept(Store.currentClient, mission, txn);
        }

        internal static bool Accept(WorldClient client, Mission mission, UInt16 txn)
        {
            long started = System.Diagnostics.Stopwatch.GetTimestamp();
            bool accepted = Accept(client, mission, txn, null);
            Output.WriteDebugLog("[MISSION] Accept request held the packet thread " +
                (long)System.Diagnostics.Stopwatch.GetElapsedTime(started).TotalMilliseconds + " ms");
            return accepted;
        }

        internal static bool AcceptQa(WorldClient client, MissionProgress progress) => Accept(client, progress.mission, 0, progress);

        /// <summary>An ordinary accept waiting for its first area's layout job (MissionOpenFloorGeometryJobs).</summary>
        private sealed class DeferredAccept
        {
            internal Mission Mission; internal UInt16 Txn; internal MissionProgress Progress; internal MissionProgress Before;
            internal System.Threading.Tasks.Task Job; internal System.Diagnostics.Stopwatch Clock; internal string Work;
        }
        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<WorldClient, DeferredAccept> deferredAccepts =
            new System.Runtime.CompilerServices.ConditionalWeakTable<WorldClient, DeferredAccept>();

        // The accept stays unanswered while the layout runs off this client's packet thread; once the job is done the same
        // accept runs again with the same progress (so the same seeded site and choices) and the finished layout.
        private static void PollDeferredAccept(WorldClient client, DeferredAccept pending)
        {
            if (!client.Alive || !deferredAccepts.TryGetValue(client, out var current) || !ReferenceEquals(current, pending)) return;
            if (!pending.Job.IsCompleted)
            {
                DelayedActions.AfterFor(client, 0.25, () => PollDeferredAccept(client, pending));
                return;
            }
            deferredAccepts.Remove(client);
            if (!ReferenceEquals(client.playerData.missionProgress, pending.Before))
            {
                Output.WriteDebugLog("[MISSION] Deferred acceptance dropped: the mission state changed while its area was laid out");
                return;
            }
            Output.WriteDebugLog("[MISSION] Deferred acceptance resumes after " + pending.Clock.ElapsedMilliseconds + " ms of " + pending.Work);
            Accept(client, pending.Mission, pending.Txn, null, pending.Progress);
        }

        private static bool Accept(WorldClient client, Mission mission, UInt16 txn, MissionProgress direct, MissionProgress resume = null)
        {
            ClientData data = client.playerData;
            int phase = direct?.phaseIndex ?? 0;
            lock (data.missionSync)
            {
                if (resume == null && direct == null && deferredAccepts.TryGetValue(client, out var waiting))
                {
                    if (ReferenceEquals(waiting.Mission, mission)) return false; // the same accept is already being laid out
                    deferredAccepts.Remove(client);
                }
                if(data.missionProgress?.restoreRefusal!=null)
                {
                    new ServerPackets().sendSystemChatMessage(client,"Abort your saved mission from Mission Status before accepting another.","BROADCAST");
                    client.FlushQueue();return false;
                }
                if (!MissionTickets.CanStart(client, mission))
                {
                    return false;
                }
                // The mission's preview is still being chosen off the packet thread (its info went with the estimated distance):
                // wait for that one choice rather than make a second, and accept with it (MissionPreviews)
                if(direct==null)
                {
                    var previewing=MissionPreviews.AwaitForAccept(client,mission);
                    if(previewing!=null)
                    {
                        var pending=new DeferredAccept{Mission=mission,Txn=txn,Progress=resume??new MissionProgress(mission),Before=data.missionProgress,
                            Job=previewing,Clock=System.Diagnostics.Stopwatch.StartNew(),Work="preview"};
                        deferredAccepts.AddOrUpdate(client,pending);
                        Output.WriteDebugLog("[MISSION] Acceptance waits for the preview still being chosen: '"+mission.title+"'");
                        DelayedActions.AfterFor(client,0.25,()=>PollDeferredAccept(client,pending));
                        return false;
                    }
                }
                MissionProgress streetProgress=null;MissionStreetAdmission.Plan streetPlan=null;
                MissionProgress openFloorProgress=null;MissionOpenFloorAdmission.Plan openFloorPlan=null;
                MissionProgress npcProgress=null;MissionNpcInteriorAdmission.Plan npcPlan=null;
                if(MissionOpenFloorAdmission.Requires(mission.phases.ElementAtOrDefault(phase)))
                {
                    openFloorProgress=resume??direct??new MissionProgress(mission);
                    bool prepared;string refusal;
                    using(direct==null?MissionOpenFloorGeometryJobs.NoWait():default)
                    {
                        prepared=MissionOpenFloorAdmission.TryPrepare(client,openFloorProgress,phase,data.missionProgress,out openFloorPlan,out _,out refusal);
                        if(!prepared&&refusal==MissionOpenFloorGeometryJobs.Pending&&MissionOpenFloorGeometryJobs.LastPending!=null)
                        {
                            var pending=new DeferredAccept{Mission=mission,Txn=txn,Progress=openFloorProgress,Before=data.missionProgress,
                                Job=MissionOpenFloorGeometryJobs.LastPending,Clock=System.Diagnostics.Stopwatch.StartNew(),Work=MissionOpenFloorGeometryJobs.LastPendingWork};
                            deferredAccepts.AddOrUpdate(client,pending);
                            Output.WriteDebugLog("[MISSION] Acceptance "+MissionOpenFloorGeometryJobs.LastPendingWork+" running off the packet thread: '"+mission.title+"'");
                            DelayedActions.AfterFor(client,0.25,()=>PollDeferredAccept(client,pending));
                            return false;
                        }
                    }
                    if(!prepared||!openFloorPlan.BeforeCurrent(client))
                    {
                        Output.WriteDebugLog("[MISSION] Box acceptance refused before mutation: "+refusal);
                        client.messageQueue.addRpcMessage(ServerPackets.BuildSystemChatMessage("This mission area cannot be placed safely. Please try again later.","BROADCAST"));
                        client.FlushQueue();return false;
                    }
                }
                else if(MissionNpcInteriorAdmission.Candidate(mission,phase))
                {
                    npcProgress=resume??direct??new MissionProgress(mission);
                    bool prepared;string refusal;
                    using(direct==null?MissionOpenFloorGeometryJobs.NoWait():default)
                    {
                        prepared=MissionNpcInteriorAdmission.TryPrepare(client,npcProgress,phase,out npcPlan,out refusal);
                        // Its planning runs off this packet thread (MissionNpcInteriorJobs): accept again with the same progress once it's done
                        if(!prepared&&refusal==MissionOpenFloorGeometryJobs.Pending&&MissionOpenFloorGeometryJobs.LastPending!=null)
                        {
                            var pending=new DeferredAccept{Mission=mission,Txn=txn,Progress=npcProgress,Before=data.missionProgress,
                                Job=MissionOpenFloorGeometryJobs.LastPending,Clock=System.Diagnostics.Stopwatch.StartNew(),Work=MissionOpenFloorGeometryJobs.LastPendingWork};
                            deferredAccepts.AddOrUpdate(client,pending);
                            Output.WriteDebugLog("[MISSION] Acceptance "+pending.Work+" running off the packet thread: '"+mission.title+"'");
                            DelayedActions.AfterFor(client,0.25,()=>PollDeferredAccept(client,pending));
                            return false;
                        }
                    }
                    if(!prepared||npcPlan!=null&&!npcPlan.BeforeCurrent(client))
                    {
                        Output.WriteDebugLog("[MISSION] NPC acceptance refused before mutation: "+refusal);
                        return false; // No instance/team/owner/preview/item/output change on failed initial admission.
                    }
                }
                if(MissionStreetCoverage.Enroll(mission)&&MissionStreetCheckpoint.KindFor(mission,phase)=="Objects"&&!MissionOpenFloorAdmission.Requires(mission.phases[phase]))
                {
                    streetProgress=direct??new MissionProgress(mission);
                    if(!MissionStreetAdmission.TryPrepare(client,streetProgress,phase,out streetPlan,out string refusal)||!streetPlan.BeforeCurrent(client))
                    {Output.WriteDebugLog("[MISSION] Ordinary street acceptance refused before mutation: "+refusal);return false;}
                }
                SocialHandler.EnsureTeam(client);

                ushort previousInstance=data.missionInstanceCounter;
                data.missionInstanceCounter++;
                // Acceptance, NPCs and briefing publish only after their durable checkpoint (retail's order).
                if(streetPlan!=null){if(!MissionRuntime.StartStreet(client,streetProgress,streetPlan,txn)){data.missionInstanceCounter=previousInstance;return false;}}
                else if(npcPlan!=null) {if(!MissionRuntime.StartNpcInterior(client,npcProgress,npcPlan,txn)){data.missionInstanceCounter=previousInstance;return false;}}
                else if(openFloorPlan==null)
                {
                    if (direct == null) { if (!MissionRuntime.Start(client, mission, txn)) return false; }
                    else if (!MissionRuntime.StartQa(client, direct, txn)) { data.missionInstanceCounter = previousInstance; return false; }
                }
                else if(!MissionRuntime.StartOpenFloor(client,openFloorProgress,openFloorPlan,txn)) {data.missionInstanceCounter=previousInstance;return false;}
                UtilityAbilities.OnMissionAccepted(client);
                client.FlushQueue();
                Output.WriteDebugLog("[MISSION] Accepted '" + mission.title + "'");
                return true;
            }
        }

        public void processMissionList(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            PacketReader reader = new PacketReader(packet);

            // Retail: the first u16 is a per-session request number the server copies back into every
            // reply (5, 6, 7, ...), not a contact id.
            UInt16 txn = reader.ReadUInt16(1);
            uint orgID = reader.ReadUint8();

            // Org contacts only: retail's neighbourhood lists came from using the contact (MissionContactNpcs.OnUse), and no
            // capture has a request naming one.
            MissionContact contact = MissionContacts.ForOrg(orgID, MissionContacts.Reputation(client, orgID));
            MissionContactNpcs.SendList(client, contact, txn);
        }

        public void processLoadMissionInfo(ref byte[] packet)
        {
            // Client RPC 0x8098: <txn u16> <mission index u16> 01 <difficulty u8> 00
            PacketReader reader = new PacketReader(packet);
            UInt16 txn = reader.ReadUInt16(1);
            UInt16 missionIndexFromList = reader.ReadUInt16(1);
            uint missionTime = reader.ReadUint8();
            byte difficulty = (byte)reader.ReadUint8();

            List<Mission> list = Store.currentClient.playerData.currentMissionList;
            if (list == null || missionIndexFromList >= list.Count)
            {
                // This used to index the list unchecked and throw.
                Output.WriteDebugLog("[MISSION] Info for unknown mission index " + missionIndexFromList);
                return;
            }

            Store.currentClient.playerData.selectedMissionIndex = missionIndexFromList;
            // The preview site's choice runs off this thread; the reply waits for it when it isn't ready (MissionPreviews)
            MissionPreviews.SendInfo(Store.currentClient, list[missionIndexFromList], txn, difficulty);
        }

        public void processAbortMission(ref byte[] packet)
        {
            TutorialMission tutorial = TutorialMission.Of(Store.currentClient);
            if (tutorial != null)
            {
                tutorial.OnSkip();
                return;
            }

            if(!MissionRuntime.End(Store.currentClient))return;
            ServerPackets pak = new ServerPackets();
            pak.SendMissionAbort(Store.currentClient);
        }
    }
}
