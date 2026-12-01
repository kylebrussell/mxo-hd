using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Data.Common;
using System.IO;
using System.Text;
using hds.databases;
using hds.shared;
using MySqlConnector;

namespace hds
{
    /// <summary>
    /// The ignore list (/ignore, the buddy list's Ignore tab): client 80 e0 adds, 80 e2 removes; the server answers
    /// 80 e1 / 80 e3. No capture has either, so this is client.dll's: 80 e1 is &lt;name offset u16&gt; &lt;status u32&gt;,
    /// and the client (0x62255bb0) adds the name and prints "Ignoring %s." when the status is a success (top bit
    /// set), "Failed to ignore %s." otherwise. The client filters what it ignores itself: it hides chat, refuses to
    /// mail an ignored player, and deletes mail from one (81 fe). The server only keeps the list.
    /// </summary>
    public static class IgnoreListPackets
    {
        public const UInt32 Success = 0x8e000084;                 // LTOBJSRV_SOECHAT_SUCCESS
        public const UInt32 Listed = 0x8e00003d;                  // LTOBJSRV_CONTACT_LIST_SETUP_PLAYER_IGNORED (at login; a guess)
        public const UInt32 NoSuchPlayer = 0x0e000041;            // LTOBJSRV_SOECHAT_DESTAVATARDOESNTEXIST
        public const UInt32 NotIgnored = 0x0e000058;              // LTOBJSRV_SOECHAT_IGNORENOTFOUND
        public const UInt32 Ignoring = 0x0e000054;                // LTOBJSRV_SOECHAT_IGNORING (23rd name: 0x3d + index)
        public const UInt32 SaveFailed = 0x0e000068;              // LTOBJSRV_SOECHAT_SUCCESSBADDATA (success bit clear)

        private static byte[] Record(byte opcode, string name, UInt32 status)
        {
            using (MemoryStream stream = new MemoryStream())
            using (BinaryWriter writer = new BinaryWriter(stream))
            {
                byte[] bytes = Encoding.UTF8.GetBytes(name ?? "");
                writer.Write((byte)0x80);
                writer.Write(opcode);
                writer.Write((UInt16)8);
                writer.Write(status);
                writer.Write((UInt16)(bytes.Length + 1));
                writer.Write(bytes);
                writer.Write((byte)0);
                return stream.ToArray();
            }
        }

        /// <summary><c>80 e1 08 00 &lt;status&gt; &lt;sized name&gt;</c>, laid out like the friend list's 80 d7.</summary>
        public static byte[] BuildAdded(string nameWithPrefix, UInt32 status) => Record(0xe1, nameWithPrefix, status);

        /// <summary><c>80 e3 08 00 &lt;status&gt; &lt;sized name&gt;</c>.</summary>
        public static byte[] BuildRemoved(string nameWithPrefix, UInt32 status) => Record(0xe3, nameWithPrefix, status);

        /// <summary>The name in 80 e0 / 80 e2 (after the two opcode bytes): &lt;offset u16&gt;, the sized name there.</summary>
        public static bool TryParseName(byte[] rpcData, out string name)
        {
            name = null;
            return rpcData != null && rpcData.Length >= 4 &&
                   SocialRequests.TryReadSized(rpcData, (rpcData[0] | (rpcData[1] << 8)) - 2, out name);
        }
    }

    /// <summary>Table <c>ignorelist</c> (made on first use): who ignores which handle.</summary>
    public class IgnoreListDb
    {
        private static readonly object EnsureLock = new object();
        private static bool ensured;

        public const string CreateTable =
            "CREATE TABLE IF NOT EXISTS ignorelist (charId INT UNSIGNED NOT NULL, handle VARCHAR(64) NOT NULL, " +
            "PRIMARY KEY (charId, handle)) ENGINE=InnoDB DEFAULT CHARSET=latin1";

        private static MySqlConnection Open()
        {
            var config = Store.config;
            var conn = new MySqlConnection("Server=" + config.dbParams.Host + ";Port=" + config.dbParams.Port +
                                           ";Database=" + config.dbParams.DatabaseName + ";User ID=" +
                                           config.dbParams.Username + ";Password=" + config.dbParams.Password +
                                           ";Pooling=true;");
            try
            {
                conn.Open();
                EnsureTable(conn);
                return conn;
            }
            catch
            {
                conn.Dispose();
                throw;
            }
        }

