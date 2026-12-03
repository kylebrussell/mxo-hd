using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using hds.accounts;
using hds.shared;

namespace hds
{
    /// <summary>Account GM levels (users.gm_level). Higher levels include everything below them.</summary>
    public static class GmLevel
    {
        public const int Player = 0;
        /// <summary>Moderation: kick, mute, announcements (docs/GM-COMMANDS.md).</summary>
        public const int Moderator = 1;
        /// <summary>Moves, appearance and character state on oneself; snoop.</summary>
        public const int GameMaster = 2;
        /// <summary>Everything, including world-wide, raw-packet and dev/QA commands.</summary>
        public const int Admin = 3;

        public static string Name(int level) => level switch
        {
            Player => "player",
            Moderator => "moderator",
            GameMaster => "game master",
            _ => level >= Admin ? "admin" : "player",
        };
    }

    /// <summary>
    /// The single gate every <c>?</c> chat command passes before <see cref="ChatCommandsHelper.parseCommand"/> runs it.
    /// Deny by default: a command runs when the account's GM level covers it, or when this is a dev/test server
    /// (not production, not MXO_COMMAND_GATE=strict, and either MXO_DEV_COMMANDS=1 or a disposable mxotest_ database,
    /// the QaLoadout convention). Commands not in the table need <see cref="GmLevel.Admin"/>. docs/GM-COMMANDS.md.
    /// </summary>
    public static class CommandGate
    {
        /// <summary>MXO_COMMAND_GATE=strict applies the production gate on any server (native QA of the gate itself).</summary>
        public const string StrictVariable = "MXO_COMMAND_GATE";

        /// <summary>Commands a stock player may type. Empty: retail had no <c>?</c> commands; /commands are client-side RPCs.</summary>
        private static readonly HashSet<string> PlayerCommands = new HashSet<string>(StringComparer.Ordinal);

        private static readonly HashSet<string> ModeratorCommands = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>Acting on the GM's own character only: position, looks, animations, saves, death, standing.</summary>
        private static readonly HashSet<string> GameMasterCommands = new HashSet<string>(StringComparer.Ordinal)
        {
            "?gotopos", "?rsi", "?updatersi", "?moa", "?playanim", "?playmove", "?playfx", "?save", "?die", "?org", "?rep",
        };

        /// <summary>The level a command needs; anything unlisted (dev, QA, broadcast, raw packets) needs Admin.</summary>
        public static int RequiredLevel(string command)
        {
            string name = (command ?? "").ToLowerInvariant();
            if (PlayerCommands.Contains(name)) return GmLevel.Player;
            if (ModeratorCommands.Contains(name)) return GmLevel.Moderator;
            if (GameMasterCommands.Contains(name)) return GmLevel.GameMaster;
            return GmLevel.Admin;
        }

        /// <summary>True when the gate is the production one: MXO_ENV=production, or MXO_COMMAND_GATE=strict.</summary>
        public static bool IsStrict(bool production, string gateSetting) =>
            production || string.Equals((gateSetting ?? "").Trim(), "strict", StringComparison.OrdinalIgnoreCase);

        /// <summary>A dev/test server, where every command passes the gate (each command keeps its own checks).</summary>
        public static bool IsDevServer(bool strict, string devCommands, string database) =>
            !strict && (devCommands == "1" || QaLoadout.DisposableDatabase(database));

        public static bool Allows(string command, int gmLevel, bool devServer) =>
            devServer || gmLevel >= RequiredLevel(command);

        private static bool CurrentDevServer() => IsDevServer(
            IsStrict(DeploymentEnvironment.IsProduction, Environment.GetEnvironmentVariable(StrictVariable)),
            Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS"), Store.config?.dbParams?.DatabaseName);

        /// <summary>
        /// Whether <paramref name="caller"/> may run <paramref name="command"/>. A refusal tells the player and logs it;
        /// a command allowed by GM level (not by a dev server) is logged with the GM's name.
        /// </summary>
        public static bool Admit(WorldClient caller, string command)
        {
            if (caller?.playerData == null) return false;
            bool devServer = CurrentDevServer();
            if (devServer) return true;
            int level = GmAccess.LevelOf(caller);
            int required = RequiredLevel(command);
            uint charId = caller.playerData.getCharID();
            if (level >= required)
            {
                if (required > GmLevel.Player)
                    Output.WriteLine("[GM] " + GmAccess.NameOf(caller) + " (char " + charId + ", " + GmLevel.Name(level) + ") ran " + command);
                return true;
            }
            Output.WriteDebugLog("[GM] refused " + command + " from char " + charId + " (level " + level + ", needs " + required + ")");
            new ServerPackets().sendSystemChatMessage(caller, "You can't use " + command + ".", "BROADCAST");
            caller.FlushQueue();
            return false;
        }
    }

    /// <summary>A character's GM level: its account's users.gm_level, or GameMaster for MXO_GM_CHARACTER_IDS.</summary>
    public static class GmAccess
    {
        private sealed class Entry
        {
            public int Level;
            public long CheckedAt;
            public uint CharId;
        }

        /// <summary>How long a looked-up level is trusted before the database is asked again.</summary>
        private static readonly long RefreshTicks = TimeSpan.FromSeconds(30).Ticks;
        private static readonly ConditionalWeakTable<WorldClient, Entry> Cache = new ConditionalWeakTable<WorldClient, Entry>();

        public static int Combine(int accountLevel, uint charId, string configuredGmCharacters) =>
            Math.Max(Math.Max(accountLevel, GmLevel.Player),
                ClientActionRequests.TrustedGm(charId, configuredGmCharacters) ? GmLevel.GameMaster : GmLevel.Player);

        public static int LevelOf(WorldClient client)
        {
            if (client?.playerData == null || client.IsBot) return GmLevel.Player;
            uint charId = client.playerData.getCharID();
            if (charId == 0) return GmLevel.Player;
            Entry entry = Cache.GetOrCreateValue(client);
            long now = DateTime.UtcNow.Ticks;
            if (entry.CheckedAt == 0 || entry.CharId != charId || (entry.CheckedAt != long.MaxValue && now - entry.CheckedAt > RefreshTicks))
            {
                entry.Level = Lookup(charId);
                entry.CharId = charId;
                entry.CheckedAt = now;
            }
            return Combine(entry.Level, charId, Environment.GetEnvironmentVariable("MXO_GM_CHARACTER_IDS"));
        }

        /// <summary>Fixes this client's account level without the database (tests; never refreshed).</summary>
        internal static void PinForTesting(WorldClient client, int level)
        {
            Entry entry = Cache.GetOrCreateValue(client);
            entry.Level = level;
            entry.CharId = client.playerData.getCharID();
            entry.CheckedAt = long.MaxValue;
        }

        /// <summary>Forgets a cached level, so the next command reads users.gm_level again.</summary>
        public static void Forget(WorldClient client)
        {
            if (client != null) Cache.Remove(client);
        }

        private static int Lookup(uint charId)
        {
            try
            {
                return AccountStore.FromConfig().GetGmLevelForCharacter(charId);
            }
            catch (Exception e)
            {
                // Fail closed: a failed lookup is a player.
                Output.WriteLine("[GM] gm_level lookup failed for char " + charId + " (" + e.GetType().Name + ")");
                return GmLevel.Player;
            }
        }

        public static string NameOf(WorldClient client)
        {
            try
            {
                return StringUtils.charBytesToString_NZ(client.playerInstance.CharacterName.getValue());
            }
            catch
            {
                return "?";
            }
        }
    }
}
