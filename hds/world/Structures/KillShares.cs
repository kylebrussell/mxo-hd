using System;
using System.Collections.Generic;
using System.Linq;
using hds.shared;
using hds.world.Structures;

namespace hds
{
    /// <summary>
    /// Who earns experience for an open-world NPC kill, and how much. Sourced from research/client-scripts/experience.py:
    /// <c>ComputeExperience(npc, playerLevel, playerDamage, totalDamage)</c> scales the kill by the damage share, and
    /// <c>ComputeGroupBonus(experience, numberPlayers)</c> multiplies by 1.2, 1.5, 1.6, 1.75 or 2.1 for a team of 2 to 6.
    ///
    /// The engine code that called them is not in the scripts, so three choices here are OURS:
    /// a team's damage is pooled into one share; that share's experience, times the group bonus for the teammates who
    /// receive it, is split evenly between them (so the bonus is the team's, not each member's); and a teammate receives
    /// only while alive in the same district within <see cref="ShareRangeMetres"/> of the NPC. Players not on a team keep
    /// their own share. Each recipient's amount uses their own level, as ComputeExperience does.
    /// </summary>
    public static class KillShares
    {
        /// <summary>OURS: how close a teammate who did no damage must be to share the kill.</summary>
        public const double ShareRangeMetres = 100;

        public sealed class Candidate
        {
            public uint CharId;
            public int Level;
            /// <summary>0 when not on a team.</summary>
            public uint TeamId;
            /// <summary>Alive, in the district and in range: may receive a team share without having dealt damage.</summary>
            public bool InRange;
            /// <summary>Total experience before this kill, for <see cref="KillExperience.Bounded(uint, int, long, int)"/>.</summary>
            public long Experience;
        }

        /// <summary>
        /// The experience each player earns. <paramref name="damage"/> is the NPC's ledger (charId to health taken). An empty
        /// ledger (health lowered by something unattributed) gives the killer the whole kill, as before.
        /// </summary>
        public static Dictionary<uint, uint> Plan(IReadOnlyDictionary<uint, long> damage, uint killer, int npcLevel,
            IReadOnlyDictionary<uint, Candidate> candidates, int rankMultiplier = KillExperience.WeaklingMultiplier, int levelCap = 0)
        {
            var awards = new Dictionary<uint, uint>();
            // totalDamage counts everyone who hit it; a contributor who has since logged off forfeits their share.
            double total = damage.Values.Where(d => d > 0).Sum();
            var dealt = damage.Where(d => d.Value > 0 && candidates.ContainsKey(d.Key)).ToDictionary(d => d.Key, d => d.Value);
            if (total <= 0 && candidates.ContainsKey(killer))
            {
                dealt[killer] = 1;
                total = 1;
            }
            if (dealt.Count == 0) return awards;

            foreach (var unit in dealt.GroupBy(d => candidates[d.Key].TeamId == 0 ? (1UL << 32) | d.Key : candidates[d.Key].TeamId))
            {
                double share = unit.Sum(d => d.Value) / total;
                uint team = candidates[unit.First().Key].TeamId;
                var recipients = team == 0
                    ? new List<Candidate> { candidates[unit.First().Key] }
                    : candidates.Values.Where(c => c.TeamId == team && (c.InRange || dealt.ContainsKey(c.CharId)))
                        .OrderBy(c => c.CharId).ToList();
                double each = share * KillExperience.GroupBonus(recipients.Count) / recipients.Count;
                foreach (var recipient in recipients)
                {
                    uint amount = KillExperience.Bounded(KillExperience.ForKill(npcLevel, recipient.Level, rankMultiplier, each),
                        recipient.Level, recipient.Experience, levelCap);
                    if (amount > 0) awards[recipient.CharId] = amount;
                }
            }
            return awards;
        }

