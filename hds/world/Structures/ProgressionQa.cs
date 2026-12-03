using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Dev-only progression fixture (MXO_DEV_COMMANDS=1), so each levelling step can be checked natively in a couple of
    /// minutes. Every grant goes through the ordinary paths: <see cref="PlayerRewards.GrantExperience"/> (80 e6, 80 e5,
    /// database, level-ups with their effect, feedback line and advice windows) and <see cref="PlayerRewards.GrantInfo"/>.
    /// It never lowers experience or level, never writes attributes or abilities, and refuses charId 2.
    /// </summary>
    public static class ProgressionQa
    {
        public const string Usage = "?progression status | nearlevel <2-50> | kill [npc level] [rank 1-3] | killshare [npc level] [rank 1-3] | unsync | lock | panel | nearcap | info <amount>";

        /// <summary>
        /// The gain that leaves the character one XP short of <paramref name="target"/>: the next ordinary gain of at least 1
        /// crosses it. Refused when the character is already at or past that point.
        /// </summary>
        public static bool TryNearLevel(long experience, int currentLevel, int target, out uint gain, out string refusal)
        {
            gain = 0;
            refusal = null;
            if (target < 2 || target > PlayerProgression.MaxLevel)
            {
                refusal = "Target level must be 2 to " + PlayerProgression.MaxLevel + ".";
                return false;
            }
            long goal = PlayerProgression.ExperienceForLevel(target) - 1;
            if (currentLevel >= target || experience >= goal)
            {
                refusal = "Already level " + currentLevel + " with " + experience + " XP; nearlevel " + target +
                          " only raises XP (goal " + goal + ").";
                return false;
            }
            gain = (uint)(goal - experience);
            return true;
        }

        /// <summary>One status line: level, XP, the next threshold, attribute points by level, memory, Info.</summary>
        public static string Status(int level, long experience, long info, Dictionary<byte, ushort> attributes)
        {
            string next = level >= PlayerProgression.MaxLevel
                ? "level cap"
                : "level " + (level + 1) + " at " + PlayerProgression.ExperienceForLevel(level + 1) + " (" +
                  (PlayerProgression.ExperienceForLevel(level + 1) - experience) + " to go)";
            string values = string.Join(" ", CharacterAttributes.All.Select(a =>
                Name(a) + " " + CharacterAttributes.ValueOf(attributes, a)));
            return "Level " + level + ", " + experience + " XP, next " + next + ". Attribute points by level " +
                   Math.Max(0, level - 1) + " (" + values + "). Memory " + AbilityMemory.ForLevel(level) + ". Info " + info + ".";
        }

        private static string Name(byte attribute)
        {
            switch (attribute)
            {
                case CharacterAttributes.Focus: return "Focus";
                case CharacterAttributes.Perception: return "Perception";
                case CharacterAttributes.Reason: return "Reason";
                case CharacterAttributes.Belief: return "Belief";
                default: return "Vitality";
            }
        }

        public static bool Dev(WorldClient client, string[] words)
        {
            if (words == null || words.Length == 0 || !words[0].Equals("?progression", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            if (Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS") != "1")
            {
                Notice(client, "?progression is a dev command (start the server with MXO_DEV_COMMANDS=1).");
                return true;
            }
            var data = client.playerData;
            if (!ReferenceEquals(client, Store.currentClient) || data.getCharID() == 2 || client.playerInstance == null ||
                !client.Alive || !data.getOnWorld() || data.worldChangePending || data.isDead || data.DistrictIsLA())
            {
                Notice(client, "?progression needs a living character in the world (never charId 2).");
                return true;
            }

            string verb = words.Length > 1 ? words[1].ToLowerInvariant() : "status";
            int level = client.playerInstance.Level.getValue()[0];
            switch (verb)
            {
                case "status":
                    Notice(client, Status(level, data.getExperience(), data.getInfo(),
                        Store.dbManager.WorldDbHandler.GetCharacterAttributes(data.getCharID())));
                    return true;

                case "nearlevel":
                    if (words.Length != 3 || !int.TryParse(words[2], NumberStyles.None, CultureInfo.InvariantCulture, out int target))
                    {
                        break;
                    }
                    if (!TryNearLevel(data.getExperience(), level, target, out uint gain, out string refusal))
                    {
                        Notice(client, refusal);
                        return true;
                    }
                    Output.WriteDebugLog("[PROGRESSION QA] char=" + data.getCharID() + " nearlevel " + target + " gain " + gain);
                    PlayerRewards.GrantExperience(client, gain);
                    Notice(client, "XP set one short of level " + target + ": " + data.getExperience() + ". Any gain crosses it.");
                    return true;

                case "kill":
                    if (!TryKillArguments(words, level, out int npcLevel, out byte rank))
                    {
                        break;
                    }
                    uint killGain = KillExperience.Bounded(KillExperience.ForKill(npcLevel, level, KillExperience.RankMultiplier(rank)),
                        level, data.getExperience(), data.getCharID());
                    Output.WriteDebugLog("[PROGRESSION QA] char=" + data.getCharID() + " kill npc level " + npcLevel + " rank " + rank + " gain " + killGain);
                    PlayerRewards.GrantExperience(client, killGain);
                    Notice(client, "Kill XP for a level " + npcLevel + " " + RankName(rank) + " at level " + level + ": " + killGain + ".");
                    return true;

                case "killshare":
                    // A kill where this player dealt all the damage, paid through the real team-share path: teammates in
                    // range of this player get their split of the group bonus, exactly as for an open-world NPC here.
                    if (!TryKillArguments(words, level, out int shareLevel, out byte shareRank))
                    {
                        break;
                    }
                    double hx = 0, hy = 0, hz = 0;
                    NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref hx, ref hy, ref hz);
                    var awards = KillShares.Pay(client, new Dictionary<uint, long> { [data.getCharID()] = 1 }, shareLevel,
                        data.getDistrictId(), hx, hy, hz, KillExperience.RankMultiplier(shareRank));
                    Output.WriteDebugLog("[PROGRESSION QA] char=" + data.getCharID() + " killshare npc level " + shareLevel + " paid " + KillShares.Describe(awards));
                    Notice(client, "Kill share for a level " + shareLevel + " " + RankName(shareRank) + ": " + KillShares.Describe(awards) + ".");
                    return true;

                case "unsync":
                    // Forgets the nearest hardline in this district, so the next Synchronize there is a new discovery and pays.
                    if (words.Length != 2) break;
                    double ux = 0, uy = 0, uz = 0;
                    NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref ux, ref uy, ref uz);
                    ushort district = (ushort)data.getDistrictId();
                    ushort nearest = HardlineNetwork.Nearest(district, ux, uz);
                    bool forgot = nearest != 0 && Store.dbManager.WorldDbHandler.RemoveUploadedHardline(data.getCharID(), district, nearest);
                    Notice(client, nearest == 0 ? "No hardline in this district." :
                        "Hardline " + district + "/" + nearest + (forgot ? " forgotten" : " was not discovered") +
                        "; Synchronize there pays " + HardlineDiscovery.For(district, nearest, level) + " XP at level " + level + "." +
                        // The booth offers Synchronize only for a hardline missing from the login list (KnownCache), and that
                        // list holds every hardline unless HardlineUploadRequired is on.
                        (Store.worldConfig.HardlineUploadRequired ? " Relog so the booth offers Synchronize."
                            : " HardlineUploadRequired is off, so the booth will not offer Synchronize."));
                    return true;

                case "lock":
                case "panel":
                    // A locked Wall Safe (1416 in LockedState) or a Security Panel (466) at the player's feet, through the
                    // ?objstate spawner, so Pick Lock or Disable Security Devices runs its rule and pays as in the world.
                    if (words.Length != 2) break;
                    ObjectStates.DevCommand(client, verb == "lock" ? new[] { "?objstate", "1416", "836" } : new[] { "?objstate", "466" });
                    Notice(client, (verb == "lock" ? "Pick Lock (Open Locks loaded, a lockpick carried)" : "Disable (Disable Security Devices loaded, a disable tool carried)") +
                        " pays " + UtilityAbilities.DeviceExperience(level) + " XP at level " + level + ". It is at your feet: step back a couple of metres to see it.");
                    return true;

                case "nearcap":
                    // Raises XP to one short of the largest saved total, so the next gain shows the cap.
                    if (words.Length != 2) break;
                    long room = PlayerRewards.MaxExperienceTotal - 1 - data.getExperience();
                    if (room <= 0)
                    {
                        Notice(client, "XP is already " + data.getExperience() + ".");
                        return true;
                    }
                    PlayerRewards.GrantExperience(client, (uint)room);
                    Notice(client, "XP set one short of the " + PlayerRewards.MaxExperienceTotal + " cap: " + data.getExperience() + ".");
                    return true;

                case "info":
                    if (words.Length != 3 || !uint.TryParse(words[2], NumberStyles.None, CultureInfo.InvariantCulture, out uint amount) ||
                        amount == 0 || amount > int.MaxValue - data.getInfo())
                    {
                        break;
                    }
                    PlayerRewards.GrantInfo(client, amount, ServerPackets.InfoReasonLoad);
                    Notice(client, "Info now " + data.getInfo() + ".");
                    return true;
            }
            Notice(client, "Usage: " + Usage);
            return true;
        }

        /// <summary>[npc level] [rank]: the NPC level defaults to the player's, the wire NPCRank to 3 (weakling).</summary>
        public static bool TryKillArguments(string[] words, int level, out int npcLevel, out byte rank)
        {
            npcLevel = level;
            rank = 3;
            if (words.Length > 4) return false;
            if (words.Length > 2 && (!int.TryParse(words[2], NumberStyles.None, CultureInfo.InvariantCulture, out npcLevel) || npcLevel < 1 || npcLevel > 255))
                return false;
            return words.Length < 4 || byte.TryParse(words[3], NumberStyles.None, CultureInfo.InvariantCulture, out rank) && rank >= 1 && rank <= 3;
        }

        public static string RankName(byte rank) => rank == 1 ? "boss" : rank == 2 ? "tough" : "weakling";

        private static void Notice(WorldClient client, string text)
        {
            new ServerPackets().sendSystemChatMessage(client, text, "BROADCAST");
            client.FlushQueue();
        }
    }
}
