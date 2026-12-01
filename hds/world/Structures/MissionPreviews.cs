using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Threading.Tasks;

namespace hds
{
    /// <summary>
    /// A generated mission's preview site (MissionStaging.ChoosePreview: the first phase's site, whose distance the info
    /// window shows) is chosen off the player's packet thread. Native QA of #1517 logged the Agent Gray listing's
    /// `Site choice (Normal) ... in 1530 ms` on the packet thread; headless runs measured 1.1 to 2.9 s for an open-floor
    /// mission's first look.
    ///
    /// - A mission list starts the previews of its generated missions (at most two choices at once, server-wide).
    /// - An info request whose preview is ready is answered at once. Otherwise its preview starts now if it hasn't (ahead of
    ///   any queued list previews), and the reply (80 99) is sent from DelayedActions once the preview is done, or after
    ///   <see cref="GraceSeconds"/> with the distance estimated as retail's (MissionSites.TargetDistance: every captured
    ///   generated site was 153-165 m away). A cold choice can take 10+ s (the suite triage measured 80 98 to 80 99 at
    ///   11.9 s), and the info window shouldn't wait for it. The preview still lands when its choice finishes, for the accept.
    ///   Replies keep the order of their requests.
    ///
    /// The choice reads only the position and character copied when it starts, and shared read-only data (the catalog,
    /// mission definitions, the interior and NPC coverage caches it already shared with the mission tick).
    /// </summary>
    internal static class MissionPreviews
    {
        /// <summary>List previews choosing at once, server-wide (an info request's own preview doesn't wait for this).</summary>
        internal const int Concurrent = 2;
        private static readonly SemaphoreSlim gate = new SemaphoreSlim(Concurrent, Concurrent);
        /// <summary>How often a deferred info reply checks its preview, in seconds.</summary>
        internal const double PollSeconds = 0.1;
        /// <summary>How long an info reply waits for its preview before it goes with the estimated distance, in seconds.</summary>
        internal const double GraceSeconds = 1.0;

        internal static bool Generated(Mission mission) => mission != null && mission.phases.Count > 0 && mission.phases[0].site != null;

        private sealed class Job
        {
            internal readonly TaskCompletionSource<MissionSite> Done = new TaskCompletionSource<MissionSite>(TaskCreationOptions.RunContinuationsAsynchronously);
            internal Func<MissionSite> Choose;
            private int claimed;
            /// <summary>The first claim runs the choice; a list prefetch and an info request never both run it.</summary>
            internal bool Claim() => Interlocked.Exchange(ref claimed, 1) == 0;
            internal void Run()
            {
                try { Done.TrySetResult(Choose()); }
                catch (Exception ex) { Done.TrySetException(ex); }
            }
            internal Task<MissionSite> Task => Done.Task;
        }

        private sealed class PendingInfo
        {
            internal Mission Mission; internal ushort Txn; internal byte Difficulty; internal Job Job; internal Stopwatch Clock;
        }

        private sealed class Slot
        {
            internal readonly object Sync = new object();
            internal Dictionary<Mission, Job> Jobs = new Dictionary<Mission, Job>();
            internal readonly Queue<PendingInfo> Infos = new Queue<PendingInfo>();
            /// <summary>Previews still choosing after their info went with the estimate.</summary>
            internal readonly List<PendingInfo> Late = new List<PendingInfo>();
            internal bool Pumping;
        }

        private static readonly ConditionalWeakTable<ClientData, Slot> slots = new ConditionalWeakTable<ClientData, Slot>();

        /// <summary>Tests only: runs on the choosing thread before each preview choice.</summary>
        internal static Action BeforeChooseForTests;
        /// <summary>Tests only: stands in for MissionStaging.ChoosePreview.</summary>
        internal static Func<Mission, MissionSite> ChooserForTests;
        /// <summary>Tests only: stands in for sending the info reply (the last argument: sent with the estimated distance).</summary>
        internal static Action<WorldClient, Mission, ushort, bool> SenderForTests;

