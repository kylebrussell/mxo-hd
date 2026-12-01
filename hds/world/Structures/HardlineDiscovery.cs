using System;
using System.Collections.Generic;

namespace hds
{
    /// <summary>
    /// Experience for synchronizing a hardline the character had not discovered. Retail answered a new Synchronize with
    /// 80 fa (construct, hardline, 01) and, in the same packet, 80 e6 gain / 80 e5 total with reason 0x1b, a reason seen
    /// nowhere else. Captured (docs/PROGRESSION-PARITY.md 1.5): 1/129 at level 2 gave 1,567; 1/49 at level 2 gave 2,432
    /// in two characters' captures; 1/146 at level 2 gave 2,432; 1/152 at level 3 gave 4,358; 1/128 at level 4 gave 6,000.
    /// The default Mara hardline (1/153), registered by the Loading Area tutorial exit, and re-synchronized known hardlines
    /// never paid.
    ///
    /// No script holds the formula. The four level 2 and 3 samples fit experience.ComputeGenericExperience exactly, with a
    /// task level of 19 (49, 146, 152) or 15 (129) and a constant of 202/3 where the kill constant is 67. That fit is the
    /// policy here (OURS): task level 19 except where a capture shows otherwise. It gives 5,857 for 1/128 at level 4,
    /// where retail paid 6,000, and nothing in the evidence explains the level 50 amount (79,416,249 with no 80 e5).
    /// </summary>
    public static class HardlineDiscovery
    {
        public const byte ExpGainHardline = 0x1b;
        public const double Constant = 202.0 / 3.0;
        public const int DefaultTaskLevel = 19;

        /// <summary>Captured task levels that differ from the default, by logical construct and hardline.</summary>
        private static readonly Dictionary<(byte construct, ushort hardline), int> CapturedTaskLevels =
            new Dictionary<(byte, ushort), int> { { (1, 129), 15 } };

        public static int TaskLevel(byte construct, ushort hardline) =>
            CapturedTaskLevels.TryGetValue((construct, hardline), out int level) ? level : DefaultTaskLevel;

        /// <summary>ComputeGenericExperience(level, taskLevel) with <see cref="Constant"/>, XPConstantMultiplier 5, XPKnob 1.</summary>
        public static UInt32 Experience(int playerLevel, int taskLevel)
        {
            playerLevel = Math.Clamp(playerLevel, 1, PlayerProgression.MaxLevel);
            double experience = Constant * Math.Pow(3, (1.0 + taskLevel - playerLevel) / 10.0);
            int level = playerLevel != 1 ? playerLevel - 1 : playerLevel;
            experience = experience + KillExperience.XPKnob * (level * experience * KillExperience.XPConstantMultiplier - experience);
            return (UInt32)Math.Max(0, Math.Min(UInt32.MaxValue, experience));
        }

        /// <summary>The experience for discovering this hardline (internal map id) at this level, or 0 for an unknown map.</summary>
        public static UInt32 For(ushort map, ushort hardline, int playerLevel) =>
            HardlineRegistration.TryLogical(map, out byte construct) ? Experience(playerLevel, TaskLevel(construct, hardline)) : 0;
    }
}
