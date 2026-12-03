using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using hds.accounts;
using hds.shared;

namespace hds
{
    /// <summary>
    /// GM moderation chat commands (docs/GM-COMMANDS.md, "Moderation"): kick, ban/unban, mute/unmute, announcements and
    /// maintenance notices. <see cref="CommandGate"/> has already checked the caller's level; a GM may only act on an
    /// account below their own level. Every action is written to moderation_log and the server log.
    /// </summary>
    public static class ModerationCommands
    {
        /// <summary>Longest timed ban or mute: ten years. Longer bans are "perm".</summary>
        public static readonly TimeSpan MaxDuration = TimeSpan.FromDays(3650);

        /// <summary>Seams for tests: the account store and the online sessions.</summary>
        internal static Func<IModerationStore> StoreFactory = () => new SqlModerationStore(AccountStore.FromConfig());
        internal static Func<IReadOnlyList<WorldClient>> OnlineClients = DefaultOnlineClients;
        internal static Action<WorldClient, string> Disconnector = Disconnect;

        public interface IModerationStore
        {
            CharacterAccount FindAccountByHandle(string handle);
            IReadOnlyList<uint> CharacterIdsOf(uint userId);
            void SetBan(uint userId, DateTime? untilUtc, string reason);
            bool ClearBan(uint userId);
            void SetMute(uint userId, DateTime? untilUtc);
            void Log(uint gmChar, string gmName, string action, uint? targetUser, string target, DateTime? untilUtc, string reason);
        }

        private sealed class SqlModerationStore : IModerationStore
        {
            private readonly AccountStore store;
            public SqlModerationStore(AccountStore store) { this.store = store; }
            public CharacterAccount FindAccountByHandle(string handle) => store.FindAccountByHandle(handle);
            public IReadOnlyList<uint> CharacterIdsOf(uint userId) => store.CharacterIdsOf(userId);
            public void SetBan(uint userId, DateTime? untilUtc, string reason) => store.SetBan(userId, untilUtc, reason);
            public bool ClearBan(uint userId) => store.ClearBan(userId);
            public void SetMute(uint userId, DateTime? untilUtc) => store.SetMute(userId, untilUtc);
            public void Log(uint gmChar, string gmName, string action, uint? targetUser, string target, DateTime? untilUtc, string reason) =>
                store.LogModeration(gmChar, gmName, action, targetUser, target, untilUtc, reason);
        }

        /// <summary>
        /// "30m", "2h", "7d", "1w", "90s" or a bare number of minutes. "perm"/"permanent" gives true with a null duration
        /// (only when <paramref name="allowPermanent"/>). Zero, negative and over <see cref="MaxDuration"/> are refused.
        /// </summary>
        public static bool TryParseDuration(string text, bool allowPermanent, out TimeSpan? duration)
        {
            duration = null;
            if (string.IsNullOrWhiteSpace(text)) return false;
            string t = text.Trim().ToLowerInvariant();
            if (t == "perm" || t == "permanent" || t == "forever") return allowPermanent;
            char unit = char.IsLetter(t[t.Length - 1]) ? t[t.Length - 1] : 'm';
            string number = char.IsLetter(t[t.Length - 1]) ? t.Substring(0, t.Length - 1) : t;
            if (!double.TryParse(number, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out double value) ||
                double.IsNaN(value) || value <= 0) return false;
            double seconds;
            switch (unit)
            {
                case 's': seconds = value; break;
                case 'm': seconds = value * 60; break;
                case 'h': seconds = value * 3600; break;
                case 'd': seconds = value * 86400; break;
                case 'w': seconds = value * 7 * 86400; break;
                default: return false;
            }
            if (seconds < 1 || seconds > MaxDuration.TotalSeconds) return false;
            duration = TimeSpan.FromSeconds(Math.Round(seconds));
            return true;
        }

        /// <summary>"permanently", "for 45 minutes", "for 2 hours", "for 3 days".</summary>
        public static string Describe(TimeSpan? duration)
        {
            if (!duration.HasValue) return "permanently";
            TimeSpan d = duration.Value;
            if (d.TotalDays >= 1 && d.TotalHours % 24 == 0) return "for " + Plural((int)d.TotalDays, "day");
            if (d.TotalHours >= 1 && d.TotalMinutes % 60 == 0) return "for " + Plural((int)d.TotalHours, "hour");
            if (d.TotalMinutes >= 1 && d.TotalSeconds % 60 == 0) return "for " + Plural((int)d.TotalMinutes, "minute");
            return "for " + Plural((int)d.TotalSeconds, "second");
        }

