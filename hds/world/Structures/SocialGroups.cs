using System;
using System.Collections.Generic;
using System.Linq;

namespace hds.world.Structures
{
    /// <summary>A live mission team. Teams are not stored in the database; they last while their members are online.</summary>
    public class LiveTeam
    {
        public UInt32 Id;
        public string Name;
        public UInt32 LeaderCharId;
        public byte LootMode = SocialPackets.DefaultLootMode;
        public readonly List<KeyValuePair<UInt32, string>> Members = new List<KeyValuePair<UInt32, string>>();

        public bool HasMember(UInt32 charId) => Members.Any(m => m.Key == charId);
        public List<UInt32> MemberIds() => Members.Select(m => m.Key).ToList();
    }

    /// <summary>An invite the invitee has not answered yet.</summary>
    public class PendingInvite
    {
        public byte GroupType;
        public UInt32 InviterCharId;
        public string InviterHandle;
        public string InviteeHandle;
        /// <summary>Crew or faction name the inviter typed; for a crew that does not exist yet it names the new crew.</summary>
        public string GroupName;
        internal uint InvitingCrewId;
        internal uint InvitedCrewId;
        internal uint InvitingFactionId;
        public DateTime CreatedUtc;

        /// <summary>Sent from the crew creation window (80 84): the inviter hears the outcome as 80 85, not 6f.</summary>
        public bool FromCrewCreation;

        /// <summary>The organisation the creation window picked.</summary>
        public byte Org;
    }

    /// <summary>A player on the "looking for team" list (client 80 91).</summary>
    public class TeamSeeker
    {
        public UInt32 CharId;
        public string Handle;
        public byte Level;
        public byte Org;
        public UInt32 FactionId;
        public UInt32 BestDiscipline;
        public List<UInt32> ExtraDisciplines = new List<UInt32>();
        public List<byte> OrgsToWorkWith = new List<byte>();
    }

    /// <summary>The filters of a team search (client 80 92).</summary>
    public class SeekerSearch
    {
        public byte MinLevel;
        public byte MaxLevel;
        public bool MyFactionOnly;
        public UInt32 FactionId;
        public List<UInt32> Disciplines = new List<UInt32>();
        public List<byte> Orgs = new List<byte>();
    }

    /// <summary>Faction ranks per crew: 1 leads, 5 is the bottom (client.dll offers Promote above rank 1 and Demote
    /// below 5, and only to a captain whose crew ranks higher than the target).</summary>
    public static class FactionRanks
    {
        /// <summary>The stored rank, or for crews from before ranks were kept (0): the faction master's crew leads, the
        /// rest are at the bottom.</summary>
        public static ushort Effective(ushort stored, bool masterCrew)
        {
            if (stored >= SocialPackets.TopFactionRank && stored <= SocialPackets.BottomFactionRank)
            {
                return stored;
            }

            return masterCrew ? SocialPackets.TopFactionRank : SocialPackets.BottomFactionRank;
        }

        /// <summary>0 and the new rank, or one of the client's refusal codes (80 81).</summary>
        public static uint Change(ushort actorRank, ushort targetRank, bool promote, out ushort newRank)
        {
            newRank = targetRank;
            if (actorRank >= targetRank)
            {
                return SocialPackets.FactionPromoterNotHigher;
            }

            int wanted = promote ? targetRank - 1 : targetRank + 1;
            if (wanted < SocialPackets.TopFactionRank || wanted > SocialPackets.BottomFactionRank)
            {
                return SocialPackets.FactionIllegalRanks;
            }

            newRank = (ushort) wanted;
            return SocialPackets.ResultOk;
        }

