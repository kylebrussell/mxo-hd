using System;
using System.Collections.Generic;
using hds.databases.interfaces;
using hds.shared;
using MySqlConnector;

namespace hds.databases
{
    public class MyAuthDBAccess : IAuthDBHandler
    {
        private readonly string overrideConnectionString;
        private volatile CachedConnection cachedConnection;

        private sealed class CachedConnection
        {
            public readonly string Host;
            public readonly int Port;
            public readonly string DatabaseName;
            public readonly string Username;
            public readonly string Password;
            public readonly string ConnectionString;

            public CachedConnection(DbParams db, string connectionString)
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

        public MyAuthDBAccess()
        {
        }

        internal MyAuthDBAccess(string connectionString)
        {
            overrideConnectionString = connectionString ?? throw new ArgumentNullException(nameof(connectionString));
        }

        internal static string BuildConnectionString(DbParams db)
        {
            var builder = new MySqlConnectionStringBuilder
            {
                Server = db.Host,
                Port = (uint)db.Port,
                Database = db.DatabaseName,
                UserID = db.Username,
                Password = db.Password,
                Pooling = true,
                ConvertZeroDateTime = true
            };
            return builder.ConnectionString;
        }

        private string GetConnectionString()
        {
            if (overrideConnectionString != null)
            {
                return overrideConnectionString;
            }
            DbParams db = Store.config.dbParams;
            CachedConnection cached = cachedConnection;
            if (cached != null && cached.Matches(db))
            {
                return cached.ConnectionString;
            }
            string built = BuildConnectionString(db);
            cachedConnection = new CachedConnection(db, built);
            return built;
        }

        public bool FetchWorldList(ref WorldList wl)
        {
            // Doesnt exist by default
            wl.setExistance(false);

            var worldList = wl;

            try
            {
                uint userId = (uint)worldList.getUserID();
                using (var connection = new MySqlConnection(GetConnectionString()))
                {
                    connection.Open();

                    byte[] rawModulus = null;
                    byte[] rawExponent = null;
                    uint foundUserId = 0;
                    DateTime timeCreated = DateTime.UtcNow;
                    int userCount = 0;

                    using (var userCmd = connection.CreateCommand())
                    {
                        userCmd.CommandText = "SELECT userId, publicModulus, privateExponent, timeCreated FROM users WHERE userId = @userId";
                        userCmd.Parameters.AddWithValue("@userId", userId);
                        using (var reader = userCmd.ExecuteReader())
                        {
                            while (reader.Read())
                            {
                                userCount++;
                                if (userCount > 1)
                                {
                                    throw new InvalidOperationException("Multiple users matched userId " + userId);
                                }
                                foundUserId = reader.GetUInt32(0);
                                rawModulus = reader.IsDBNull(1) ? null : (byte[])reader.GetValue(1);
                                rawExponent = reader.IsDBNull(2) ? null : (byte[])reader.GetValue(2);
                                timeCreated = reader.IsDBNull(3) ? default : reader.GetDateTime(3);
                            }
                        }
                    }

                    if (userCount != 1 || rawModulus == null || rawExponent == null || rawModulus.Length < 96 || rawExponent.Length < 96)
                    {
                        throw new InvalidOperationException("User account key data missing for userId " + userId);
                    }

                    byte[] publicModulus = new byte[96];
                    byte[] privateExponent = new byte[96];
                    Buffer.BlockCopy(rawModulus, 0, publicModulus, 0, 96);
                    Buffer.BlockCopy(rawExponent, 0, privateExponent, 0, 96);
                    var dateTimeCreated = new DateTimeOffset(timeCreated).ToUniversalTime().ToUnixTimeMilliseconds();

                    wl.setPublicModulus(publicModulus);
                    wl.setPrivateExponent(privateExponent);
                    wl.setExistance(true);
                    wl.setUserID((int)foundUserId);
                    wl.setTimeCreated((int)dateTimeCreated);

                    var characters = new List<(string Handle, int CharId, byte Status, ushort WorldId)>(4);
                    using (var charCmd = connection.CreateCommand())
                    {
                        charCmd.CommandText = "SELECT handle, charId, status, worldId FROM characters WHERE userId = @userId AND is_deleted = 0";
                        charCmd.Parameters.AddWithValue("@userId", userId);
                        using (var reader = charCmd.ExecuteReader())
                        {
                            while (reader.Read())
                            {
                                string handle = reader.IsDBNull(0) ? "" : reader.GetString(0);
                                int charId = (int)reader.GetUInt64(1);
                                byte status = reader.GetByte(2);
                                ushort worldId = reader.GetUInt16(3);
                                characters.Add((handle, charId, status, worldId));
                            }
                        }
                    }

                    // CharacterPack.addCharacter computes each handle's relative wire offset from totalChars,
                    // so setTotalChars must be called before adding any characters.
                    wl.getCharPack().setTotalChars(characters.Count);
                    for (int i = 0; i < characters.Count; i++)
                    {
                        var character = characters[i];
                        wl.getCharPack().addCharacter(character.Handle, character.CharId, character.Status, character.WorldId);
                    }

                    using (var worldCmd = connection.CreateCommand())
                    {
                        worldCmd.CommandText = "SELECT name, worldId, status, type, numPlayers FROM worlds ORDER BY worldId";
                        using (var reader = worldCmd.ExecuteReader())
                        {
                            while (reader.Read())
                            {
                                string name = reader.IsDBNull(0) ? "" : reader.GetString(0);
                                ushort worldId = reader.GetUInt16(1);
                                byte status = reader.GetByte(2);
                                byte type = reader.GetByte(3);
                                ushort numPlayers = (UInt16)reader.GetUInt32(4);
                                wl.getWorldPack().AddWorld(name, worldId, status, type, numPlayers);
                            }
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                // Never log the password or its hash here.
                Output.WriteLine("Auth: failed to load world list for account " + wl.getUserID() + " (" + ex.GetType().Name + ")");
                return false;
            }

            return true;
        }
    }
}
