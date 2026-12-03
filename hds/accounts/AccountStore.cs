using System;
using System.Collections.Generic;
using System.Linq;
using MySqlConnector;
using hds.shared;

namespace hds.accounts
{
    /// <summary>The users row fields a login needs.</summary>
    public sealed class LoginAccount
    {
        public uint UserId { get; set; }
        public string Username { get; set; }
        public int Status { get; set; }
        /// <summary>users.password_digest (<see cref="PasswordHasher"/> format) or null before migration.</summary>
        public string Digest { get; set; }
        /// <summary>users.passwordmd5, the pre-migration value; cleared once the digest is written.</summary>
        public string LegacyMd5 { get; set; }
    }

    public sealed class NewAccount
    {
        public string Username { get; set; }
        public string Digest { get; set; }
        public AccountKey Key { get; set; }
        public string Email { get; set; }
    }

    /// <summary>The account behind a character, for GM levels and moderation.</summary>
    public sealed class CharacterAccount
    {
        public uint UserId { get; set; }
        public string Username { get; set; }
        public int GmLevel { get; set; }
        public DateTime? MuteUntilUtc { get; set; }
        /// <summary>Set by <see cref="AccountStore.FindAccountByHandle"/>: the character the handle named.</summary>
        public uint CharId { get; set; }
        /// <summary>Set by <see cref="AccountStore.FindAccountByHandle"/>: the handle as stored.</summary>
        public string Handle { get; set; }
    }

    public interface ILoginStore
    {
        /// <summary>Case-insensitive lookup; null when there's no such account.</summary>
        LoginAccount FindForLogin(string username);
        /// <summary>Stores a new digest and clears every legacy password column.</summary>
        void UpgradeDigest(uint userId, string digest);
    }

    public sealed class UsernameTakenException : Exception
    {
        public UsernameTakenException() : base("Username taken") { }
    }

    public interface ISignupStore
    {
        bool UsernameTaken(string username);
        /// <summary>Inserts the account; throws <see cref="UsernameTakenException"/> on a duplicate.</summary>
        uint Create(NewAccount account);
    }

    /// <summary>Account rows in users, through MySqlConnector with parameters only.</summary>
    public sealed class AccountStore : ILoginStore, ISignupStore, IAccountSelfServiceStore
    {
        /// <summary>Column added by <see cref="EnsureSchema"/> (and present in SQL/reality_hd.sql).</summary>
        public const string DigestColumn = "password_digest";
        /// <summary>Host-issued password reset tokens (docs/ACCOUNTS.md "Password change and reset"), one per account.</summary>
        public const string ResetTable = "account_password_resets";
        /// <summary>Account GM level (<see cref="hds.GmLevel"/>): 0 player, 1 moderator, 2 game master, 3 admin.</summary>
        public const string GmLevelColumn = "gm_level";
        /// <summary>
        /// account_status as login sees it: a ban (1) whose users.ban_until has passed counts as active (0). ban_until
        /// NULL is a permanent ban. Times are UTC.
        /// </summary>
        public const string EffectiveStatusSql =
            "CASE WHEN account_status=1 AND ban_until IS NOT NULL AND ban_until<=UTC_TIMESTAMP() THEN 0 ELSE account_status END";

        private static readonly object SchemaGate = new object();
        private static readonly object CreateGate = new object();
        private static volatile CachedConfigConnection cachedConfig;
        private readonly string connectionString;

        private sealed class CachedConfigConnection
        {
            public readonly string Host;
            public readonly int Port;
            public readonly string DatabaseName;
            public readonly string Username;
            public readonly string Password;
            public readonly string ConnectionString;

            public CachedConfigConnection(DbParams db, string connectionString)
            {
                Host = db.Host;
                Port = db.Port;
                DatabaseName = db.DatabaseName;
                Username = db.Username;
                Password = db.Password;
                ConnectionString = connectionString;
            }

            public bool Matches(DbParams db)
            {
                return Port == db.Port &&
                       string.Equals(Host, db.Host, StringComparison.Ordinal) &&
                       string.Equals(DatabaseName, db.DatabaseName, StringComparison.Ordinal) &&
                       string.Equals(Username, db.Username, StringComparison.Ordinal) &&
                       string.Equals(Password, db.Password, StringComparison.Ordinal);
            }
        }

        public AccountStore(string connectionString)
        {
            this.connectionString = connectionString;
        }

