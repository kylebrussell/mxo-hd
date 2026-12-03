using System;
using hds.shared;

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
        /// OURS, a safeguard and not a retail rule: the most levels one kill may carry a character. ComputeExperience grows
        /// as 3^(gap / 7) with no ceiling, and neither the decompiled scripts (experience.py, rshooks.py, serverrules.py)
        /// nor the captures show one: the only level-gap rule is rshooks' GreysGiveNoLoot for loot, and the 15 captured kill
        /// rewards are all within 3 levels. So a level 10 character landing the last blow on a level 79 boss (135 x 3^10 x
        /// 45 = 358,722,675) would jump to level 50, and a high-level teammate weakening it is a power-levelling service.
        /// With a cap of N, a kill pays at most what takes the character to the start of level + N; ordinary kills are far
        /// below that (at level 20 a boss 20 levels up pays about 350,000 of the roughly 6,000,000 two levels need).
        /// <see cref="LevelCapVariable"/> sets N; 0 or "off" turns it off. It defaults to <see cref="ProductionLevelCap"/>
        /// with MXO_ENV=production and to off otherwise, so dev and QA keep retail's uncapped formula.
        /// </summary>
        public const string LevelCapVariable = "MXO_KILL_XP_LEVEL_CAP";

        /// <summary>The production default for <see cref="LevelCapVariable"/>.</summary>
        public const int ProductionLevelCap = 2;

        /// <summary>The configured cap: <see cref="LevelCapVariable"/>, else the deployment's default.</summary>
        public static int ConfiguredLevelCap() =>
            ParseLevelCap(Environment.GetEnvironmentVariable(LevelCapVariable), DeploymentEnvironment.IsProduction);

        /// <summary>A whole number of levels, 0 / "off" for none; blank or unreadable takes the deployment's default.</summary>
        public static int ParseLevelCap(string value, bool production)
        {
            int fallback = production ? ProductionLevelCap : 0;
            if (string.IsNullOrWhiteSpace(value)) return fallback;
            string trimmed = value.Trim();
            if (string.Equals(trimmed, "off", StringComparison.OrdinalIgnoreCase)) return 0;
            return int.TryParse(trimmed, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture,
                out int levels) ? levels : fallback;
        }

        /// <summary>
        /// A kill's <paramref name="amount"/> for a character at <paramref name="level"/> with <paramref name="experience"/>,
        /// held to what reaches level + <paramref name="levelCap"/> (the level cap at most). Unchanged when the cap is off or
        /// the character is already at the level cap.
        /// </summary>
        public static UInt32 Bounded(UInt32 amount, int level, long experience, int levelCap)
        {
            if (levelCap <= 0 || level >= PlayerProgression.MaxLevel) return amount;
            long ceiling = PlayerProgression.ExperienceForLevel(Math.Min(PlayerProgression.MaxLevel, Math.Max(1, level) + levelCap));
            long room = Math.Max(0, ceiling - Math.Max(0, experience));
            return (UInt32)Math.Min(amount, room);
        }

        /// <summary><see cref="Bounded(uint, int, long, int)"/> with the configured cap, logging when it holds a kill back.</summary>
        public static UInt32 Bounded(UInt32 amount, int level, long experience, uint charId)
        {
            UInt32 held = Bounded(amount, level, experience, ConfiguredLevelCap());
            if (held != amount)
                Output.WriteDebugLog("[COMBAT] Kill XP safeguard (" + LevelCapVariable + "): char " + charId + " at level " + level +
                    " earned " + amount + ", paid " + held);
            return held;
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