        private static string Plural(int n, string unit) => n + " " + unit + (n == 1 ? "" : "s");

        /// <summary>A GM may act only on an account below their own level (so moderators can't kick admins).</summary>
        public static bool MayActOn(int actorLevel, int targetLevel) => actorLevel > targetLevel;

        public static readonly string[] Commands = { "?kick", "?ban", "?unban", "?mute", "?unmute", "?announce", "?maintenance", "?modhelp" };

        /// <summary>Runs a moderation command; false when <paramref name="words"/> isn't one.</summary>
        public static bool Handle(WorldClient gm, string[] words)
        {
            if (gm?.playerData == null || words == null || words.Length == 0) return false;
            string command = words[0].ToLowerInvariant();
            if (!Commands.Contains(command)) return false;
            string reply;
            try
            {
                reply = Run(gm, command, words.Skip(1).ToArray(), DateTime.UtcNow);
            }
            catch (Exception e)
            {
                Output.WriteLine("[MOD] " + command + " failed: " + e.GetType().Name + ": " + e.Message);
                reply = command + " failed (" + e.GetType().Name + ").";
            }
            if (reply != null) Tell(gm, reply);
            return true;
        }

        private static void Tell(WorldClient client, string text)
        {
            new ServerPackets().sendSystemChatMessage(client, text, "BROADCAST");
        }

        private static string Reason(string[] args, int from) =>
            args.Length > from ? string.Join(" ", args.Skip(from)).Trim() : "";

        internal static string Run(WorldClient gm, string command, string[] args, DateTime nowUtc) =>
            Run(GmAccess.LevelOf(gm), GmAccess.NameOf(gm), gm.playerData.getCharID(), command, args, nowUtc);

        /// <summary>The host at the server console (stdin): above every account level; logged as "console", char 0.</summary>
        public const int ConsoleLevel = GmLevel.Admin + 1;

        public const string ConsoleHelp =
            "Moderation: kick <handle> [reason]; ban <handle> <30m|2h|7d|perm> [reason]; unban <handle>; " +
            "mute <handle> <30m|2h|1d> [reason]; unmute <handle>; announce <text>; maintenance <minutes> [text].";

        /// <summary>
        /// A moderation command typed on the server console (ServerLifecycle): the same commands without the "?",
        /// run as the host. Null when the line isn't one.
        /// </summary>
        public static string RunConsole(string[] words)
        {
            if (words == null || words.Length == 0) return null;
            string command = "?" + words[0].ToLowerInvariant();
            if (command == "?modhelp" || !Commands.Contains(command)) return null;
            try
            {
                return Run(ConsoleLevel, "console", 0, command, words.Skip(1).ToArray(), DateTime.UtcNow) ?? "Done.";
            }
            catch (Exception e)
            {
                Output.WriteLine("[MOD] console " + command + " failed: " + e.GetType().Name + ": " + e.Message);
                return command.Substring(1) + " failed (" + e.GetType().Name + ").";
            }
        }

        internal static string Run(int level, string gmName, uint gmChar, string command, string[] args, DateTime nowUtc)
        {
            switch (command)
            {
                case "?modhelp":
                    return "Moderation: ?kick <handle> [reason]; ?mute <handle> <30m|2h|1d> [reason]; ?unmute <handle>; ?announce <text>" +
                           (level >= GmLevel.GameMaster ? "; ?ban <handle> <30m|2h|7d|perm> [reason]; ?unban <handle>; ?maintenance <minutes> [text]" : "") + ".";

                case "?announce":
                {
                    string text = Reason(args, 0);
                    if (text.Length == 0) return "Usage: ?announce <text>";
                    // Logged first, so the record exists before anyone sees the line.
                    StoreFactory().Log(gmChar, gmName, "announce", null, null, null, text);
                    int reached = Broadcast(text, modal: false);
                    Output.WriteLine("[MOD] " + gmName + " (char " + gmChar + ") announced to " + reached + " players: " + text);
                    return null; // the GM receives the broadcast like everyone else
                }

                case "?maintenance":
                {
                    if (args.Length < 1 || !int.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out int minutes) || minutes < 0 || minutes > 1440)
                        return "Usage: ?maintenance <minutes 0-1440> [text]";
                    string extra = Reason(args, 1);
                    string text = MaintenanceText(minutes, extra);
                    StoreFactory().Log(gmChar, gmName, "maintenance", null, null, nowUtc.AddMinutes(minutes), text);
                    Broadcast(text, modal: true);
                    Output.WriteLine("[MOD] " + gmName + " (char " + gmChar + ") maintenance notice: " + text);
                    return null;
                }
            }

