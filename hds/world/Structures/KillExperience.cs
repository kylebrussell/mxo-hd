using System;

namespace hds
{
    /// <summary>
    /// Experience for a kill, by retail's experience.ComputeExperience (research/client-scripts/experience.py):
    /// rank multiplier x 3^((1 + NPC level - player level) / 7) x the player's share of the damage, then
    /// x 5 x (level - 1) (XPConstantMultiplier 5 and XPKnob 1, the client's defaults; level 1 counts as 2).
    ///
    /// The rank multipliers are console variables (WeaklingKillMultiplier, ToughKillMultiplier, BossKillMultiplier) and
    /// aren't in the scripts. Weakling 67 and Tough 135 are inferred from the 15 kill rewards (80 e6 .. 01) in the luizoe
    /// and crashover2k captures, which all fit them exactly after truncation: at level 2, 335, 391, 458 and 536 are 67 x 5
    /// x 3^(0, 1, 2, 3 / 7); 675 and 923 are 135 x 5 x 3^(0, 2 / 7); at level 3, 783, 917 and 1847 are the same at x 10.
    /// That also shows the exponent is not floored: the engine passed the levels as floats.
    /// </summary>
    public static class KillExperience
    {
        public const int WeaklingMultiplier = 67;
        public const int ToughMultiplier = 135;

        /// <summary>
        /// BossKillMultiplier was a console variable and no captured kill of a rank 1 NPC survives. OURS: a boss pays at least
        /// what a tough NPC does, so it takes the tough multiplier rather than an invented larger one.
        /// </summary>
        public const int BossMultiplier = ToughMultiplier;

        /// <summary>
        /// The multiplier for an NPC's wire NPCRank: 1 boss, 2 tough, 3 weakling. Unknown ranks (0, mission NPCs without a
        /// captured spawn) count as weaklings, as ComputeExperience does when NPCRank is None. Captured: Chopper Runners (3)
        /// paid 67-based kills, and a level 1 Chopper Jumper (2) at level 2 is 675, the captured 135 x 5.
        /// </summary>
        public static int RankMultiplier(byte npcRank)
        {
            switch (npcRank)
            {
                case 1: return BossMultiplier;
                case 2: return ToughMultiplier;
                default: return WeaklingMultiplier;
            }
        }

        /// <summary>consolevar.XPConstantMultiplier and XPKnob (client defaults, as in PlayerProgression).</summary>
        public const double XPConstantMultiplier = 5, XPKnob = 1;

        /// <summary>The XP for killing an NPC of this level, truncated as retail's reward was.</summary>
        public static UInt32 ForKill(int npcLevel, int playerLevel, int rankMultiplier = WeaklingMultiplier, double damageShare = 1.0)
        {
            double exponent = (1.0 + npcLevel - playerLevel) / 7.0;
            double experience = rankMultiplier * Math.Pow(3, exponent) * damageShare;
            int level = playerLevel != 1 ? playerLevel - 1 : playerLevel;
            experience = experience + XPKnob * (level * experience * XPConstantMultiplier - experience);
            return (UInt32)Math.Max(0, Math.Min(UInt32.MaxValue, experience));
        }

        /// <summary>
        /// The info on a corpse: rshooks.RunPocketChange, int(level x 5 x randrange(100) x AI_PocketChangeScale). The scale
        /// is a console variable; 1 is inferred from the 99 corpse amounts in the captures' loot windows (81 19; some captures
        /// overlap): all are multiples of 5, 11 are 0, and where the NPC is known they fit 5 x its level times 0..99 (the
        /// Corrupted: every amount a multiple of 260 = 5 x 52, up to 24,700 = 260 x 95; level 1 NPCs: 25 to 445). Retail also gave nothing for kills by a much higher ("grey") player when
        /// GreysGiveNoLoot was set; whether it was is unknown, so that isn't done.
        /// </summary>
        public static UInt32 PocketChange(Random rng, int npcLevel)
        {
            return npcLevel > 0 ? (UInt32)(npcLevel * 5 * rng.Next(100)) : 0;
        }

        /// <summary>experience.ComputeGroupBonus: a team of 2 to 6 gets 1.2, 1.5, 1.6, 1.75 or 2.1 times as much each.</summary>
        public static double GroupBonus(int players)
        {
            switch (players)
            {
                case 2: return 1.2;
                case 3: return 1.5;
                case 4: return 1.6;
                case 5: return 1.75;
                case 6: return 2.1;
                default: return 1.0;
            }
        }
    }
}