        internal static void EnsureTable(MySqlConnection conn)
        {
            lock (EnsureLock)
            {
                if (!ensured)
                {
                    using (var cmd = conn.CreateCommand())
                    {
                        cmd.CommandText = CreateTable;
                        cmd.ExecuteNonQuery();
                    }
                    ensured = true;
                }
            }
        }

        private static MySqlCommand Cmd(MySqlConnection conn, string sql, UInt32 charId, string handle = null)
        {
            var cmd = conn.CreateCommand();
            cmd.CommandText = sql;
            cmd.Parameters.AddWithValue("@c", (long)charId);
            if (handle != null)
            {
                cmd.Parameters.AddWithValue("@h", handle);
            }
            return cmd;
        }

        public virtual List<string> List(UInt32 charId)
        {
            var handles = new List<string>();
            using (var conn = Open())
            using (var cmd = Cmd(conn, "SELECT handle FROM ignorelist WHERE charId = @c ORDER BY handle", charId))
            using (var r = cmd.ExecuteReader())
            {
                while (r.Read())
                {
                    handles.Add(r.GetString(0));
                }
            }
            return handles;
        }

        public virtual void Add(UInt32 charId, string handle)
        {
            using var conn = Open();
            // Adding an existing ignore is idempotent. Every other database error must reach the caller.
            using var cmd = Cmd(conn, "INSERT INTO ignorelist (charId, handle) VALUES (@c, @h) " +
                "ON DUPLICATE KEY UPDATE handle = ignorelist.handle", charId, handle);
            cmd.ExecuteNonQuery();
        }

        public virtual bool Remove(UInt32 charId, string handle)
        {
            using var conn = Open();
            using var cmd = Cmd(conn, "DELETE FROM ignorelist WHERE charId = @c AND handle = @h", charId, handle);
            return cmd.ExecuteNonQuery() > 0;
        }
    }

    /// <summary>
    /// Server-side ignore: the online players' stored lists, kept in memory so delivery never queries the database.
    /// The stock client also hides ignored lines itself. client.dll's chat result table has LTOBJSRV_SOECHAT_IGNORING,
    /// so the original chat service answered a tell to a player who ignored the sender with that code.
    /// </summary>
    public static class IgnoreFilter
    {
        private sealed class Entry
        {
            public WorldClient Owner;
            public bool Evicted;
            public readonly HashSet<string> Handles;

            public Entry(WorldClient owner, HashSet<string> handles)
            {
                Owner = owner;
                Handles = handles;
            }
        }

        private static readonly ConcurrentDictionary<UInt32, Entry> lists = new ConcurrentDictionary<UInt32, Entry>();

        internal static int TrackedCharacterCount => lists.Count;

        internal static void Load(UInt32 charId, IEnumerable<string> handles) => Load(charId, null, handles);

        internal static void Load(WorldClient client, IEnumerable<string> handles)
        {
            if (client?.playerData == null) return;
            Load(client.playerData.getCharID(), client, handles);
        }

        private static void Load(UInt32 charId, WorldClient owner, IEnumerable<string> handles)
        {
            if (handles == null)
            {
                lists.TryRemove(charId, out _);
                return;
            }
            var set = new HashSet<string>(handles, StringComparer.OrdinalIgnoreCase);
            if (set.Count == 0)
            {
                lists.TryRemove(charId, out _);
                return;
            }
            lists[charId] = new Entry(owner, set);
        }

        internal static void RemovePlayer(UInt32 charId) => lists.TryRemove(charId, out _);

        /// <summary>
        /// Evicts a leaving session's ignore list only when no newer WorldClient has already taken ownership of the
        /// same character (prevents late reaping of a prior session from wiping a fast-relogged player's ignores).
        /// </summary>
        internal static void RemovePlayer(WorldClient leaving)
        {
            if (leaving?.playerData == null) return;
            UInt32 charId = leaving.playerData.getCharID();
            if (charId == 0) return;
            if (!lists.TryGetValue(charId, out var entry)) return;
            lock (entry)
            {
                if (entry.Owner != null && !ReferenceEquals(entry.Owner, leaving)) return;
                entry.Evicted = true;
                ((ICollection<KeyValuePair<UInt32, Entry>>)lists).Remove(new KeyValuePair<UInt32, Entry>(charId, entry));
            }
        }

