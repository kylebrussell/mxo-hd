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
        /// A generated mission's first open-floor area, chosen and laid out while the player reads its info. Native QA of #1511
        /// measured Poster Hunt's first-area layout at about 21 s (18-19 s headless): the accept waited all of it. Starting the
        /// same choice and layout when the preview site is picked lets an accept made after reading the briefing adopt them.
        /// </summary>
        internal sealed class Speculation
        {
            internal Mission Mission;
            internal MissionSite Preview;
            internal object Catalog;
            internal bool Street;
            internal Task<Fresh> Job;
        }

        /// <summary>First-area layouts started ahead at once, server-wide; past this a preview starts none (the accept lays out as before).</summary>
        internal const int MaxSpeculating = 2;
        private static int speculating;
        internal static int Speculating => Volatile.Read(ref speculating);

        /// <summary>
        /// Starts the first area's choice for this preview (MissionOpenFloorAdmission.ChooseFresh with the preview, as the accept
        /// does), then its layout job. Kept on the player's data with the preview; an accept of the same mission with the same
        /// preview adopts it (MissionOpenFloorAdmission.PrepareCandidate). The choice reads only these copies and shared
        /// read-only data, as a phase change's does.
        /// </summary>
        internal static void Speculate(WorldClient client, Mission mission, MissionSite preview, IReadOnlyList<MissionSite> catalog = null)
        {
            ClientData data = client.playerData;
            var phase = mission?.phases.FirstOrDefault();
            if (preview == null || !MissionOpenFloorAdmission.Requires(phase)) return;
            var last = data.missionPreviewChoice;
            if (last != null && last.Mission == mission && last.Preview == preview) return;
            // Everything that may throw comes before the count is taken
            var sites = catalog ?? MissionSites.For(mission.district);
            if (Interlocked.Increment(ref speculating) > MaxSpeculating)
            {
                Interlocked.Decrement(ref speculating);
                Output.WriteDebugLog("[MISSION] First area of '" + mission.title + "' not laid out ahead: " + MaxSpeculating + " already running");
                return;
            }
            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref x, ref y, ref z);
            // As an accept's seed, with the clock in place of the not yet known start (the QA seed, when set, replaces both)
            int seed = unchecked((int)data.getCharID() * 7919 + mission.id * 31 + 1 + Environment.TickCount);
            bool streetPolicy = MissionStreetCoverage.Enroll(mission);
            var street = streetPolicy ? MissionStreetCoverage.Filter(mission, 0) : null;
            int requiredNpcs = mission.npcs.Count(n => n.at == 1) + MissionStaging.SpotsForWaves(phase);
            bool Eligible(MissionSite s) => (street == null || street(s)) && MissionInteriorSites.Eligible(phase, s, out _, requiredNpcs);
            var job = Task.Run(() =>
            {
                Task layout = null;
                try
                {
                    var clock = Stopwatch.StartNew();
                    BeforeChooseForTests?.Invoke();
                    var answer = MissionOpenFloorAdmission.ChooseFresh(mission, 0, sites, preview, x, z, seed, new HashSet<MissionSite>(), Eligible, requiredNpcs);
                    answer.Milliseconds = clock.ElapsedMilliseconds;
                    if (answer.Site != null && !answer.PoolRefused)
                    {
                        // The same pending admission shape the accept builds, so the layout job's key is the accept's
                        var pending = new MissionOpenFloorPendingAdmission(1, mission.id, null, 0, 0, MissionOpenFloorSite.From(answer.Site), answer.Choices, answer.ElevatorRefusal, answer.Elevator);
                        using (MissionOpenFloorGeometryJobs.NoWait())
                        {
                            MissionOpenFloorAdmission.TryGeometry(mission, 0, answer.Site, answer.Choices, out _, out string refusal, pending);
                            if (refusal == MissionOpenFloorGeometryJobs.Pending) layout = MissionOpenFloorGeometryJobs.LastPending;
                        }
                    }
                    Output.WriteDebugLog("[MISSION] First area of '" + mission.title + "' chosen ahead in " + answer.Milliseconds + " ms" +
                        (layout != null ? ", laying it out" : answer.Site == null ? ": no site" : ""));
                    return answer;
                }
                finally
                {
                    if (layout == null) Interlocked.Decrement(ref speculating);
                    else layout.ContinueWith(_ => Interlocked.Decrement(ref speculating), TaskScheduler.Default);
                }
            });
            data.missionPreviewChoice = new Speculation { Mission = mission, Preview = preview, Catalog = sites, Street = streetPolicy, Job = job };
            Output.WriteDebugLog("[MISSION] Choosing and laying out the first area of '" + mission.title + "' while its info is read");
        }

        /// <summary>The preview's choice an accept of this first area may adopt, or null.</summary>
        internal static Task<Fresh> Adoptable(ClientData data, Mission mission, int phase, MissionSite preview, object catalog, bool street, ICollection<MissionSite> rejected, int earlierSites)
        {
            var s = data.missionPreviewChoice;
            if (s == null || phase != 0 || preview == null || s.Mission != mission || s.Preview != preview || !ReferenceEquals(s.Catalog, catalog) ||
                s.Street != street || (rejected != null && rejected.Count > 0) || earlierSites != 0 || s.Job.IsFaulted || s.Job.IsCanceled) return null;
            return s.Job;
        }

        /// <summary>
        /// The choice for this key: started off this thread on first ask, reused on every later ask. False with the job
        /// deferred through MissionOpenFloorGeometryJobs (refusal Pending) while it runs and this thread is in a no-wait scope.
        /// </summary>
        /// <param name="adopt">A choice already made for this area (the first area's, made while the player read the mission's
        /// info: <see cref="Speculate"/>), used instead of starting one.</param>
        internal static bool TryGet(MissionProgress progress, Key key, Func<Fresh> choose, out Fresh fresh, Task<Fresh> adopt = null)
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
                if (job == null && adopt != null)
                {
                    job = adopt;
                    slot.jobs.Add((key, job));
                    Output.WriteDebugLog("[MISSION] Acceptance adopts the first area chosen while the info was read (" + (adopt.IsCompleted ? "chosen" : "still choosing") + ")");
                }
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
