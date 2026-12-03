using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.CompilerServices;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Per-connection token buckets for chat and the RPCs that cost the server a database round trip
    /// (docs/HOSTING.md, "Chat and RPC rate limits"). On by default only with MXO_ENV=production; MXO_RATE_LIMITS
    /// turns them on (1), off (0) or to log-only (log) anywhere.
    ///
    /// Over a limit the RPC is dropped and logged (once per burst, then a count every 10 s): the stock client has no
    /// "you're sending too fast" line, and the client keeps working when a chat line or a list request goes
    /// unanswered. A connection that keeps flooding (MXO_RATE_KICK_DROPS drops within MXO_RATE_KICK_SECONDS) is
    /// disconnected like a GM ?kick, with a notice.
    /// </summary>
    public sealed class RpcRateLimits
    {
        public enum Category { Chat, Tell, Emote, Missions, Vendor, Marketplace, Mail, Support }

        public enum Mode { Off, Log, On }

        public readonly struct Limit
        {
            public Limit(double perSecond, double burst) { PerSecond = perSecond; Burst = burst; }
            public double PerSecond { get; }
            public double Burst { get; }
            public override string ToString() => PerSecond.ToString("0.##", CultureInfo.InvariantCulture) + "/s, burst " +
                                                 Burst.ToString("0.##", CultureInfo.InvariantCulture);
        }

        /// <summary>Production defaults: well above what a player clicking and typing does (a sustained 2 lines a second).</summary>
        public static readonly IReadOnlyDictionary<Category, Limit> Defaults = new Dictionary<Category, Limit>
        {
            [Category.Chat] = new Limit(2, 10),         // 28: say, shout, emote text, group/room chat, ? commands
            [Category.Tell] = new Limit(2, 10),         // 29
            [Category.Emote] = new Limit(2, 10),        // 30: animated emotes
            [Category.Missions] = new Limit(3, 15),     // 94 list, 98 info, 9b accept
            [Category.Vendor] = new Limit(5, 25),       // 81 0e buy, 81 11 sell (a row of quick buys)
            [Category.Marketplace] = new Limit(3, 15),  // 81 24 list, 81 26 buy, 81 29 open, 81 2b place
            [Category.Mail] = new Limit(3, 15),         // 81 e5 .. 81 fe
            [Category.Support] = new Limit(1, 5),       // 81 b0 .. 81 bd CS Assist tickets
        };

        /// <summary>The category of an RPC header, or null for one that isn't limited.</summary>
        public static Category? CategoryOf(int header)
        {
            switch (header)
            {
                case 0x28: return Category.Chat;
                case 0x29: return Category.Tell;
                case 0x30: return Category.Emote;
                case 0x94: case 0x98: case 0x9b: return Category.Missions;
                case 0x10e: case 0x111: return Category.Vendor;
                case 0x124: case 0x126: case 0x129: case 0x12b: return Category.Marketplace;
                case 0x1e5: case 0x1ea: case 0x1f0: case 0x1f4: case 0x1f6: case 0x1f8: case 0x1fa: case 0x1fc: case 0x1fe:
                    return Category.Mail;
                case 0x1b0: case 0x1b2: case 0x1b4: case 0x1b7: case 0x1b9: case 0x1bb: case 0x1bd: return Category.Support;
                default: return null;
            }
        }

        public Mode Enforcement { get; }
        public IReadOnlyDictionary<Category, Limit> Limits { get; }
        /// <summary>Drops within <see cref="KickWindowSeconds"/> that disconnect the connection; 0 never does.</summary>
        public int KickDrops { get; }
        public double KickWindowSeconds { get; }

        public RpcRateLimits(Mode mode, IReadOnlyDictionary<Category, Limit> limits = null, int kickDrops = 60, double kickWindowSeconds = 60)
        {
            Enforcement = mode;
            Limits = limits ?? Defaults;
            KickDrops = Math.Max(0, kickDrops);
            KickWindowSeconds = kickWindowSeconds > 0 ? kickWindowSeconds : 60;
        }

        /// <summary>
        /// From the environment: MXO_RATE_LIMITS (1/on, 0/off, log; default on in production, off otherwise),
        /// MXO_RATE_&lt;CATEGORY&gt;=&lt;per second&gt;,&lt;burst&gt; (e.g. MXO_RATE_CHAT=2,10), MXO_RATE_KICK_DROPS (default
        /// 60, 0 never kicks) and MXO_RATE_KICK_SECONDS (default 60).
        /// </summary>
        public static RpcRateLimits FromEnvironment(Func<string, string> env = null)
        {
            env ??= Environment.GetEnvironmentVariable;
            string modeText = (env("MXO_RATE_LIMITS") ?? "").Trim().ToLowerInvariant();
            Mode mode;
            if (modeText == "1" || modeText == "on" || modeText == "true" || modeText == "yes") mode = Mode.On;
            else if (modeText == "log") mode = Mode.Log;
            else if (modeText == "0" || modeText == "off" || modeText == "false" || modeText == "no") mode = Mode.Off;
            else mode = DeploymentEnvironment.IsProductionValue(env(DeploymentEnvironment.Variable)) ? Mode.On : Mode.Off;
            var limits = new Dictionary<Category, Limit>();
            foreach (KeyValuePair<Category, Limit> pair in Defaults)
            {
                string text = env("MXO_RATE_" + pair.Key.ToString().ToUpperInvariant());
                limits[pair.Key] = TryParseLimit(text, out Limit parsed) ? parsed : pair.Value;
            }
            int kick = int.TryParse(env("MXO_RATE_KICK_DROPS"), NumberStyles.Integer, CultureInfo.InvariantCulture, out int k) && k >= 0 ? k : 60;
            double window = double.TryParse(env("MXO_RATE_KICK_SECONDS"), NumberStyles.Float, CultureInfo.InvariantCulture, out double w) && w > 0 ? w : 60;
            return new RpcRateLimits(mode, limits, kick, window);
        }

        public static bool TryParseLimit(string text, out Limit limit)
        {
            limit = default;
            if (string.IsNullOrWhiteSpace(text)) return false;
            string[] parts = text.Split(',');
            if (parts.Length != 2 ||
                !double.TryParse(parts[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out double rate) ||
                !double.TryParse(parts[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out double burst) ||
                rate <= 0 || burst < 1)
                return false;
            limit = new Limit(rate, burst);
            return true;
        }

        public enum Verdict { Allow, Drop, Kick }

        /// <summary>One connection's buckets and recent drops. Not thread-safe: a connection's RPCs run one at a time.</summary>
        public sealed class State
        {
            internal readonly Dictionary<Category, (double Tokens, double At)> Buckets = new Dictionary<Category, (double, double)>();
            internal readonly Queue<double> Drops = new Queue<double>();
            internal double LastLog = double.NegativeInfinity;
            internal int UnloggedDrops;
            public int TotalDrops { get; internal set; }
            public bool Kicked { get; internal set; }
        }

        /// <summary>
        /// Charges one RPC of <paramref name="header"/> at <paramref name="now"/> seconds (monotonic). Allow, Drop, or
        /// Kick (this drop crossed the kick threshold; later calls return Drop). Off allows everything; Log counts and
        /// reports but always allows.
        /// </summary>
        public Verdict Check(State state, int header, double now, out Category category, out string report)
        {
            report = null;
            category = default;
            if (Enforcement == Mode.Off) return Verdict.Allow;
            Category? found = CategoryOf(header);
            if (found == null) return Verdict.Allow;
            category = found.Value;
            Limit limit = Limits[category];
            double tokens = limit.Burst;
            if (state.Buckets.TryGetValue(category, out (double Tokens, double At) bucket))
                tokens = Math.Min(limit.Burst, bucket.Tokens + Math.Max(0, now - bucket.At) * limit.PerSecond);
            if (tokens >= 1)
            {
                state.Buckets[category] = (tokens - 1, now);
                return Verdict.Allow;
            }
            state.Buckets[category] = (tokens, now);

            state.TotalDrops++;
            state.UnloggedDrops++;
            state.Drops.Enqueue(now);
            while (state.Drops.Count > 0 && now - state.Drops.Peek() > KickWindowSeconds) state.Drops.Dequeue();
            if (now - state.LastLog >= 10)
            {
                report = "over the " + category.ToString().ToLowerInvariant() + " limit (" + limit + "): " +
                         (Enforcement == Mode.On ? "dropped " : "would drop ") + state.UnloggedDrops +
                         (state.UnloggedDrops == 1 ? " RPC" : " RPCs") + " (header " + header.ToString("x", CultureInfo.InvariantCulture) + ")";
                state.LastLog = now;
                state.UnloggedDrops = 0;
            }
            if (Enforcement == Mode.Log) return Verdict.Allow;
            if (!state.Kicked && KickDrops > 0 && state.Drops.Count >= KickDrops)
            {
                state.Kicked = true;
                return Verdict.Kick;
            }
            return Verdict.Drop;
        }

        // ---- the server's instance ----

        private static RpcRateLimits current;
        private static readonly ConditionalWeakTable<WorldClient, State> States = new ConditionalWeakTable<WorldClient, State>();
        private static readonly Stopwatch Clock = Stopwatch.StartNew();

        public static RpcRateLimits Current
        {
            get
            {
                RpcRateLimits value = current;
                if (value != null) return value;
                value = FromEnvironment();
                current = value;
                if (value.Enforcement != Mode.Off)
                {
                    var parts = new List<string>();
                    foreach (KeyValuePair<Category, Limit> pair in value.Limits) parts.Add(pair.Key.ToString().ToLowerInvariant() + " " + pair.Value);
                    Output.WriteLine("[RATE] RPC rate limits " + (value.Enforcement == Mode.On ? "on" : "log-only") + ": " +
                                     string.Join("; ", parts) + "; kick after " +
                                     (value.KickDrops == 0 ? "never" : value.KickDrops + " drops in " + value.KickWindowSeconds + " s"));
                }
                return value;
            }
            internal set => current = value;
        }

        internal static Action<WorldClient, string> Kicker = (client, notice) => ModerationCommands.Disconnect(client, notice);

        public const string KickNotice = "You have been disconnected for flooding the server.";

        /// <summary>RpcManager's gate: true when the RPC should be handled.</summary>
        public static bool Admit(WorldClient client, int header)
        {
            RpcRateLimits limits = Current;
            if (limits.Enforcement == Mode.Off || client == null || client.IsBot) return true;
            State state = States.GetValue(client, _ => new State());
            Verdict verdict = limits.Check(state, header, Clock.Elapsed.TotalSeconds, out Category category, out string report);
            if (report != null || verdict == Verdict.Kick)
            {
                string who;
                try { who = SocialHandler.HandleOf(client) + " (char " + client.playerData?.getCharID() + ")"; }
                catch { who = "a client"; }
                if (report != null) Output.WriteLine("[RATE] " + who + " " + report);
                if (verdict == Verdict.Kick)
                    Output.WriteLine("[RATE] " + who + " kicked: " + state.Drops.Count + " dropped RPCs in " + limits.KickWindowSeconds + " s");
            }
            if (verdict == Verdict.Kick) Kicker(client, KickNotice);
            return verdict == Verdict.Allow;
        }
    }
}