        /// <summary>
        /// Retail client.dll ViewFactionMore::CountRanks (0x620b1ff0), CanPromote (0x620b2070), and CanDemote
        /// (0x620b2160) enforce the faction rank pyramid: every rank r with crews strictly below it must hold at least
        /// 2^(r - 1) crews. Promote requires counts[targetRank] &gt; 2^(targetRank - 1) OR targetRank == lowestRank;
        /// Demote requires counts[targetRank] &gt; 2^(targetRank - 1) with no lowestRank exemption.
        /// </summary>
        public static uint Change(
            ushort actorRank,
            ushort targetRank,
            bool promote,
            IReadOnlyCollection<ushort> allCrewRanks,
            out ushort newRank)
        {
            uint basic = Change(actorRank, targetRank, promote, out ushort candidate);
            if (basic != SocialPackets.ResultOk)
            {
                newRank = targetRank;
                return basic;
            }

            if (allCrewRanks != null)
            {
                int[] counts = new int[SocialPackets.BottomFactionRank + 1];
                int lowestRank = 0;
                foreach (ushort r in allCrewRanks)
                {
                    int clamped = r < SocialPackets.TopFactionRank
                        ? SocialPackets.TopFactionRank
                        : (r > SocialPackets.BottomFactionRank ? SocialPackets.BottomFactionRank : r);
                    counts[clamped]++;
                    if (clamped > lowestRank)
                    {
                        lowestRank = clamped;
                    }
                }

                int minRequired = 1 << (targetRank - 1);
                bool legal = promote
                    ? (counts[targetRank] > minRequired || targetRank == lowestRank)
                    : (counts[targetRank] > minRequired);
                if (!legal)
                {
                    newRank = targetRank;
                    return SocialPackets.FactionIllegalRanks;
                }
            }

            newRank = candidate;
            return SocialPackets.ResultOk;
        }

        /// <summary>
        /// Retail client.dll ViewFactionMore::BuildContextMenu (0x620b36c0..0x620b370f) offers Remove (73) only when
        /// actorRank == 1 and actorRank &lt; targetRank. The faction leader's own crew can never be ejected (it must
        /// disband the faction instead; otherwise factions.master_player_handle would be permanently orphaned).
        /// </summary>
        public static bool CanEjectCrew(ushort actorRank, ushort targetRank, bool targetLeadsFaction)
        {
            return actorRank == SocialPackets.TopFactionRank
                && !targetLeadsFaction
                && actorRank < targetRank;
        }
    }

    /// <summary>Mission teams and pending invites, shared by all client threads.</summary>
    public class SocialGroups
    {
        public static readonly SocialGroups Instance = new SocialGroups();

        /// <summary>Retail's team ids looked like 0x02000069 / 0x030000b8: a counter in the low bits.</summary>
        private const UInt32 TeamIdBase = 0x02000000;

        /// <summary>An unanswered invite blocks a second one to the same player for this long.</summary>
        public static readonly TimeSpan InviteLifetime = TimeSpan.FromSeconds(60);

        /// <summary>Stock MxO mission team roster limit.</summary>
        public const int MaxTeamMembers = 8;

        /// <summary>Stock MxO crew roster limit (client.dll ViewCrew 0x6208ea3d and world menu 0x62633be3: cmp eax, 0Ch).</summary>
        public const int MaxCrewMembers = 12;

        /// <summary>Minimum standing required with a crew's organization to create or join it (client.dll ViewCrewCreation 0x62090204 / 0x62090535: cmp rep, 10h).</summary>
        public const int MinCrewOrgReputation = 16;

        /// <summary>Valid organization ids selectable in ViewCrewCreation (client.dll 0x62090264..0x62090295: 1..7).</summary>
        public static bool IsValidCrewOrg(byte org) => org >= 1 && org <= 7;

        private readonly object sync = new object();
        private readonly Dictionary<UInt32, LiveTeam> teams = new Dictionary<UInt32, LiveTeam>();
        private readonly Dictionary<string, PendingInvite> invites = new Dictionary<string, PendingInvite>(StringComparer.OrdinalIgnoreCase);
        private UInt32 teamCounter;

        public LiveTeam CreateTeam(UInt32 leaderCharId, string leaderHandle)
        {
            lock (sync)
            {
                teamCounter++;
                LiveTeam team = new LiveTeam
                {
                    Id = TeamIdBase | (teamCounter & 0x00ffffff),
                    Name = leaderHandle + "'s Mission Team",
                    LeaderCharId = leaderCharId
                };
                team.Members.Add(new KeyValuePair<UInt32, string>(leaderCharId, leaderHandle));
                teams[team.Id] = team;
                return team;
            }
        }

        public LiveTeam FindTeam(UInt32 teamId)
        {
            lock (sync)
            {
                LiveTeam team;
                return teams.TryGetValue(teamId, out team) ? team : null;
            }
        }

        public LiveTeam FindTeamOf(UInt32 charId)
        {
            lock (sync)
            {
                return teams.Values.FirstOrDefault(t => t.HasMember(charId));
            }
        }