        public static AccountStore FromConfig()
        {
            DbParams db = Store.config.dbParams;
            CachedConfigConnection cached = cachedConfig;
            if (cached != null && cached.Matches(db))
            {
                return new AccountStore(cached.ConnectionString);
            }

            var builder = new MySqlConnectionStringBuilder
            {
                Server = db.Host,
                Port = (uint)db.Port,
                Database = db.DatabaseName,
                UserID = db.Username,
                Password = db.Password,
                Pooling = true,
                ConvertZeroDateTime = true,
            };
            string built = builder.ConnectionString;
            cachedConfig = new CachedConfigConnection(db, built);
            return new AccountStore(built);
        }

        private MySqlConnection Open()
        {
            var connection = new MySqlConnection(connectionString);
            connection.Open();
            return connection;
        }

        /// <summary>
        /// Startup migration, in the repo's Ensure* style: adds users.password_digest if it's missing, and the unique
        /// username key if an old dump lacks it (skipped with a warning when duplicate names exist). Idempotent.
        /// </summary>
        public void EnsureSchema()
        {
            lock (SchemaGate)
            {
                using MySqlConnection connection = Open();
                using MySqlCommand command = connection.CreateCommand();
                command.CommandText = "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='" + DigestColumn + "'";
                if (Convert.ToInt32(command.ExecuteScalar()) == 0)
                {
                    command.CommandText = "ALTER TABLE users ADD COLUMN " + DigestColumn + " VARCHAR(255) NULL DEFAULT NULL AFTER passwordmd5";
                    command.ExecuteNonQuery();
                    Output.WriteLine("Accounts: added users." + DigestColumn);
                }
                command.CommandText = "CREATE TABLE IF NOT EXISTS " + ResetTable + " (" +
                                      "userId INT UNSIGNED NOT NULL PRIMARY KEY, token_sha256 BINARY(32) NOT NULL, " +
                                      "expires_at DATETIME NOT NULL, created_at DATETIME NOT NULL) ENGINE=InnoDB";
                command.ExecuteNonQuery();
                command.CommandText = "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='" + GmLevelColumn + "'";
                if (Convert.ToInt32(command.ExecuteScalar()) == 0)
                {
                    command.CommandText = "ALTER TABLE users ADD COLUMN " + GmLevelColumn + " TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER account_status";
                    command.ExecuteNonQuery();
                    Output.WriteLine("Accounts: added users." + GmLevelColumn);
                }
                foreach ((string column, string definition) in new[]
                         {
                             ("ban_until", "DATETIME NULL DEFAULT NULL"), ("ban_reason", "VARCHAR(255) NULL DEFAULT NULL"),
                             ("mute_until", "DATETIME NULL DEFAULT NULL"),
                         })
                {
                    command.CommandText = "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='" + column + "'";
                    if (Convert.ToInt32(command.ExecuteScalar()) == 0)
                    {
                        command.CommandText = "ALTER TABLE users ADD COLUMN " + column + " " + definition;
                        command.ExecuteNonQuery();
                        Output.WriteLine("Accounts: added users." + column);
                    }
                }
                command.CommandText = ModerationLogDdl;
                command.ExecuteNonQuery();
                command.CommandText = "SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='username' AND NON_UNIQUE=0";
                if (Convert.ToInt32(command.ExecuteScalar()) == 0)
                {
                    try
                    {
                        command.CommandText = "ALTER TABLE users ADD UNIQUE KEY username (username)";
                        command.ExecuteNonQuery();
                    }
                    catch (MySqlException)
                    {
                        Output.WriteLine("Accounts: WARNING users.username has duplicates (case-insensitive), so it has no unique key. Sign-up still checks names first.");
                    }
                }
            }
        }

        /// <summary>Every kick, ban, unban, mute, unmute, announcement and maintenance notice (ModerationCommands).</summary>
        public const string ModerationLogDdl =
            "CREATE TABLE IF NOT EXISTS moderation_log (" +
            "id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "gm_char INT UNSIGNED NOT NULL, gm_name VARCHAR(64) NOT NULL, action VARCHAR(16) NOT NULL, " +
            "target_user INT UNSIGNED NULL, target VARCHAR(64) NULL, until DATETIME NULL, reason VARCHAR(255) NULL, " +
            "KEY target_user (target_user)) ENGINE=InnoDB DEFAULT CHARSET=latin1";