            if (args.Length < 1) return "Usage: " + command + " <handle> ...";
            IModerationStore store = StoreFactory();
            CharacterAccount target = store.FindAccountByHandle(args[0]);
            if (target == null) return "No character named " + args[0] + ".";
            int targetLevel = GmAccess.Combine(target.GmLevel, target.CharId, Environment.GetEnvironmentVariable("MXO_GM_CHARACTER_IDS"));
            if (!MayActOn(level, targetLevel)) return "You can't use " + command + " on " + args[0] + " (GM level " + targetLevel + ").";
            string handle = string.IsNullOrEmpty(target.Handle) ? args[0] : target.Handle;
            List<WorldClient> online = OnlineOf(store, target.UserId);

            switch (command)
            {
                case "?kick":
                {
                    string reason = Reason(args, 1);
                    if (online.Count == 0) return handle + " isn't online.";
                    store.Log(gmChar, gmName, "kick", target.UserId, handle, null, reason);
                    foreach (WorldClient c in online) Disconnector(c, "You have been disconnected by a GM." + (reason.Length > 0 ? " Reason: " + reason : ""));
                    Output.WriteLine("[MOD] " + gmName + " (char " + gmChar + ") kicked " + handle + " (account " + target.UserId + ")" + (reason.Length > 0 ? ": " + reason : ""));
                    return "Kicked " + handle + ".";
                }

                case "?ban":
                {
                    if (args.Length < 2 || !TryParseDuration(args[1], allowPermanent: true, out TimeSpan? duration))
                        return "Usage: ?ban <handle> <30m|2h|7d|perm> [reason]";
                    string reason = Reason(args, 2);
                    DateTime? until = duration.HasValue ? TruncateToSecond(nowUtc + duration.Value) : (DateTime?)null;
                    store.SetBan(target.UserId, until, reason);
                    store.Log(gmChar, gmName, "ban", target.UserId, handle, until, reason);
                    foreach (WorldClient c in online)
                        Disconnector(c, "Your account has been suspended " + Describe(duration) + "." + (reason.Length > 0 ? " Reason: " + reason : ""));
                    Output.WriteLine("[MOD] " + gmName + " (char " + gmChar + ") banned " + handle + " (account " + target.UserId + ") " + Describe(duration) +
                                     (reason.Length > 0 ? ": " + reason : ""));
                    return "Banned " + handle + " " + Describe(duration) + (online.Count > 0 ? " and disconnected them." : ".");
                }

                case "?unban":
                {
                    bool lifted = store.ClearBan(target.UserId);
                    store.Log(gmChar, gmName, "unban", target.UserId, handle, null, null);
                    Output.WriteLine("[MOD] " + gmName + " (char " + gmChar + ") unbanned " + handle + " (account " + target.UserId + ")");
                    return lifted ? "Unbanned " + handle + "." : handle + " wasn't banned.";
                }

                case "?mute":
                {
                    if (args.Length < 2 || !TryParseDuration(args[1], allowPermanent: false, out TimeSpan? duration))
                        return "Usage: ?mute <handle> <30m|2h|1d> [reason]";
                    string reason = Reason(args, 2);
                    DateTime until = TruncateToSecond(nowUtc + duration.Value);
                    store.SetMute(target.UserId, until);
                    store.Log(gmChar, gmName, "mute", target.UserId, handle, until, reason);
                    foreach (WorldClient c in online)
                    {
                        GmAccess.SetMuted(c, until);
                        Tell(c, "You have been muted " + Describe(duration) + " by a GM." + (reason.Length > 0 ? " Reason: " + reason : ""));
                    }
                    Output.WriteLine("[MOD] " + gmName + " (char " + gmChar + ") muted " + handle + " (account " + target.UserId + ") " + Describe(duration) +
                                     (reason.Length > 0 ? ": " + reason : ""));
                    return "Muted " + handle + " " + Describe(duration) + ".";
                }

                case "?unmute":
                {
                    store.SetMute(target.UserId, null);
                    store.Log(gmChar, gmName, "unmute", target.UserId, handle, null, null);
                    foreach (WorldClient c in online)
                    {
                        GmAccess.SetMuted(c, null);
                        Tell(c, "You are no longer muted.");
                    }
                    Output.WriteLine("[MOD] " + gmName + " (char " + gmChar + ") unmuted " + handle + " (account " + target.UserId + ")");
                    return "Unmuted " + handle + ".";
                }
            }
            return null;
        }

