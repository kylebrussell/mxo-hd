using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace hds
{
    /// <summary>
    /// A fresh open-floor area's site choice (MissionSites.Choose with the full interior admission check, then its object
    /// sources and elevator witness) runs once per area and off the caller's thread, the way #1511 moved the layout.
    ///
    /// Native QA of #1511 (seed 201202, Poster Hunt) measured the phase change's choice at 1570 ms inside the shared
    /// MissionRuntime.TickAll (a 2047 ms tick for every player), and then a second, identical choice when the admission
    /// was asked again after the layout job: nothing kept the first answer. The acceptance path repeated it the same way
    /// when its deferred accept resumed.
    ///
    /// The answer is kept on the MissionProgress, keyed by everything the choice reads that can differ between asks
    /// (phase, start, character, catalog, preview, the sites already rejected for geometry), so asking again reuses it.
    /// The player's position is read once, when the choice starts. A no-wait caller (the phase change and an ordinary
    /// accept, MissionOpenFloorGeometryJobs.NoWait) gets Pending until it is done; every other caller waits, as before.
    ///
    /// Thread safety: the job reads only what the caller copied for it (position, seed, the exclusion and rejection sets)
    /// and the shared, read-only mission definitions and site catalog. Its checks (MissionInteriorSites, source pools,
    /// MissionElevatorPoses) already ran concurrently on players' packet threads at accept, beside the mission tick; their
    /// caches are locked. Nothing it returns is read before the job completes.
    /// </summary>
    internal sealed class MissionOpenFloorSiteChoices
    {
        internal const string Work = "site choice";

        /// <summary>The choice's answer: what PrepareCandidate's fresh branch used to compute inline.</summary>
        internal sealed class Fresh
        {
            internal MissionSite Site;
            internal MissionOpenFloorChoice[] Choices = Array.Empty<MissionOpenFloorChoice>();
            internal MissionElevatorWitness Elevator;
            internal string ElevatorRefusal;
            /// <summary>The chosen site's source pools refused (the choice then has no objects), and why.</summary>
            internal bool PoolRefused;
            internal string PoolRefusal;
            internal long Milliseconds;
        }

        /// <summary>What distinguishes one choice from another for the same progress.</summary>
        internal sealed class Key
        {
            internal readonly int Phase;
            internal readonly long Started;
            internal readonly uint Character;
            internal readonly object Catalog;
            internal readonly MissionSite Preview;
            internal readonly HashSet<MissionSite> Rejected;
            internal Key(int phase, long started, uint character, object catalog, MissionSite preview, IEnumerable<MissionSite> rejected)
            {
                Phase = phase; Started = started; Character = character; Catalog = catalog; Preview = preview;
                Rejected = rejected == null ? new HashSet<MissionSite>() : new HashSet<MissionSite>(rejected);
            }
            internal bool SameArea(Key other) => other != null && Phase == other.Phase && Started == other.Started && Character == other.Character;
            internal bool Matches(Key other) => SameArea(other) && ReferenceEquals(Catalog, other.Catalog) &&
                ReferenceEquals(Preview, other.Preview) && Rejected.SetEquals(other.Rejected);
        }

        private readonly object sync = new object();
        private readonly List<(Key Key, Task<Fresh> Job)> jobs = new List<(Key, Task<Fresh>)>();
        private int started;

        /// <summary>Choices started for this progress (tests, and the QA log).</summary>
        internal int Started => Volatile.Read(ref started);

        /// <summary>Tests only: runs on the job's thread before the choice.</summary>
        internal static Action BeforeChooseForTests;

        /// <summary>
        /// The choice for this key: started off this thread on first ask, reused on every later ask. False with the job
        /// deferred through MissionOpenFloorGeometryJobs (refusal Pending) while it runs and this thread is in a no-wait scope.
        /// </summary>
        internal static bool TryGet(MissionProgress progress, Key key, Func<Fresh> choose, out Fresh fresh)
        {
            fresh = null;
            var slot = progress.openFloorSiteChoices;
            if (slot == null)
            {
                Interlocked.CompareExchange(ref progress.openFloorSiteChoices, new MissionOpenFloorSiteChoices(), null);
                slot = progress.openFloorSiteChoices;
            }
            Task<Fresh> job;
            lock (slot.sync)
            {
                // Answers for an earlier area (or another start/character) are never asked for again
                slot.jobs.RemoveAll(j => !j.Key.SameArea(key));
                job = slot.jobs.FirstOrDefault(j => j.Key.Matches(key)).Job;
                if (job == null)
                {
                    slot.started++;
                    int count = slot.started;
                    job = Task.Run(() =>
                    {
                        var clock = Stopwatch.StartNew();
                        BeforeChooseForTests?.Invoke();
                        var answer = choose();
                        answer.Milliseconds = clock.ElapsedMilliseconds;
                        Output.WriteDebugLog("[MISSION] Next-area site choice " + count + " for phase " + key.Phase + " done off the caller's thread in " +
                            answer.Milliseconds + " ms" + (answer.Site == null ? ": no site" : ""));
                        return answer;
                    });
                    slot.jobs.Add((key, job));
                }
            }
            if (!job.IsCompleted && MissionOpenFloorGeometryJobs.Waiting)
            {
                MissionOpenFloorGeometryJobs.Defer(job, Work);
                return false;
            }
            try
            {
                fresh = job.GetAwaiter().GetResult();
            }
            catch
            {
                // Ask afresh next time rather than replaying the failure forever; the caller sees it now, as before.
                lock (slot.sync) slot.jobs.RemoveAll(j => ReferenceEquals(j.Job, job));
                throw;
            }
            return true;
        }
    }
}