        public LoginAccount FindForLogin(string username)
        {
            if (string.IsNullOrEmpty(username)) return null;
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "SELECT userId, username, " + EffectiveStatusSql + ", " + DigestColumn + ", passwordmd5 FROM users " +
                                  "WHERE LOWER(username)=LOWER(@name) ORDER BY userId LIMIT 2";
            command.Parameters.AddWithValue("@name", username);
            using MySqlDataReader reader = command.ExecuteReader();
            var found = new List<LoginAccount>();
            while (reader.Read())
            {
                found.Add(new LoginAccount
                {
                    UserId = Convert.ToUInt32(reader.GetValue(0)),
                    Username = reader.GetString(1),
                    Status = reader.IsDBNull(2) ? 0 : reader.GetInt32(2),
                    Digest = reader.IsDBNull(3) ? null : reader.GetString(3),
                    LegacyMd5 = reader.IsDBNull(4) ? null : reader.GetString(4),
                });
            }
            // Two rows differing only in case are ambiguous: refuse rather than guess which one the player meant.
            return found.Count == 1 ? found[0] : null;
        }

        public void UpgradeDigest(uint userId, string digest)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "UPDATE users SET " + DigestColumn + "=@digest, passwordmd5=NULL, passwordHash=NULL, passwordSalt=NULL WHERE userId=@id";
            command.Parameters.AddWithValue("@digest", digest);
            command.Parameters.AddWithValue("@id", userId);
            command.ExecuteNonQuery();
        }

        public void SetPassword(uint userId, string digest)
        {
            UpgradeDigest(userId, digest);
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "DELETE FROM " + ResetTable + " WHERE userId=@id";
            command.Parameters.AddWithValue("@id", userId);
            command.ExecuteNonQuery();
        }

