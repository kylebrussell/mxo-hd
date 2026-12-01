using System;
using System.Collections.Generic;
using System.Threading;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Wounded NPCs heal over time, as in retail. research/combat/measure_npc_regen.py reads the checked-in packet dumps
    /// and tracks each NPC view's health record (<c>04 80 80 80 40 &lt;u16&gt;</c>, the record hits use): a damaged NPC
    /// that is still alive sends a rise about once a second, in small steps and never a jump to full, and the updates stop
    /// at full health. The rate is a fraction of MaxHealth, not of level: Zombie Rot (level 52, max 2025) gains +10 a tick
    /// out of a fight and +2 in one, Zombie Lurch (level 52, max 1350) +7 and +1/+2. Ticks keep their own one-second
    /// clock while rounds land. research/combat/npc-regen-rates.json has every type; docs/COMBAT-DEPTH.md the limits.
    ///
    /// <para>Policy where the logs say nothing: pets keep their own regeneration (CoderPets), fixture dummies
    /// (<see cref="Mob.PassiveTarget"/>) keep the health a test gave them, and MXO_NPC_REGEN=0 turns it off.</para>
    /// </summary>
    public static class MobHealthRegen
    {
        public static readonly bool Enabled = Environment.GetEnvironmentVariable("MXO_NPC_REGEN") != "0";

        /// <summary>Retail's own-view cadence for an NPC's rising health: about one record a second.</summary>
        public const double TickSeconds = 1;

        /// <summary>Out of a fight: 0.5% of maximum health a second (Zombie Rot 0.494%, Zombie Lurch 0.519%).</summary>
        public const double FractionPerSecond = 0.005;

        /// <summary>In a fight a fifth of that, 0.1% (Zombie Rot 0.099%, Special Agent 0.102%, Cypherite 0.097%, Zion Sentry 0.099%).</summary>
        public const double FightFactor = 0.2;

        /// <summary>
        /// A hit outside close combat (gunfire, a free cast) keeps the slow rate this long. Retail NPCs hit outside
        /// close combat usually switched to the fast rate 0 to 3 seconds after the last hit.
        /// </summary>
        public const double RecentHitSeconds = 3;

        private sealed class Entry
        {
            public double LastHit;
            public double Updated;
            public double Carry;
            public int Life;
            public int LoggedRate = -1; // 0 in a fight, 1 out of one
        }

        private static readonly object sync = new object();
        private static readonly Dictionary<Mob, Entry> wounded = new Dictionary<Mob, Entry>();
        private static Timer timer;
        private static int tickInFlight;

        /// <summary>Whether this NPC heals here: not pets (their controller does it) and not fixture dummies.</summary>
        internal static bool Applies(Mob mob) => mob != null && mob.pet == null && !mob.PassiveTarget;

        /// <summary>A hit landed on the NPC: it is wounded and in a fight for <see cref="RecentHitSeconds"/>.</summary>
        public static void Hit(Mob mob, double now)
        {
            if (!Enabled || !Track(mob, now)) return;
            EnsureTimer();
        }

        internal static bool Track(Mob mob, double now)
        {
            if (!Applies(mob)) return false;
            lock (sync)
            {
                if (!wounded.TryGetValue(mob, out Entry entry) || entry.Life != mob.DeathGeneration)
                    wounded[mob] = entry = new Entry { Updated = now, Life = mob.DeathGeneration };
                entry.LastHit = now;
            }
            return true;
        }

        /// <summary>
        /// Health after <paramref name="seconds"/> of regeneration, or null when nothing is sent. Fractions of a point
        /// carry over in <paramref name="carry"/>, so a small NPC's +1.3 a second comes out as retail's +1/+2 steps.
        /// </summary>
        public static ushort? Next(ushort current, ushort max, bool inFight, double seconds, ref double carry)
        {
            if (max == 0 || current == 0 || current >= max || !(seconds > 0))
            {
                carry = 0;
                return null;
            }

            double rate = FractionPerSecond * (inFight ? FightFactor : 1);
            carry += max * rate * Math.Min(seconds, 5 * TickSeconds);
            int step = (int)carry;
            if (step <= 0) return null;
            carry -= step;
            return (ushort)Math.Min(max, current + step);
        }

        internal static bool InFight(Mob mob, double lastHit, double now) =>
            mob.CombatantCount > 0 || mob.getCombatTarget() != null || now - lastHit < RecentHitSeconds;

        /// <summary>One pass: every wounded NPC gains its step and everyone with it spawned sees the new health.</summary>
        public static void Tick(double now)
        {
            List<(Mob mob, Entry entry)> due;
            lock (sync)
            {
                if (wounded.Count == 0) return;
                due = new List<(Mob, Entry)>(wounded.Count);
                List<Mob> finished = null;
                foreach (var pair in wounded)
                {
                    Mob mob = pair.Key;
                    if (pair.Value.Life != mob.DeathGeneration || mob.getIsDead() || !mob.getIsSpawned() || !Applies(mob))
                    {
                        (finished ??= new List<Mob>()).Add(mob);
                        continue;
                    }
                    due.Add((mob, pair.Value));
                }
                if (finished != null)
                    foreach (Mob mob in finished) wounded.Remove(mob);
            }

            foreach (var (mob, entry) in due)
            {
                double elapsed = now - entry.Updated;
                entry.Updated = now;
                bool done = !Regenerate(mob, entry, now, elapsed);
                if (done)
                {
                    lock (sync)
                    {
                        if (wounded.TryGetValue(mob, out Entry current) && current == entry && now - entry.LastHit >= RecentHitSeconds)
                            wounded.Remove(mob);
                    }
                }
            }
        }

        /// <summary>False once the NPC is at full health (or can no longer heal).</summary>
        private static bool Regenerate(Mob mob, Entry entry, double now, double elapsed)
        {
            ushort before = mob.getHealthC(), max = mob.getHealthM();
            if (before == 0 || before >= max) return false;
            bool inFight = InFight(mob, entry.LastHit, now);
            ushort? next = Next(before, max, inFight, elapsed, ref entry.Carry);
            if (!next.HasValue) return true;
            byte[] update = mob.Regenerate(before, next.Value);
            if (update == null) return true;
            int rate = inFight ? 0 : 1;
            if (rate != entry.LoggedRate || next.Value >= max)
            {
                entry.LoggedRate = rate;
                Output.WriteDebugLog(FormattableString.Invariant(
                    $"[MOB-REGEN] {mob.getName()} {before}->{next.Value}/{max} {(inFight ? "in a fight" : "out of a fight")}{(next.Value >= max ? " (full)" : "")}"));
            }
            if (TimedEffects.TryGetMobEffects(mob, out var effects) && effects.Effects.HasActiveEffects)
                TimedEffects.HealthChanged(effects, before - next.Value, next.Value < max);
            Store.world?.SendViewUpdateDataToClientsWhoHasMobSpawned(update, mob);
            return next.Value < max;
        }

        /// <summary>
        /// Dev fixture (?combatdepth wound): sets the selected living NPC to <paramref name="percent"/> of its maximum health
        /// as if a hit had just landed, so it heals at the fight rate for <see cref="RecentHitSeconds"/> and then faster.
        /// </summary>
        internal static string Wound(WorldClient caller, int percent)
        {
            if (!Enabled) return "NPC regeneration is off (MXO_NPC_REGEN=0).";
            Mob mob = AbilityTargets.FindMob(caller, caller.playerData.currentSelectedTargetViewId, out _);
            if (mob == null || mob.getIsDead() || !Applies(mob)) return "Select a living ordinary NPC first.";
            ushort max = mob.getHealthM();
            byte[] update = mob.SetLivingHealth((ushort)Math.Max(1, max * percent / 100));
            if (update == null) return "Select a living ordinary NPC first.";
            Store.world?.SendViewUpdateDataToClientsWhoHasMobSpawned(update, mob);
            Hit(mob, TimeUtils.GetSimTimeSeconds());
            string report = FormattableString.Invariant(
                $"Combat depth wound {mob.getName()} HP {mob.getHealthC()}/{max}. Expect +{max * FractionPerSecond * FightFactor:0.#}/s for {RecentHitSeconds:0} s, then +{max * FractionPerSecond:0.#}/s out of a fight.");
            Output.WriteDebugLog("[MOB-REGEN] " + report);
            return report;
        }

        /// <summary>NPCs currently tracked as wounded (tests and diagnostics).</summary>
        internal static int WoundedCount
        {
            get { lock (sync) return wounded.Count; }
        }

        internal static void ResetForTests()
        {
            lock (sync) wounded.Clear();
        }

        private static void EnsureTimer()
        {
            if (Volatile.Read(ref timer) != null) return;
            lock (sync)
            {
                if (timer != null) return;
                timer = new Timer(_ =>
                {
                    if (Interlocked.Exchange(ref tickInFlight, 1) != 0) return;
                    try
                    {
                        Tick(TimeUtils.GetSimTimeSeconds());
                    }
                    catch (Exception ex)
                    {
                        Output.WriteDebugLog("[MOB-REGEN] tick failed: " + ex.Message);
                    }
                    finally
                    {
                        Volatile.Write(ref tickInFlight, 0);
                    }
                }, null, (int)(TickSeconds * 1000), (int)(TickSeconds * 1000));
            }
        }
    }
}