        public bool ShareTeam(UInt32 first,UInt32 second)
        {
            lock(sync)return first!=0&&second!=0&&teams.Values.Any(t=>t.HasMember(first)&&t.HasMember(second));
        }

        /// <summary>Every member of a live team, snapshotted under the lock; empty when the team is gone.</summary>
        internal UInt32[] TeamMemberIds(UInt32 teamId)
        {
            lock (sync) return teams.TryGetValue(teamId, out LiveTeam team) ? team.Members.Select(member => member.Key).ToArray() : Array.Empty<UInt32>();
        }

        internal UInt32[] TeammatesOfLeader(UInt32 leader)
        {
            lock (sync)
                return teams.Values.FirstOrDefault(team => team.LeaderCharId == leader)?.Members
                    .Where(member => member.Key != leader).Select(member => member.Key).ToArray() ?? Array.Empty<UInt32>();
        }

        /// <summary>Adds the player and returns their place in the member list (0 = leader), or -1 when the team is gone.</summary>
        public int AddTeamMember(UInt32 teamId, UInt32 charId, string handle)
        {
            lock (sync)
            {
                LiveTeam team;
                if (!teams.TryGetValue(teamId, out team))
                {
                    return -1;
                }

                int existing = team.Members.FindIndex(m => m.Key == charId);
                if (existing >= 0)
                {
                    return existing;
                }

                team.Members.Add(new KeyValuePair<UInt32, string>(charId, handle));
                return team.Members.Count - 1;
            }
        }

        /// <summary>Removes the player. A team left with nobody is deleted; if the leader left, the next member leads.
        /// Returns the team as it is afterwards (null when deleted or not found).</summary>
        public LiveTeam RemoveTeamMember(UInt32 teamId, UInt32 charId)
        {
            lock (sync)
            {
                LiveTeam team;
                if (!teams.TryGetValue(teamId, out team))
                {
                    return null;
                }

                team.Members.RemoveAll(m => m.Key == charId);
                if (team.Members.Count == 0)
                {
                    teams.Remove(teamId);
                    return null;
                }

                if (team.LeaderCharId == charId)
                {
                    team.LeaderCharId = team.Members[0].Key;
                }

                return team;
            }
        }

        public LiveTeam DisbandTeam(UInt32 teamId)
        {
            lock (sync)
            {
                LiveTeam team;
                if (teams.TryGetValue(teamId, out team))
                {
                    teams.Remove(teamId);
                }

                return team;
            }
        }

        /// <summary>Makes a member the team's leader; false when they aren't on it.</summary>
        public bool SetLeader(UInt32 teamId, UInt32 charId)
        {
            lock (sync)
            {
                LiveTeam team;
                if (!teams.TryGetValue(teamId, out team) || !team.HasMember(charId))
                {
                    return false;
                }

                team.LeaderCharId = charId;
                return true;
            }
        }

        // ---- looking for team (80 91 / 80 92) ------------------------------------------------------------------

        /// <summary>Stock client.dll "Any" dropdown sentinels (0x620d87ef and 0x620d8821).</summary>
        public const UInt32 AnyDisciplineSentinel = 0x1000;
        public const byte AnyOrgSentinel = 8;

        private readonly Dictionary<UInt32, TeamSeeker> seekers = new Dictionary<UInt32, TeamSeeker>();

        public void AddSeeker(TeamSeeker seeker)
        {
            lock (sync)
            {
                seekers[seeker.CharId] = seeker;
            }
        }

        public bool RemoveSeeker(UInt32 charId)
        {
            lock (sync)
            {
                return seekers.Remove(charId);
            }
        }

        public bool IsSeeking(UInt32 charId)
        {
            lock (sync)
            {
                return seekers.ContainsKey(charId);
            }
        }

        public bool IsOnMultiMemberTeam(UInt32 charId)
        {
            lock (sync)
            {
                return teams.Values.Any(t => t.Members.Count >= 2 && t.HasMember(charId));
            }
        }

        public List<TeamSeeker> SnapshotSeekers()
        {
            lock (sync)
            {
                return seekers.Values.ToList();
            }
        }

        /// <summary>Seekers other than the searcher that pass the filters, by level then handle. A level range of 0..0
        /// takes every level; an empty discipline or organisation list takes all.</summary>
        public List<TeamSeeker> FindSeekers(UInt32 searcherCharId, SeekerSearch search)
        {
            lock (sync)
            {
                return FilterSeekers(seekers.Values, searcherCharId, search);
            }
        }

