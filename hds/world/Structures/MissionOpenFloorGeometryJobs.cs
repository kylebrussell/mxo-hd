using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;

namespace hds
{
    /// <summary>
    /// Open-floor layout (MissionOpenFloorPhasePlanner.TryPlan) runs off the caller's thread, keyed by the exact geometry
    /// key TryGeometry already computes: a hash of the search policy and every object's request. TryPlan is a pure
    /// function of those requests, so one key always has one answer, and a finished answer is reused.
    ///
    /// Callers that must not block (the shared mission tick at a phase change, and mission accept) open a
    /// <see cref="NoWait"/> scope: a key whose job hasn't finished then refuses as <see cref="Pending"/>, and the caller
    /// asks again later through the same admission, so every existing stale-result check (Current, BeforeCurrent,
    /// BindOutput) still runs on the commit. Every other caller waits, as before.
    ///
    /// Thread safety (audited for this change): TryPlan reads only its Input requests, built before the job starts and
    /// not mutated afterwards, and MissionOpenFloorResolver's topologyCache, a ConcurrentDictionary of
    /// Lazy (ExecutionAndPublication) over immutable numeric surfaces. Neither reaches NavMesh, Store, WorldServer or a
    /// client. Plan results are only read after the job finishes (MissionOpenFloorPlacement.From copies them).
    /// </summary>
    internal static class MissionOpenFloorGeometryJobs
    {
        internal const string Pending = "GeometryPending";
        /// <summary>Finished answers kept for reuse; the oldest finished ones are dropped past this.</summary>
        internal const int Retained = 256;

        internal sealed class Outcome
        {
            internal bool Ok;
            internal MissionOpenFloorPhasePlanner.Plan Plan;
            internal string Refusal;
            internal long Milliseconds;
        }

        private static readonly ConcurrentDictionary<string, Lazy<Task<Outcome>>> jobs =
            new ConcurrentDictionary<string, Lazy<Task<Outcome>>>(StringComparer.Ordinal);
        private static readonly ConcurrentQueue<string> order = new ConcurrentQueue<string>();

        [ThreadStatic] private static int noWait;
        [ThreadStatic] private static Task lastPending;
        [ThreadStatic] private static string lastPendingWork;

        /// <summary>While open, a geometry key whose job hasn't finished refuses as Pending instead of blocking.</summary>
        internal readonly struct NoWaitScope : IDisposable
        {
            internal NoWaitScope(bool enabled) { if (enabled) noWait++; Enabled = enabled; lastPending = null; lastPendingWork = null; }
            private readonly bool Enabled;
            public void Dispose() { if (Enabled) noWait--; }
        }
        internal static NoWaitScope NoWait() => new NoWaitScope(true);

        /// <summary>The job the last Pending refusal on this thread is waiting for.</summary>
        internal static Task LastPending => lastPending;
        /// <summary>What that job is doing ("layout", or "site choice" for MissionOpenFloorSiteChoices), for the log.</summary>
        internal static string LastPendingWork => lastPendingWork ?? "layout";
        /// <summary>Whether this thread is in a no-wait scope.</summary>
        internal static bool Waiting => noWait > 0;
        /// <summary>Another off-thread job a no-wait caller refuses as Pending for (the next area's site choice).</summary>
        internal static string Defer(Task job, string work)
        {
            lastPending = job;
            lastPendingWork = work;
            return Pending;
        }

        /// <summary>The layout for these inputs; false with <see cref="Pending"/> while it runs in a no-wait scope.</summary>
        internal static bool TryPlan(string key, IReadOnlyList<MissionOpenFloorPhasePlanner.Input> inputs,
            out MissionOpenFloorPhasePlanner.Plan plan, out string refusal)
        {
            var job = jobs.GetOrAdd(key, k =>
            {
                order.Enqueue(k);
                return new Lazy<Task<Outcome>>(() => Task.Run(() =>
                {
                    var clock = Stopwatch.StartNew();
                    MissionOpenFloorPhasePlanner.Plan planned;string why;
                    bool ok = PlannerForTests != null ? PlannerForTests(inputs, out planned, out why)
                        : MissionOpenFloorPhasePlanner.TryPlan(inputs, out planned, out why);
                    return new Outcome { Ok = ok, Plan = planned, Refusal = why, Milliseconds = clock.ElapsedMilliseconds };
                }), LazyThreadSafetyMode.ExecutionAndPublication);
            }).Value;
            Trim();
            if (!job.IsCompleted && noWait > 0)
            {
                lastPending = job;
                lastPendingWork = "layout";
                plan = null;
                refusal = Pending;
                return false;
            }
            var outcome = job.GetAwaiter().GetResult();
            plan = outcome.Plan;
            refusal = outcome.Refusal;
            return outcome.Ok;
        }

        private static void Trim()
        {
            while (jobs.Count > Retained && order.TryPeek(out string oldest))
            {
                if (jobs.TryGetValue(oldest, out var job) && job.IsValueCreated && !job.Value.IsCompleted) break;
                if (order.TryDequeue(out oldest)) jobs.TryRemove(oldest, out _);
            }
        }

        internal delegate bool Planner(IReadOnlyList<MissionOpenFloorPhasePlanner.Input> inputs, out MissionOpenFloorPhasePlanner.Plan plan, out string refusal);
        /// <summary>Tests only: stands in for TryPlan.</summary>
        internal static Planner PlannerForTests;

        internal static int Count => jobs.Count;

        /// <summary>Tests: forget every answer.</summary>
        internal static void Clear() { jobs.Clear(); while (order.TryDequeue(out _)) { } }
    }
}