        public void StoreResetToken(uint userId, byte[] tokenHash, DateTime expiresUtc)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "REPLACE INTO " + ResetTable + " (userId, token_sha256, expires_at, created_at) VALUES (@id, @hash, @expires, UTC_TIMESTAMP())";
            command.Parameters.AddWithValue("@id", userId);
            command.Parameters.AddWithValue("@hash", tokenHash);
            command.Parameters.AddWithValue("@expires", DateTime.SpecifyKind(expiresUtc, DateTimeKind.Unspecified));
            command.ExecuteNonQuery();
        }

        public bool ConsumeResetToken(uint userId, byte[] tokenHash, DateTime nowUtc)
        {
            // One statement: two requests racing with the same token can't both delete the row.
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "DELETE FROM " + ResetTable + " WHERE userId=@id AND token_sha256=@hash AND expires_at>@now";
            command.Parameters.AddWithValue("@id", userId);
            command.Parameters.AddWithValue("@hash", tokenHash);
            command.Parameters.AddWithValue("@now", DateTime.SpecifyKind(nowUtc, DateTimeKind.Unspecified));
            return command.ExecuteNonQuery() == 1;
        }

        public bool UsernameTaken(string username)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "SELECT COUNT(*) FROM users WHERE LOWER(username)=LOWER(@name)";
            command.Parameters.AddWithValue("@name", username);
            return Convert.ToInt32(command.ExecuteScalar()) > 0;
        }

        public uint Create(NewAccount account)
        {
            // users is MyISAM in the stock dump (no transactions), so creation is serialized in-process and the unique
            // username key catches anything else.
            lock (CreateGate)
            {
                if (UsernameTaken(account.Username)) throw new UsernameTakenException();
                using MySqlConnection connection = Open();
                using MySqlCommand command = connection.CreateCommand();
                command.CommandText = "INSERT INTO users (username, publicExponent, publicModulus, privateExponent, account_status, " +
                                      "sessionid, passwordmd5, " + DigestColumn + ", email_adress) " +
                                      "VALUES (@name, @e, @n, @d, 0, '', NULL, @digest, @email)";
                command.Parameters.AddWithValue("@name", account.Username);
                command.Parameters.AddWithValue("@e", account.Key.PublicExponent);
                command.Parameters.AddWithValue("@n", account.Key.Modulus);
                command.Parameters.AddWithValue("@d", account.Key.PrivateExponent);
                command.Parameters.AddWithValue("@digest", account.Digest);
                command.Parameters.AddWithValue("@email", string.IsNullOrEmpty(account.Email) ? (object)DBNull.Value : account.Email);
                try
                {
                    command.ExecuteNonQuery();
                }
                catch (MySqlException e) when (e.ErrorCode == MySqlErrorCode.DuplicateKeyEntry)
                {
                    throw new UsernameTakenException();
                }
                return (uint)command.LastInsertedId;
            }
        }

        /// <summary>account_status for a user id, or null if the row is gone.</summary>
        public int? GetStatus(uint userId)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "SELECT " + EffectiveStatusSql + " FROM users WHERE userId=@id";
            command.Parameters.AddWithValue("@id", userId);
            object value = command.ExecuteScalar();
            return value == null || value == DBNull.Value ? (int?)null : Convert.ToInt32(value);
        }

        /// <summary>users.gm_level of the account that owns the character; 0 when there's no such character.</summary>
        public int GetGmLevelForCharacter(uint charId) => GetCharacterAccount(charId)?.GmLevel ?? 0;

        /// <summary>The owning account's id, GM level and mute; null when there's no such character.</summary>
        public CharacterAccount GetCharacterAccount(uint charId)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "SELECT u.userId, u." + GmLevelColumn + ", u.mute_until, u.username FROM users u JOIN characters c ON c.userId=u.userId WHERE c.charId=@char";
            command.Parameters.AddWithValue("@char", charId);
            using MySqlDataReader reader = command.ExecuteReader();
            return reader.Read() ? ReadAccount(reader) : null;
        }

        /// <summary>The account owning a (not deleted) character with this handle, case-insensitive; null if none.</summary>
        public CharacterAccount FindAccountByHandle(string handle)
        {
            if (string.IsNullOrEmpty(handle)) return null;
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "SELECT u.userId, u." + GmLevelColumn + ", u.mute_until, u.username, c.charId, c.handle FROM users u JOIN characters c ON c.userId=u.userId " +
                                  "WHERE LOWER(c.handle)=LOWER(@handle) AND c.is_deleted=0 ORDER BY c.charId LIMIT 1";
            command.Parameters.AddWithValue("@handle", handle);
            using MySqlDataReader reader = command.ExecuteReader();
            if (!reader.Read()) return null;
            CharacterAccount account = ReadAccount(reader);
            account.CharId = Convert.ToUInt32(reader.GetValue(4));
            account.Handle = reader.IsDBNull(5) ? handle : reader.GetString(5);
            return account;
        }

        private static CharacterAccount ReadAccount(MySqlDataReader reader) => new CharacterAccount
        {
            UserId = Convert.ToUInt32(reader.GetValue(0)),
            GmLevel = reader.IsDBNull(1) ? 0 : Convert.ToInt32(reader.GetValue(1)),
            MuteUntilUtc = reader.IsDBNull(2) ? (DateTime?)null : DateTime.SpecifyKind(reader.GetDateTime(2), DateTimeKind.Utc),
            Username = reader.IsDBNull(3) ? null : reader.GetString(3),
        };

        /// <summary>Every character id of an account (deleted ones too: a ban covers them all).</summary>
        public IReadOnlyList<uint> CharacterIdsOf(uint userId)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "SELECT charId FROM characters WHERE userId=@id";
            command.Parameters.AddWithValue("@id", userId);
            using MySqlDataReader reader = command.ExecuteReader();
            var ids = new List<uint>();
            while (reader.Read()) ids.Add(Convert.ToUInt32(reader.GetValue(0)));
            return ids;
        }

        /// <summary>Bans (account_status 1) until a UTC time, or for good when <paramref name="untilUtc"/> is null.</summary>
        public void SetBan(uint userId, DateTime? untilUtc, string reason)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "UPDATE users SET account_status=1, ban_until=@until, ban_reason=@reason WHERE userId=@id";
            command.Parameters.AddWithValue("@until", untilUtc.HasValue ? (object)untilUtc.Value : DBNull.Value);
            command.Parameters.AddWithValue("@reason", string.IsNullOrEmpty(reason) ? (object)DBNull.Value : Truncate(reason, 255));
            command.Parameters.AddWithValue("@id", userId);
            command.ExecuteNonQuery();
        }

        /// <summary>Lifts a ban (account_status 1 to 0). A disabled account (2) stays disabled. True when one was lifted.</summary>
        public bool ClearBan(uint userId)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "UPDATE users SET account_status=0, ban_until=NULL, ban_reason=NULL WHERE userId=@id AND account_status=1";
            command.Parameters.AddWithValue("@id", userId);
            return command.ExecuteNonQuery() > 0;
        }

        /// <summary>Mutes chat until a UTC time; null unmutes.</summary>
        public void SetMute(uint userId, DateTime? untilUtc)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "UPDATE users SET mute_until=@until WHERE userId=@id";
            command.Parameters.AddWithValue("@until", untilUtc.HasValue ? (object)untilUtc.Value : DBNull.Value);
            command.Parameters.AddWithValue("@id", userId);
            command.ExecuteNonQuery();
        }

        public void LogModeration(uint gmChar, string gmName, string action, uint? targetUser, string target, DateTime? untilUtc, string reason)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "INSERT INTO moderation_log (at, gm_char, gm_name, action, target_user, target, until, reason) " +
                                  "VALUES (UTC_TIMESTAMP(), @gm, @name, @action, @user, @target, @until, @reason)";
            command.Parameters.AddWithValue("@gm", gmChar);
            command.Parameters.AddWithValue("@name", Truncate(gmName ?? "", 64));
            command.Parameters.AddWithValue("@action", action);
            command.Parameters.AddWithValue("@user", targetUser.HasValue ? (object)targetUser.Value : DBNull.Value);
            command.Parameters.AddWithValue("@target", target == null ? (object)DBNull.Value : Truncate(target, 64));
            command.Parameters.AddWithValue("@until", untilUtc.HasValue ? (object)untilUtc.Value : DBNull.Value);
            command.Parameters.AddWithValue("@reason", string.IsNullOrEmpty(reason) ? (object)DBNull.Value : Truncate(reason, 255));
            command.ExecuteNonQuery();
        }

        private static string Truncate(string text, int length) => text.Length <= length ? text : text.Substring(0, length);

        /// <summary>True when the character exists, isn't deleted, and belongs to the account.</summary>
        public bool CharacterBelongsTo(uint charId, uint userId)
        {
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "SELECT COUNT(*) FROM characters WHERE charId=@char AND userId=@user AND is_deleted=0";
            command.Parameters.AddWithValue("@char", charId);
            command.Parameters.AddWithValue("@user", userId);
            return Convert.ToInt32(command.ExecuteScalar()) > 0;
        }

        public sealed class RekeyResult
        {
            public int Accounts;
            public int Rekeyed;
            public int Shared;
            public int Invalid;
            public int Published;
        }

        /// <summary>
        /// How many accounts still use an account key whose private half is in the repository (the seed key in
        /// SQL/reality_hd.sql). MXO_ENV=production refuses to start while this isn't zero.
        /// </summary>
        public int CountAccountsWithPublishedKey()
        {
            int count = 0;
            using MySqlConnection connection = Open();
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "SELECT publicModulus FROM users";
            using MySqlDataReader reader = command.ExecuteReader();
            while (reader.Read())
            {
                if (!reader.IsDBNull(0) && AccountKeys.IsPublished((byte[])reader.GetValue(0))) count++;
            }
            return count;
        }

        /// <summary>
        /// Gives every account whose key is shared with another account, published in the repository (the seed key), or
        /// isn't a valid 768-bit e=17 key, a fresh one.
        /// Accounts that already have a unique valid key are left alone, so it's safe to run again. Prints nothing
        /// about the keys themselves.
        /// </summary>
        public RekeyResult RekeySharedAccounts(bool all = false)
        {
            var rows = new List<(uint Id, byte[] N, byte[] D, ushort E)>();
            using (MySqlConnection connection = Open())
            using (MySqlCommand command = connection.CreateCommand())
            {
                command.CommandText = "SELECT userId, publicModulus, privateExponent, publicExponent FROM users ORDER BY userId";
                using MySqlDataReader reader = command.ExecuteReader();
                while (reader.Read())
                {
                    rows.Add((Convert.ToUInt32(reader.GetValue(0)),
                        reader.IsDBNull(1) ? null : (byte[])reader.GetValue(1),
                        reader.IsDBNull(2) ? null : (byte[])reader.GetValue(2),
                        reader.IsDBNull(3) ? (ushort)0 : Convert.ToUInt16(reader.GetValue(3))));
                }
            }
            var result = new RekeyResult { Accounts = rows.Count };
            var counts = rows.Where(r => r.N != null).GroupBy(r => Convert.ToHexString(r.N))
                .ToDictionary(g => g.Key, g => g.Count());
            foreach (var row in rows)
            {
                bool shared = row.N != null && counts[Convert.ToHexString(row.N)] > 1;
                bool invalid = !AccountKeys.IsValid(row.N, row.D, row.E);
                bool published = AccountKeys.IsPublished(row.N);
                if (shared) result.Shared++;
                if (invalid) result.Invalid++;
                if (published) result.Published++;
                if (!all && !shared && !invalid && !published) continue;
                AccountKey key = AccountKeys.Generate();
                using MySqlConnection connection = Open();
                using MySqlCommand update = connection.CreateCommand();
                update.CommandText = "UPDATE users SET publicExponent=@e, publicModulus=@n, privateExponent=@d WHERE userId=@id";
                update.Parameters.AddWithValue("@e", key.PublicExponent);
                update.Parameters.AddWithValue("@n", key.Modulus);
                update.Parameters.AddWithValue("@d", key.PrivateExponent);
                update.Parameters.AddWithValue("@id", row.Id);
                update.ExecuteNonQuery();
                result.Rekeyed++;
            }
            return result;
        }
    }
}