        internal static void Add(UInt32 charId, string handle) => Add(charId, null, handle);

        internal static void Add(WorldClient client, string handle)
        {
            if (client?.playerData == null) return;
            Add(client.playerData.getCharID(), client, handle);
        }

        private static void Add(UInt32 charId, WorldClient owner, string handle)
        {
            while (true)
            {
                var entry = lists.GetOrAdd(charId, _ => new Entry(owner, new HashSet<string>(StringComparer.OrdinalIgnoreCase)));
                lock (entry)
                {
                    if (entry.Evicted) continue;
                    if (owner != null) entry.Owner = owner;
                    entry.Handles.Add(handle);
                    return;
                }
            }
        }

        internal static void Remove(UInt32 charId, string handle)
        {
            if (!lists.TryGetValue(charId, out var entry)) return;
            lock (entry) entry.Handles.Remove(handle);
        }

        internal static string FindStored(UInt32 charId, string handle)
        {
            if (string.IsNullOrEmpty(handle) || !lists.TryGetValue(charId, out var entry)) return null;
            lock (entry)
            {
                return entry.Handles.TryGetValue(handle, out string stored) ? stored : null;
            }
        }

        /// <summary>Whether the receiver ignores the sender's handle.</summary>
        public static bool Ignores(WorldClient receiver, string senderHandle)
        {
            if (receiver?.playerData == null || string.IsNullOrEmpty(senderHandle) ||
                !lists.TryGetValue(receiver.playerData.getCharID(), out var entry)) return false;
            lock (entry) return entry.Handles.Contains(senderHandle);
        }

        public static bool Ignores(WorldClient receiver, WorldClient sender) =>
            sender != null && Ignores(receiver, SocialHandler.HandleOf(sender));
    }

    public class IgnoreListHandler
    {
        internal static IgnoreListDb Db = new IgnoreListDb();

        /// <summary>Resolves an active (non-deleted) handle to its spelling in the database, or null when nobody has it.</summary>
        internal static Func<string, string> CanonicalHandle = handle =>
        {
            var info = Store.dbManager.WorldDbHandler.GetCharInfoByHandle(handle);
            return info != null && info.Count > 0 ? info["handle"] as string : null;
        };

        private static string Prefix => ChatAddress.Prefix;

        /// <summary>Client 80 e0: ignore a player.</summary>
        public static void ProcessAdd(WorldClient client, byte[] rpcData)
        {
            if (client?.playerData == null || client.playerData.worldChangePending || client.playerData.waitForRPCShutDown ||
                !IgnoreListPackets.TryParseName(rpcData, out string name))
            {
                return;
            }
            uint character = client.playerData.getCharID();
            string known;
            try
            {
                string handle = BuddylistHandler.ExtractHandle(name);
                known = handle.Length > 0 ? CanonicalHandle(handle) : null;
                if (known != null && string.Equals(known, SocialHandler.HandleOf(client), StringComparison.OrdinalIgnoreCase))
                {
                    SocialHandler.Send(client, IgnoreListPackets.BuildAdded(name, IgnoreListPackets.NoSuchPlayer));
                    return;
                }
                if (known != null) Db.Add(character, known);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[IGNORE] Add could not be saved char={character}: {error.Message}");
                SocialHandler.Send(client, IgnoreListPackets.BuildAdded(name, IgnoreListPackets.SaveFailed));
                return;
            }
            if (known == null)
            {
                SocialHandler.Send(client, IgnoreListPackets.BuildAdded(name, IgnoreListPackets.NoSuchPlayer));
                return;
            }
            IgnoreFilter.Add(client, known);
            SocialHandler.Send(client, IgnoreListPackets.BuildAdded(Prefix + known, IgnoreListPackets.Success));
            TradeHandler.AbortWithPartner(client, known);
            DuelHandler.DeclinePendingFrom(client, known);
            EmoteHandler.DeclinePendingFrom(client, known);
            SocialHandler.DeclinePendingInvitesFrom(client, known);
        }

