using System;

namespace hds
{
    // Playtest tuning for unsolicited street fights only. Mission actors, special
    // encounters and retaliation keep their existing rules.
    internal static class StreetEncounters
    {
        internal const int IntroLevel = 6;
        private const int NormalLevel = 10;
        private const double ArrivalRadius = 400;
        private const double HeightTolerance = 150; // match MobMotion.Step

        private static int StepsRemaining(int level) => Math.Clamp(NormalLevel - level, 0, NormalLevel - IntroLevel);

        internal static double Radius(int level)
        {
            double restored = 1 - (double)StepsRemaining(level) / (NormalLevel - IntroLevel);
            return MobAggro.RangeUnits * (1 + 2 * restored) / 3;
        }

        internal static bool CanJoinFight(int level) => level > IntroLevel;

        internal static bool AtHardline(ushort district, double x, double y, double z)
        {
            ushort id = HardlineNetwork.Nearest(district, x, z);
            if (id == 0) return false;
            Hardline booth = HardlineNetwork.Get(district, id);
            if (booth == null || Math.Abs(booth.spotY - y) > HeightTolerance) return false;
            double dx = booth.spotX - x, dz = booth.spotZ - z;
            return dx * dx + dz * dz <= ArrivalRadius * ArrivalRadius;
        }

        // At full range, existing world encounters can path around a corner.
        internal static bool Exposed(Mob mob, int level, double x, double y, double z) =>
            level >= NormalLevel || ((level > IntroLevel || !AtHardline(mob.getDistrict(), x, y, z)) &&
                NavMesh.HasSightPath(mob.getDistrict(), mob.getXPos(), mob.getYPos(), mob.getZPos(), x, y, z));

        // The view loop consumes this once per scan. Missing a scan, changing
        // opponent, or a respawn starts the observation period over.
        internal readonly struct Watch
        {
            private readonly Mob candidate;
            private readonly int life;
            private readonly double since;
            private readonly double lastSeen;

            private Watch(Mob mob, double start, double now)
            {
                candidate = mob;
                life = mob.DeathGeneration;
                since = start;
                lastSeen = now;
            }

            internal bool Ready(Mob mob, int level, double now, out Watch next)
            {
                double start = candidate == mob && life == mob.DeathGeneration && now - lastSeen <= 1.5
                    ? since : now;
                next = new Watch(mob, start, now);
                return now - start >= StepsRemaining(level) * .5;
            }
        }
    }
}