        public static string MaintenanceText(int minutes, string extra) =>
            (minutes == 0 ? "The server is going down for maintenance now." :
                "The server will go down for maintenance in " + Plural(minutes, "minute") + ".") +
            (string.IsNullOrEmpty(extra) ? "" : " " + extra);

        private static DateTime TruncateToSecond(DateTime t) =>
            new DateTime(t.Ticks - t.Ticks % TimeSpan.TicksPerSecond, DateTimeKind.Utc);

        /// <summary>Chat from a muted account is dropped, and the speaker told for how long (ChatHandler).</summary>
        public static bool RefuseMutedChat(WorldClient sender)
        {
            DateTime now = DateTime.UtcNow;
            DateTime? until = GmAccess.MutedUntil(sender, now);
            if (!until.HasValue) return false;
            int minutes = (int)Math.Ceiling((until.Value - now).TotalMinutes);
            Tell(sender, "You are muted for another " + Plural(Math.Max(1, minutes), "minute") + ".");
            return true;
        }

        private static List<WorldClient> OnlineOf(IModerationStore store, uint userId)
        {
            var ids = new HashSet<uint>(store.CharacterIdsOf(userId));
            return OnlineClients().Where(c => c?.playerData != null && !c.IsBot && ids.Contains(c.playerData.getCharID())).ToList();
        }

        private static IReadOnlyList<WorldClient> DefaultOnlineClients()
        {
            List<WorldClient> snapshot = WorldServer.RentClientSnapshot();
            try
            {
                return snapshot.Where(c => c != null && c.Alive).ToList();
            }
            finally
            {
                WorldServer.ReturnClientSnapshot(snapshot);
            }
        }

        private static int Broadcast(string text, bool modal)
        {
            int reached = 0;
            foreach (WorldClient c in OnlineClients())
            {
                if (c?.playerData == null || c.IsBot) continue;
                c.messageQueue.addRpcMessage(ServerPackets.BuildSystemChatMessage(text, "BROADCAST"));
                if (modal) c.messageQueue.addRpcMessage(ServerPackets.BuildSystemChatMessage(text, "MODAL"));
                c.FlushQueue();
                reached++;
            }
            return reached;
        }

        /// <summary>
        /// Ends a player's session now, as a confirmed quit (80 fe 00) does: a notice, trade/aura/drain cleanup, a save,
        /// offline status and the jack-out finish (TeleportHandler.processGameFinish), then the ordinary reap. Runs under
        /// the target's own process lock; if that isn't free in two seconds the session is stopped and the reap cleans up.
        /// </summary>
        public static void Disconnect(WorldClient target, string notice)
        {
            bool ran = target.TryRunExclusive(() =>
            {
                new ServerPackets().sendSystemChatMessage(target, notice, "MODAL");
                TradeHandler.Abort(target, "Trade cancelled: your partner is gone.", "Trade cancelled: you were disconnected.", TradePackets.StatusCancelled);
                AbilityAuras.Clear(target, announce: false);
                AbilityBuffs.CancelDrains(target);
                TeleportHandler.SaveOnQuit(target);
                Store.dbManager.WorldDbHandler.SetOnlineStatus(target.playerData.getCharID(), 0);
                new ServerPackets().sendExitGame(target);
                target.FlushQueue(force: true);
                TeleportHandler.ReleaseAfterQuit(target);
            }, TimeSpan.FromSeconds(2));
            if (!ran) target.Alive = false;
        }
    }
}
