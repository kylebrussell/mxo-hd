using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;

namespace hds
{
    /// <summary>
    /// An NPC-interior area's planning (MissionNpcInteriorPlanning.PrepareCore: room roles, entries, routes and doors) and its
    /// street context, run once per area off the caller's thread. Headless machines-critical-opening measured them at
    /// 313-368 ms and 400-740 ms inside the phase change's mission tick (a 1008 ms tick) and the accept's packet thread
    /// (about 1.2 s), as #1511 and #1517 found for open-floor areas.
    ///
    /// Kept per progress, keyed by the phase, the chosen site and the progress's identity and start: the same inputs
    /// PrepareCore reads. A no-wait caller (the phase change and an ordinary accept: MissionOpenFloorGeometryJobs.NoWait) gets
    /// Pending until it is done and asks again; every other caller waits, as before. The admission then runs its usual
    /// before-state checks on the answer, on the caller's thread.
    ///
    /// Thread safety: PrepareCore reads the progress's fixed mission, identity and start, the site catalog entry and the
    /// evidence provider's immutable data (the same reads it already made on players' packet threads at accept, beside the
    /// mission tick). MissionStreetCoverage.TryPrepare reads the same fixed fields and keeps its answer in a locked table.
    /// </summary>
    internal static class MissionNpcInteriorJobs
    {
        internal const string Work = "NPC planning";

        private sealed class Key
        {
            internal int Phase; internal MissionSite Site; internal long Started; internal string Identity;
            internal bool Matches(Key o) => Phase == o.Phase && ReferenceEquals(Site, o.Site) && Started == o.Started && Identity == o.Identity;
        }

        private sealed class Slot
        {
            internal readonly object Sync = new object();
            internal readonly List<(Key Key, Task<MissionNpcInteriorPlanning.Core> Job)> Jobs = new List<(Key, Task<MissionNpcInteriorPlanning.Core>)>();
            internal int Started;
        }

        private static readonly ConditionalWeakTable<MissionProgress, Slot> slots = new ConditionalWeakTable<MissionProgress, Slot>();

        /// <summary>Plannings started for this progress (tests).</summary>
        internal static int StartedFor(MissionProgress progress) => slots.TryGetValue(progress, out var slot) ? slot.Started : 0;

        /// <summary>
        /// This area's planning: started off this thread on first ask, reused after. False (refusal Pending, deferred through
        /// MissionOpenFloorGeometryJobs) while it runs and this thread is in a no-wait scope.
        /// </summary>
        internal static bool TryGet(MissionProgress progress, int phase, MissionSite site, Func<MissionNpcInteriorPlanning.Core> plan, out MissionNpcInteriorPlanning.Core core)
        {
            core = null;
            var key = new Key { Phase = phase, Site = site, Started = progress.startedAt, Identity = progress.persistenceId };
            var slot = slots.GetOrCreateValue(progress);
            Task<MissionNpcInteriorPlanning.Core> job;
            lock (slot.Sync)
            {
                slot.Jobs.RemoveAll(j => j.Key.Phase != phase || j.Key.Started != key.Started || j.Key.Identity != key.Identity);
                job = slot.Jobs.FirstOrDefault(j => j.Key.Matches(key)).Job;
                if (job == null)
                {
                    slot.Started++;
                    job = Task.Run(() =>
                    {
                        var clock = Stopwatch.StartNew();
                        var answer = plan();
                        Output.WriteDebugLog("[MISSION] NPC interior planning for phase " + phase + " done off the caller's thread in " + clock.ElapsedMilliseconds + " ms" +
                            (answer.Ok ? "" : ": " + answer.Refusal));
                        return answer;
                    });
                    slot.Jobs.Add((key, job));
                }
            }
            if (!job.IsCompleted && MissionOpenFloorGeometryJobs.Waiting)
            {
                MissionOpenFloorGeometryJobs.Defer(job, Work);
                return false;
            }
            try { core = job.GetAwaiter().GetResult(); }
            catch
            {
                lock (slot.Sync) slot.Jobs.RemoveAll(j => ReferenceEquals(j.Job, job));
                throw;
            }
            return true;
        }
    }
}
