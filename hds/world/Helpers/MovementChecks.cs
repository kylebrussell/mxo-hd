using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.CompilerServices;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Server-side sanity checks on the positions a client reports in its own view (docs/HOSTING.md, "Movement
    /// checks"). On by default only with MXO_ENV=production; MXO_MOVE_CHECKS turns them on (1), off (0) or log-only
    /// (log) anywhere. A rejected position isn't accepted, and the client is put back where the server has it, the
    /// same correction a stun or root uses (ControlActions.CorrectPosition).
    ///
    /// What counts as impossible, in world units (centimetres), horizontally:
    /// - a teleport-sized jump: one update farther than MXO_MOVE_TELEPORT (default 15000, 150 m) from the last
    ///   accepted position;
    /// - sustained speed above the budget: distance is paid from a bucket that refills at MXO_MOVE_SPEED (default
    ///   4000 a second: the run is 1600, Hyper Speed adds 45 %, with room for lag) and holds MXO_MOVE_BURST (default
    ///   12000: a full Hyper Jump is 8000);
    /// - a position outside the district: farther than MXO_MOVE_BOUNDS_MARGIN (default 50000) outside the box of the
    ///   district's static objects (data/staticObjects_*.csv).
    /// Vertical movement is checked only against the district box: falls and Hyper Jumps climb and drop fast.
    ///
    /// Legitimate teleports are server-side moves (hardlines, elevators, ?gotopos, mission doors, respawn, Hyper Jump
    /// landings, world changes): they set the player's position on the server, so whenever that position differs
    /// from the last one this check accepted, the check starts again from it with a full bucket.
    /// </summary>
    public sealed class MovementChecks
    {
        public enum Mode { Off, Log, On }

        public Mode Enforcement { get; }
        public double TeleportDistance { get; }
        public double SpeedPerSecond { get; }
        public double Burst { get; }
        public double BoundsMargin { get; }

        public MovementChecks(Mode mode, double teleport = 15000, double speed = 4000, double burst = 12000, double boundsMargin = 50000)
        {
            Enforcement = mode;
            TeleportDistance = teleport;
            SpeedPerSecond = speed;
            Burst = burst;
            BoundsMargin = boundsMargin;
        }

        public static MovementChecks FromEnvironment(Func<string, string> env = null)
        {
            env ??= Environment.GetEnvironmentVariable;
            string modeText = (env("MXO_MOVE_CHECKS") ?? "").Trim().ToLowerInvariant();
            Mode mode;
            if (modeText == "1" || modeText == "on" || modeText == "true" || modeText == "yes") mode = Mode.On;
            else if (modeText == "log") mode = Mode.Log;
            else if (modeText == "0" || modeText == "off" || modeText == "false" || modeText == "no") mode = Mode.Off;
            else mode = DeploymentEnvironment.IsProductionValue(env(DeploymentEnvironment.Variable)) ? Mode.On : Mode.Off;
            double Number(string name, double fallback) =>
                double.TryParse(env(name), NumberStyles.Float, CultureInfo.InvariantCulture, out double v) && v > 0 ? v : fallback;
            return new MovementChecks(mode, Number("MXO_MOVE_TELEPORT", 15000), Number("MXO_MOVE_SPEED", 4000),
                Number("MXO_MOVE_BURST", 12000), Number("MXO_MOVE_BOUNDS_MARGIN", 50000));
        }

        /// <summary>A district's box (from its static objects), in world units.</summary>
        public readonly struct Box
        {
            public Box(double minX, double minY, double minZ, double maxX, double maxY, double maxZ)
            {
                MinX = minX; MinY = minY; MinZ = minZ; MaxX = maxX; MaxY = maxY; MaxZ = maxZ;
            }
            public double MinX { get; }
            public double MinY { get; }
            public double MinZ { get; }
            public double MaxX { get; }
            public double MaxY { get; }
            public double MaxZ { get; }
            public bool Contains(double x, double y, double z, double margin) =>
                x >= MinX - margin && x <= MaxX + margin && y >= MinY - margin && y <= MaxY + margin &&
                z >= MinZ - margin && z <= MaxZ + margin;
        }

        public enum Verdict { Accept, Reject }

        /// <summary>One connection's baseline: the last accepted position, when, and the distance budget left.</summary>
        public sealed class State
        {
            internal bool HasBaseline;
            internal double X, Y, Z, At, Budget;
            internal double LastLog = double.NegativeInfinity;
            internal int Unlogged;
            public int Rejected { get; internal set; }
            public int Rebased { get; internal set; }
        }

        /// <summary>
        /// Checks a reported position. <paramref name="serverX"/>.. are where the server has the player now: when that
        /// isn't the last position this check accepted, the server moved the player, and the check starts from there.
        /// <paramref name="district"/> is the district's box, or null when unknown (no bounds check).
        /// </summary>
        public Verdict Check(State state, double x, double y, double z, double serverX, double serverY, double serverZ,
            Box? district, double now, out string reason)
        {
            reason = null;
            if (Enforcement == Mode.Off) return Verdict.Accept;
            if (double.IsNaN(x) || double.IsNaN(y) || double.IsNaN(z) || double.IsInfinity(x) || double.IsInfinity(y) || double.IsInfinity(z))
            {
                reason = "a position that isn't a number";
                return Count(state, now);
            }
            if (!state.HasBaseline || serverX != state.X || serverY != state.Y || serverZ != state.Z)
            {
                if (state.HasBaseline) state.Rebased++;
                state.HasBaseline = true;
                state.X = serverX; state.Y = serverY; state.Z = serverZ;
                state.At = now;
                state.Budget = Burst;
            }

            if (district is Box box && !box.Contains(x, y, z, BoundsMargin))
            {
                reason = "outside the district (" + Format(x, y, z) + ")";
                return Count(state, now);
            }

            double dx = x - state.X, dz = z - state.Z;
            double distance = Math.Sqrt(dx * dx + dz * dz);
            if (distance > TeleportDistance)
            {
                reason = "a " + Metres(distance) + " jump in one update (limit " + Metres(TeleportDistance) + ")";
                return Count(state, now);
            }
            double budget = Math.Min(Burst, state.Budget + Math.Max(0, now - state.At) * SpeedPerSecond);
            if (distance > budget)
            {
                state.Budget = budget;
                state.At = now;
                reason = "too fast: " + Metres(distance) + " with " + Metres(budget) + " of movement left (" +
                         Metres(SpeedPerSecond) + "/s, burst " + Metres(Burst) + ")";
                return Count(state, now);
            }

            state.Budget = budget - distance;
            state.At = now;
            state.X = x; state.Y = y; state.Z = z;
            return Verdict.Accept;
        }

        private Verdict Count(State state, double now)
        {
            state.Rejected++;
            state.Unlogged++;
            if (Enforcement == Mode.Log)
            {
                state.HasBaseline = false; // follow the client from here: log-only must never fight it
                return Verdict.Accept;
            }
            return Verdict.Reject;
        }

        /// <summary>True (once per 10 s per connection) when a rejection should be logged; returns the count since.</summary>
        internal static bool ShouldLog(State state, double now, out int count)
        {
            count = state.Unlogged;
            if (now - state.LastLog < 10) return false;
            state.LastLog = now;
            state.Unlogged = 0;
            return true;
        }

        private static string Metres(double units) => (units / 100).ToString("0.#", CultureInfo.InvariantCulture) + " m";

        private static string Format(double x, double y, double z) =>
            x.ToString("0", CultureInfo.InvariantCulture) + ", " + y.ToString("0", CultureInfo.InvariantCulture) + ", " +
            z.ToString("0", CultureInfo.InvariantCulture);

        // ---- the server's instance ----

        private static MovementChecks current;
        private static readonly ConditionalWeakTable<WorldClient, State> States = new ConditionalWeakTable<WorldClient, State>();
        private static readonly Stopwatch Clock = Stopwatch.StartNew();
        private static readonly object BoxesLock = new object();
        private static Dictionary<uint, Box> boxes;

        public static MovementChecks Current
        {
            get
            {
                MovementChecks value = current;
                if (value != null) return value;
                value = FromEnvironment();
                current = value;
                if (value.Enforcement != Mode.Off)
                    Output.WriteLine("[MOVE] Movement checks " + (value.Enforcement == Mode.On ? "on" : "log-only") + ": jump limit " +
                                     Metres(value.TeleportDistance) + ", speed " + Metres(value.SpeedPerSecond) + "/s, burst " +
                                     Metres(value.Burst) + ", district margin " + Metres(value.BoundsMargin));
                return value;
            }
            internal set => current = value;
        }

        /// <summary>Each district's box from the static objects the server loaded (metr id = district id).</summary>
        internal static Dictionary<uint, Box> BuildBoxes(IEnumerable<StaticWorldObject> objects)
        {
            var min = new Dictionary<uint, (double X, double Y, double Z)>();
            var max = new Dictionary<uint, (double X, double Y, double Z)>();
            foreach (StaticWorldObject o in objects)
            {
                if (o == null) continue;
                uint id = o.metrId;
                if (!min.TryGetValue(id, out var lo))
                {
                    min[id] = (o.pos_x, o.pos_y, o.pos_z);
                    max[id] = (o.pos_x, o.pos_y, o.pos_z);
                    continue;
                }
                var hi = max[id];
                min[id] = (Math.Min(lo.X, o.pos_x), Math.Min(lo.Y, o.pos_y), Math.Min(lo.Z, o.pos_z));
                max[id] = (Math.Max(hi.X, o.pos_x), Math.Max(hi.Y, o.pos_y), Math.Max(hi.Z, o.pos_z));
            }
            var result = new Dictionary<uint, Box>();
            foreach (var pair in min)
            {
                var hi = max[pair.Key];
                result[pair.Key] = new Box(pair.Value.X, pair.Value.Y, pair.Value.Z, hi.X, hi.Y, hi.Z);
            }
            return result;
        }

        private static Box? DistrictBox(uint district)
        {
            Dictionary<uint, Box> map = boxes;
            if (map == null)
            {
                lock (BoxesLock)
                {
                    map = boxes;
                    if (map == null)
                    {
                        try { map = BuildBoxes(DataLoader.getInstance().WorldObjectsDB); }
                        catch (Exception e) { Output.WriteLine("[MOVE] No district boxes: " + e.Message); map = new Dictionary<uint, Box>(); }
                        boxes = map;
                    }
                }
            }
            return map.TryGetValue(district, out Box box) ? box : (Box?)null;
        }

        /// <summary>PlayerCharacter's gate for a reported own-view position: true to accept it.</summary>
        public static bool Admit(WorldClient client, double x, double y, double z)
        {
            MovementChecks checks = Current;
            if (checks.Enforcement == Mode.Off || client?.playerInstance == null || client.playerData == null || client.IsBot) return true;
            State state = States.GetValue(client, _ => new State());
            double sx = 0, sy = 0, sz = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref sx, ref sy, ref sz);
            double now = Clock.Elapsed.TotalSeconds;
            Verdict verdict = checks.Check(state, x, y, z, sx, sy, sz, DistrictBox(client.playerData.getDistrictId()), now, out string reason);
            if (reason != null && ShouldLog(state, now, out int count))
            {
                string who;
                try { who = SocialHandler.HandleOf(client) + " (char " + client.playerData.getCharID() + ")"; }
                catch { who = "a client"; }
                Output.WriteLine("[MOVE] " + who + " " + (verdict == Verdict.Reject ? "put back" : "would be put back") + ": " + reason +
                                 (count > 1 ? " (" + count + " since the last line)" : ""));
            }
            return verdict == Verdict.Accept;
        }
    }
}
