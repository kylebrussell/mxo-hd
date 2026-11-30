using System;

namespace hds
{
    /// <summary>
    /// Stock 7.6005 consumer of Damage Against Vulnerability 212 (docs/ABILITY-PUNISHING-BLOWS.md). The only shipped
    /// reader, interlock/combat_resolution.calcDamageForLoser, adds 0.15 plus stat212/100 to the damage multiplier only
    /// when the loser's exploited-vulnerability count is positive. That count is set only by generateExploits, and
    /// neither generateExploitsForPlayers nor generateVulnerabilities has a caller in any shipped script; both are also
    /// gated by consolevar.CombatTacticVulner. No 7.6005 damage path therefore applies the bonus. Each damage path keeps
    /// this hook so the evidence log records stat 212 next to the unchanged result.
    /// </summary>
    public static class PunishingBlows
    {
        /// <summary>No shipped caller creates an exploited vulnerability, so the server never counts one.</summary>
        internal const int ExploitedVulnerabilities = 0;

        /// <summary>calcDamageForLoser's multiplier: +15% plus the winner's stat 212 percent once a vulnerability is
        /// exploited; otherwise the damage is unchanged. Saturated to the packet range.</summary>
        internal static ushort Amount(int damage, int percent, int exploited) => (ushort)Math.Clamp(
            (long)Math.Max(0, damage) * (100L + (exploited > 0 ? 15 + percent : 0)) / 100, 0, ushort.MaxValue);

        private static ushort Resolve(WorldClient source, string name, int damage)
        {
            ushort result = Amount(damage, 0, ExploitedVulnerabilities);
            int percent = source?.playerData != null ? AbilityStats.Player(source, 212) : 0;
            if (percent > 0 || Environment.GetEnvironmentVariable("MXO_PUNISHING_BLOWS_QA") == "1")
                Output.WriteDebugLog($"[PUNISHING-BLOWS STOCK] {TimedEffects.PlayerName(source)} -> {name} raw{damage} stat{percent} exploited{ExploitedVulnerabilities} final{result}");
            return result;
        }

        public static ushort Player(WorldClient source, WorldClient target, int damage) =>
            source?.playerData == null || target?.playerData == null ? Amount(damage, 0, 0)
                : Resolve(source, TimedEffects.PlayerName(target), damage);

        public static ushort Npc(WorldClient source, Mob target, int damage) =>
            source?.playerData == null || target == null ? Amount(damage, 0, 0) : Resolve(source, target.getName(), damage);
    }
}