        private static void Send(WorldClient client, Mission mission, ushort txn, byte difficulty, bool estimate = false)
        {
            var sender = SenderForTests;
            if (sender != null) sender(client, mission, txn, estimate);
            else new ServerPackets().sendMissionInfo(mission, txn, difficulty, client, estimate);
        }

        /// <summary>Tests: the list or info preview job for this mission, or null.</summary>
        internal static Task<MissionSite> JobFor(ClientData data, Mission mission)
        {
            if (!slots.TryGetValue(data, out var slot)) return null;
            lock (slot.Sync) return slot.Jobs.TryGetValue(mission, out Job job) ? job.Task : null;
        }

        private static Job NewJob(WorldClient client, Mission mission)
        {
            double px = 0, py = 0, pz = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref px, ref py, ref pz);
            uint character = client.playerData.getCharID();
            var chooser = ChooserForTests;
            return new Job
            {
                Choose = () =>
                {
                    BeforeChooseForTests?.Invoke();
                    return chooser != null ? chooser(mission) : MissionStaging.ChoosePreview(mission, px, pz, character);
                }
            };
        }

        private static bool HasPreview(ClientData data, Mission mission) => data.missionPreview != null && data.missionPreviewFor == mission;

        /// <summary>Starts the previews of a list's generated missions, keeping those already started for missions still listed.</summary>
        internal static void Prefetch(WorldClient client, IEnumerable<Mission> missions)
        {
            ClientData data = client.playerData;
            var slot = slots.GetOrCreateValue(data);
            int started = 0;
            lock (slot.Sync)
            {
                var kept = new Dictionary<Mission, Job>();
                foreach (Mission mission in missions.Where(Generated).Distinct())
                {
                    if (slot.Jobs.TryGetValue(mission, out Job old) && !old.Task.IsFaulted && !old.Task.IsCanceled) { kept[mission] = old; continue; }
                    if (HasPreview(data, mission)) continue;
                    Job job = NewJob(client, mission);
                    kept[mission] = job;
                    started++;
                    Task.Run(async () =>
                    {
                        await gate.WaitAsync().ConfigureAwait(false);
                        try { if (job.Claim()) job.Run(); }
                        finally { gate.Release(); }
                    });
                }
                slot.Jobs = kept;
            }
            if (started > 0) Output.WriteDebugLog("[MISSION] Previewing " + started + " listed mission" + (started == 1 ? "" : "s") + " off the packet thread");
        }

        /// <summary>A finished preview for this mission, taken; false if there's none (MissionStaging.Preview then chooses).</summary>
        internal static bool TryTake(ClientData data, Mission mission, out MissionSite site)
        {
            site = null;
            if (!slots.TryGetValue(data, out var slot)) return false;
            lock (slot.Sync)
            {
                if (!slot.Jobs.TryGetValue(mission, out Job job) || !job.Task.IsCompleted) return false;
                slot.Jobs.Remove(mission);
                if (job.Task.Status != TaskStatus.RanToCompletion) return false;
                site = job.Task.Result;
                return true;
            }
        }

        /// <summary>
        /// Answers an info request (80 98): now when its preview is ready, else once it is, from DelayedActions. True when
        /// the reply was sent before returning.
        /// </summary>
        internal static bool SendInfo(WorldClient client, Mission mission, ushort txn, byte difficulty)
        {
            ClientData data = client.playerData;
            var slot = slots.GetOrCreateValue(data);
            bool now;
            lock (slot.Sync)
            {
                slot.Jobs.TryGetValue(mission, out Job job);
                now = slot.Infos.Count == 0 && (!Generated(mission) || HasPreview(data, mission) || job != null && job.Task.IsCompleted);
                if (!now)
                {
                    if (job == null && Generated(mission) && !HasPreview(data, mission))
                    {
                        job = NewJob(client, mission);
                        slot.Jobs[mission] = job;
                    }
                    // Ahead of the list's queue: an info request's own preview never waits for the gate
                    if (job != null && job.Claim()) Task.Run(job.Run);
                    slot.Infos.Enqueue(new PendingInfo { Mission = mission, Txn = txn, Difficulty = difficulty, Job = job, Clock = Stopwatch.StartNew() });
                    if (!slot.Pumping)
                    {
                        slot.Pumping = true;
                        DelayedActions.AfterFor(client, PollSeconds, () => Pump(client, slot));
                    }
                }
            }
            if (now)
            {
                Send(client, mission, txn, difficulty);
                if (Generated(mission)) Output.WriteDebugLog("[MISSION] Info for '" + mission.title + "' answered at once: its preview was ready");
                return true;
            }
            Output.WriteDebugLog("[MISSION] Info for '" + mission.title + "' waits for its preview off the packet thread");
            return false;
        }