        /// <summary>Shared filter/sort pipeline for both unit callers and live-refreshed 80 92 queries.</summary>
        public static List<TeamSeeker> FilterSeekers(IEnumerable<TeamSeeker> candidates, UInt32 searcherCharId, SeekerSearch search)
        {
            byte min = search.MinLevel, max = search.MaxLevel;
            if (min > max)
            {
                byte swap = min;
                min = max;
                max = swap;
            }

            List<UInt32> effectiveDisciplines = search.Disciplines == null
                ? new List<UInt32>()
                : search.Disciplines.Where(d => d != 0 && d != AnyDisciplineSentinel).ToList();
            List<byte> effectiveOrgs = search.Orgs == null
                ? new List<byte>()
                : search.Orgs.Where(o => o != AnyOrgSentinel).ToList();

            return candidates.Where(s => s != null &&
                                         s.CharId != searcherCharId &&
                                         (max == 0 || (s.Level >= min && s.Level <= max)) &&
                                         (!search.MyFactionOnly || (search.FactionId != 0 && s.FactionId == search.FactionId)) &&
                                         (effectiveDisciplines.Count == 0 ||
                                          effectiveDisciplines.Contains(s.BestDiscipline) ||
                                          (s.ExtraDisciplines != null && s.ExtraDisciplines.Any(d => effectiveDisciplines.Contains(d)))) &&
                                         (effectiveOrgs.Count == 0 || effectiveOrgs.Contains(s.Org)))
                .OrderBy(s => s.Level).ThenBy(s => s.Handle, StringComparer.OrdinalIgnoreCase).ToList();
        }

        /// <summary>Records an invite; false when the invitee already has an unanswered one (retail: "previous request in progress").</summary>
        public bool AddInvite(PendingInvite invite, DateTime nowUtc)
        {
            lock (sync)
            {
                PendingInvite existing;
                if (invites.TryGetValue(invite.InviteeHandle, out existing) && nowUtc - existing.CreatedUtc < InviteLifetime)
                {
                    return false;
                }

                invite.CreatedUtc = nowUtc;
                invites[invite.InviteeHandle] = invite;
                return true;
            }
        }

        /// <summary>Takes (removes) the invitee's pending invite of this type from this inviter, if it is still valid.</summary>
        public PendingInvite TakeInvite(string inviteeHandle, byte groupType, string inviterHandle, DateTime nowUtc)
        {
            lock (sync)
            {
                PendingInvite invite;
                if (!invites.TryGetValue(inviteeHandle, out invite) || invite.GroupType != groupType ||
                    !string.Equals(invite.InviterHandle, inviterHandle, StringComparison.OrdinalIgnoreCase))
                {
                    return null;
                }

                invites.Remove(inviteeHandle);
                return nowUtc - invite.CreatedUtc < InviteLifetime ? invite : null;
            }
        }

        /// <summary>Removes any pending invites targeting <paramref name="handle"/> or sent by <paramref name="charId"/>
        /// (e.g. on disconnect) so future invites are not wedged until <see cref="InviteLifetime"/> expires.</summary>
        public List<PendingInvite> ClearInvitesFor(string handle, UInt32 charId)
        {
            List<PendingInvite> removed = new List<PendingInvite>();
            lock (sync)
            {
                List<string> keys = new List<string>();
                foreach (KeyValuePair<string, PendingInvite> entry in invites)
                {
                    if ((!string.IsNullOrEmpty(handle) && string.Equals(entry.Key, handle, StringComparison.OrdinalIgnoreCase)) ||
                        (charId != 0 && entry.Value.InviterCharId == charId))
                    {
                        keys.Add(entry.Key);
                        removed.Add(entry.Value);
                    }
                }
                foreach (string key in keys)
                {
                    invites.Remove(key);
                }
            }
            return removed;
        }

        /// <summary>Whether the player currently has an unexpired incoming invite of this group type.</summary>
        public bool HasPendingInvite(string inviteeHandle, byte groupType, DateTime nowUtc)
        {
            if (string.IsNullOrEmpty(inviteeHandle))
            {
                return false;
            }

            lock (sync)
            {
                return invites.TryGetValue(inviteeHandle, out PendingInvite invite) &&
                       invite.GroupType == groupType &&
                       nowUtc - invite.CreatedUtc < InviteLifetime;
            }
        }
    }
}