        /// <summary>
        /// Pays an open-world kill: drains the NPC's damage ledger, finds the contributors and their in-range teammates, and
        /// grants each their amount through the ordinary gain. Returns the killer's own amount.
        /// </summary>
        public static uint Reward(WorldClient killer, Mob mob)
        {
            var ledger = mob.TakeDamageLedger();
            var awards = Pay(killer, ledger, mob.getLevel(), mob.getDistrict(), mob.getXPos(), mob.getYPos(), mob.getZPos(),
                KillExperience.RankMultiplier(mob.CapturedRank));
            Output.WriteDebugLog("[COMBAT] Kill of " + mob.getName() + " (level " + mob.getLevel() + ", rank " + mob.CapturedRank + ") paid " + Describe(awards) +
                " from damage " + string.Join(", ", ledger.Select(d => d.Key + ":" + d.Value)));
            return awards.TryGetValue(killer.playerData.getCharID(), out uint own) ? own : 0;
        }

        public static string Describe(IReadOnlyDictionary<uint, uint> awards) =>
            awards.Count == 0 ? "nobody" : string.Join(", ", awards.Select(a => a.Key + "=" + a.Value));

        /// <summary>Plans and grants a kill with this ledger, for an NPC of this level at this place.</summary>
        public static Dictionary<uint, uint> Pay(WorldClient killer, IReadOnlyDictionary<uint, long> ledger, int npcLevel,
            uint district, double x, double y, double z, int rankMultiplier = KillExperience.WeaklingMultiplier)
        {
            WorldClient[] online;
            lock (WorldServer.Clients) online = WorldServer.Clients.Values.ToArray();
            var clients = new Dictionary<uint, WorldClient>();
            foreach (var client in online)
            {
                uint id = client?.playerData?.getCharID() ?? 0;
                if (id != 0 && client.playerInstance != null && client.playerData.getOnWorld()) clients[id] = client;
            }
            uint killerId = killer.playerData.getCharID();
            clients[killerId] = killer;

            var candidates = new Dictionary<uint, Candidate>();
            void Add(WorldClient client, bool inRange)
            {
                uint id = client.playerData.getCharID();
                var team = SocialGroups.Instance.FindTeamOf(id);
                byte[] level = client.playerInstance.Level.getValue();
                candidates[id] = new Candidate { CharId = id, Level = level != null && level.Length > 0 ? level[0] : 1, TeamId = team?.Id ?? 0, InRange = inRange,
                    Experience = client.playerData.getExperience() };
            }
            foreach (uint id in ledger.Keys.Append(killerId).Distinct())
                if (clients.TryGetValue(id, out WorldClient contributor)) Add(contributor, true);
            foreach (uint team in candidates.Values.Select(c => c.TeamId).Where(t => t != 0).Distinct().ToList())
                foreach (uint member in SocialGroups.Instance.TeamMemberIds(team))
                    if (!candidates.ContainsKey(member) && clients.TryGetValue(member, out WorldClient mate))
                        Add(mate, InRange(mate, district, x, y, z));

            int levelCap = KillExperience.ConfiguredLevelCap();
            var awards = Plan(ledger, killerId, npcLevel, candidates, rankMultiplier, levelCap);
            if (levelCap > 0)
            {
                var uncapped = Plan(ledger, killerId, npcLevel, candidates, rankMultiplier);
                foreach (var award in uncapped.Where(a => !awards.TryGetValue(a.Key, out uint paid) || paid != a.Value))
                    Output.WriteDebugLog("[COMBAT] Kill XP safeguard (" + KillExperience.LevelCapVariable + "): char " + award.Key +
                        " earned " + award.Value + ", paid " + (awards.TryGetValue(award.Key, out uint held) ? held : 0));
            }
            foreach (var award in awards)
            {
                PlayerRewards.GrantExperience(clients[award.Key], award.Value);
                if (award.Key != killerId) clients[award.Key].FlushQueue();
            }
            return awards;
        }

        private static bool InRange(WorldClient mate, uint district, double x, double y, double z)
        {
            var data = mate.playerData;
            if (!mate.Alive || data.isDead || data.worldChangePending || data.getDistrictId() != district) return false;
            return CombatCalculator.CalculateDistanceMetres(mate.playerInstance.Position.getValue(), x, y, z) <= ShareRangeMetres;
        }
    }
}