        /// <summary>
        /// For an accept: lands a finished preview of this mission (MissionStaging.Preview takes it, so the accept uses that
        /// site and its first area laid out ahead), or returns the unfinished choice to wait for. Null when there's nothing to wait for.
        /// </summary>
        internal static Task AwaitForAccept(WorldClient client, Mission mission)
        {
            ClientData data = client.playerData;
            if (!Generated(mission) || HasPreview(data, mission)) return null;
            Task<MissionSite> job = JobFor(data, mission);
            if (job == null) return null;
            if (!job.IsCompleted) return job;
            if (job.Status == TaskStatus.RanToCompletion) MissionStaging.Preview(client, mission);
            return null;
        }

        /// <summary>A preview that finished after its info went with the estimate: kept for the accept if that mission is still selected.</summary>
        private static void Land(WorldClient client, PendingInfo late)
        {
            ClientData data = client.playerData;
            var list = data.currentMissionList;
            int index = data.selectedMissionIndex;
            bool selected = list != null && index >= 0 && index < list.Count && list[index] == late.Mission;
            if (!selected || HasPreview(data, late.Mission) || late.Job.Task.Status != TaskStatus.RanToCompletion) return;
            try
            {
                MissionStaging.Preview(client, late.Mission);
                Output.WriteDebugLog("[MISSION] Preview for '" + late.Mission.title + "' landed " + late.Clock.ElapsedMilliseconds + " ms after its info request; kept for the accept");
            }
            catch (Exception ex) { Output.WriteLine("[MISSION] Preview for '" + late.Mission.title + "' failed: " + ex.Message); }
        }

        private static void Pump(WorldClient client, Slot slot)
        {
            while (true)
            {
                PendingInfo head;
                bool estimate;
                List<PendingInfo> landed = null;
                lock (slot.Sync)
                {
                    if (slot.Infos.Count == 0)
                    {
                        if (slot.Late.Count == 0 || !client.Alive) { slot.Late.Clear(); slot.Pumping = false; return; }
                        landed = slot.Late.Where(l => l.Job.Task.IsCompleted).ToList();
                        slot.Late.RemoveAll(landed.Contains);
                        if (slot.Late.Count == 0) slot.Pumping = false;
                        else DelayedActions.AfterFor(client, PollSeconds, () => Pump(client, slot));
                    }
                    if (landed == null)
                    {
                        head = slot.Infos.Peek();
                        estimate = head.Job != null && !head.Job.Task.IsCompleted;
                        if (estimate && head.Clock.Elapsed.TotalSeconds < GraceSeconds && client.Alive)
                        {
                            DelayedActions.AfterFor(client, PollSeconds, () => Pump(client, slot));
                            return;
                        }
                        slot.Infos.Dequeue();
                        if (estimate) slot.Late.Add(head);
                    }
                    else { head = null; estimate = false; }
                }
                if (landed != null)
                {
                    foreach (var late in landed) Land(client, late);
                    return;
                }
                if (!client.Alive) continue;
                try
                {
                    Send(client, head.Mission, head.Txn, head.Difficulty, estimate);
                    Output.WriteDebugLog("[MISSION] Info for '" + head.Mission.title + "' sent after " + head.Clock.ElapsedMilliseconds + " ms " +
                        (estimate ? "with the estimated distance; its preview is still being chosen off the packet thread" : "of preview off the packet thread"));
                }
                catch (Exception ex)
                {
                    Output.WriteLine("[MISSION] Info for '" + head.Mission.title + "' failed: " + ex.Message);
                }
            }
        }
    }
}