        /// <summary>Client 80 e2: stop ignoring a player.</summary>
        public static void ProcessRemove(WorldClient client, byte[] rpcData)
        {
            if (client?.playerData == null || client.playerData.worldChangePending || client.playerData.waitForRPCShutDown ||
                !IgnoreListPackets.TryParseName(rpcData, out string name))
            {
                return;
            }
            string handle = BuddylistHandler.ExtractHandle(name);
            uint character = client.playerData.getCharID();
            string stored = IgnoreFilter.FindStored(character, handle);
            bool removed;
            try
            {
                removed = handle.Length > 0 && Db.Remove(character, stored ?? handle);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[IGNORE] Remove could not be saved char={character}: {error.Message}");
                SocialHandler.Send(client, IgnoreListPackets.BuildRemoved(name, IgnoreListPackets.SaveFailed));
                return;
            }
            IgnoreFilter.Remove(character, handle);
            string canonical = stored;
            if (removed && string.IsNullOrEmpty(canonical) && handle.Length > 0)
            {
                try { canonical = CanonicalHandle(handle) ?? handle; }
                catch { canonical = handle; }
            }
            string replyName = removed && !string.IsNullOrEmpty(canonical) ? Prefix + canonical : name;
            SocialHandler.Send(client, IgnoreListPackets.BuildRemoved(replyName, removed ? IgnoreListPackets.Success : IgnoreListPackets.NotIgnored));
            if (removed && !string.IsNullOrEmpty(canonical))
            {
                RestoreBuddyRowIfFriend(client, character, canonical, replyName);
            }
        }

        /// <summary>
        /// When an un-ignored player is also on the character's buddy list, restores them to the client's buddyMap via
        /// silent 80 d7 (3b online / 3c offline) so Buddy List -> Online/Offline repopulates immediately even when the
        /// player relogged while ignored (when SendPlayerFriendList omitted them to prevent duplicate client rows).
        /// </summary>
        private static void RestoreBuddyRowIfFriend(WorldClient client, uint charId, string canonicalHandle, string replyAddress)
        {
            var worldDb = Store.dbManager?.WorldDbHandler;
            if (worldDb == null) return;
            try
            {
                ArrayList friends = worldDb.FetchFriendList(charId);
                if (friends == null) return;
                bool isFriend = false;
                foreach (Hashtable row in friends)
                {
                    string h = row?["handle"] as string;
                    if (!string.IsNullOrEmpty(h) && string.Equals(h, canonicalHandle, StringComparison.OrdinalIgnoreCase))
                    {
                        isFriend = true;
                        break;
                    }
                }
                if (!isFriend) return;
                bool isOnline = BuddylistHandler.FindOnlineBuddyByHandle(canonicalHandle) != null;
                SocialHandler.Send(client, SocialPackets.FriendListStatus(
                    isOnline ? SocialPackets.FriendOnlineListed : SocialPackets.FriendListed, replyAddress));
            }
            catch (Exception e)
            {
                Output.WriteDebugLog($"[IGNORE] Could not restore buddy row for char={charId} handle={canonicalHandle}: {e.Message}");
            }
        }

        /// <summary>At initial world entry, before the friend list: the stored ignores, so client.dll's ignoreMap is populated before 80 d7/80 de.</summary>
        public static void SendList(WorldClient client)
        {
            if (client?.playerData == null || client.playerData.ignoreListSent) return;
            UInt32 charId = client.playerData.getCharID();
            try
            {
                List<string> handles = Db.List(charId);
                IgnoreFilter.Load(client, handles);
                foreach (string handle in handles)
                {
                    client.messageQueue.addRpcMessage(IgnoreListPackets.BuildAdded(Prefix + handle, IgnoreListPackets.Listed));
                }
                client.playerData.ignoreListSent = true;
            }
            catch (Exception e)
            {
                IgnoreFilter.Load(client, null);
                Output.WriteDebugLog("[IGNORE] Could not load the ignore list: " + e.Message);
            }
        }
    }
}
