using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using hds.accounts;
using hds.shared;
using MySqlConnector;

namespace hds.databases
{
    /// <summary>One numbered schema change. Applied once per database, in order, and recorded in schema_version.</summary>
    public sealed class SchemaMigration
    {
        public SchemaMigration(int version, string name, Action<MySqlConnection> apply)
        {
            Version = version;
            Name = name;
            Apply = apply;
        }

        public int Version { get; }
        public string Name { get; }
        public Action<MySqlConnection> Apply { get; }
    }

    /// <summary>
    /// Versioned schema upgrades, run at startup before any listener opens and by <c>hds.dll --migrate</c>.
    ///
    /// Two parts:
    /// - The <b>baseline</b>: the idempotent Ensure* calls that used to sit in Main.cs. Each checks before it alters,
    ///   so they still run on every start exactly as before; a database of any age, including one made from
    ///   SQL/reality_hd.sql or by an older server, reaches the same shape. Don't add to them.
    /// - The <b>numbered migrations</b> below: every schema change from now on. Each runs once, in order, and is
    ///   recorded in schema_version. Write them idempotent anyway (check before you alter), because a crash between
    ///   the change and its row means it runs again on the next start.
    ///
    /// A database whose schema_version is newer than this server knows is refused in production (an older binary
    /// against an upgraded database) and only warned about in development.
    /// </summary>
    public static class SchemaMigrations
    {
        public const string VersionTable = "schema_version";
        private const string LockName = "mxo_schema_migrations";

        public static readonly IReadOnlyList<SchemaMigration> Numbered = new[]
        {
            new SchemaMigration(1, "baseline: the schema the startup Ensure* calls produce", _ => { }),
            new SchemaMigration(2, "InnoDB for every remaining MyISAM table", ConvertToInnoDb),
            new SchemaMigration(3, "tables that used to appear on first use (mail, ignorelist, char_recipes, char_death_penalty, world_luggables, local_support_*)", CreateFirstUseTables),
        };

        public static int LatestVersion => Numbered[Numbered.Count - 1].Version;

        public sealed class Report
        {
            public int VersionBefore;
            public int VersionAfter;
            public List<int> Applied = new List<int>();
            public bool DatabaseNewerThanServer;
        }

        /// <summary>The database steps, injectable so the runner's order and refusals are unit-tested.</summary>
        internal interface IStore
        {
            void Lock();
            void Unlock();
            void EnsureVersionTable();
            ISet<int> AppliedVersions();
            void Apply(SchemaMigration migration);
            void Record(SchemaMigration migration, long elapsedMs);
        }

        /// <summary>Startup: the baseline, then every numbered migration not yet applied.</summary>
        public static Report RunAtStartup()
        {
            string connectionString = MyAuthDBAccess.BuildConnectionString(Store.config.dbParams);
            using var store = new MySqlStore(connectionString);
            return Run(store, () => RunBaseline(), IsProduction());
        }

        /// <summary>The Ensure* calls Main.cs made before schema_version existed, in the same order. AccountStore.EnsureSchema
        /// includes users.password_digest/gm_level/moderation columns, account_password_resets and moderation_log.</summary>
        internal static void RunBaseline()
        {
            Store.dbManager.WorldDbHandler.EnsureTransactionalInventory();
            Store.dbManager.WorldDbHandler.EnsureMissionPersistence();
            Store.dbManager.MarginDbHandler.EnsureCharacterCreationStorage();
            Store.dbManager.WorldDbHandler.EnsureVendorBuyback();
            AccountStore.FromConfig().EnsureSchema();
        }

        internal static Report Run(IStore store, Action baseline, bool production, IReadOnlyList<SchemaMigration> migrations = null)
        {
            migrations ??= Numbered;
            int latest = migrations.Count == 0 ? 0 : migrations.Max(m => m.Version);
            var report = new Report();
            store.Lock(); // two servers starting on one database must not both alter it
            try
            {
                store.EnsureVersionTable();
                ISet<int> applied = store.AppliedVersions();
                report.VersionBefore = applied.Count == 0 ? 0 : applied.Max();
                if (report.VersionBefore > latest)
                {
                    report.DatabaseNewerThanServer = true;
                    string message = "Database schema is version " + report.VersionBefore + " but this server only knows up to " +
                                     latest + ": it was upgraded by a newer server.";
                    if (production) throw new InvalidOperationException(message + " Refusing to start; deploy the newer server or restore a backup.");
                    Output.WriteLine("[SCHEMA] WARNING " + message + " Continuing (development).");
                }

                baseline();

                foreach (SchemaMigration migration in migrations.OrderBy(m => m.Version))
                {
                    if (applied.Contains(migration.Version)) continue;
                    Output.WriteLine("[SCHEMA] Applying migration " + migration.Version + ": " + migration.Name);
                    var clock = Stopwatch.StartNew();
                    store.Apply(migration);
                    store.Record(migration, clock.ElapsedMilliseconds);
                    report.Applied.Add(migration.Version);
                }
                report.VersionAfter = Math.Max(report.VersionBefore, report.Applied.Count == 0 ? 0 : report.Applied.Max());
                Output.WriteLine("[SCHEMA] Database schema version " + report.VersionAfter +
                                 (report.Applied.Count == 0 ? " (up to date)" : " (applied " + string.Join(", ", report.Applied) + ")"));
                return report;
            }
            finally
            {
                store.Unlock();
            }
        }

        internal static bool IsProduction() => DeploymentEnvironment.IsProduction;

        /// <summary>
        /// Migration 2. Transactions on a MyISAM table silently don't roll back, and mysqldump --single-transaction
        /// only gives a consistent backup of InnoDB tables. The dump still creates users, data_hardlines, districts,
        /// locations and worlds as MyISAM (characters, inventory, rsivalues and char_missions were already converted by
        /// the baseline). Converting keeps every column, index and row; the zero dates in the dump need the relaxed
        /// sql_mode during the rebuild, as the baseline's conversions do.
        /// </summary>
        internal static void ConvertToInnoDb(MySqlConnection connection)
        {
            using MySqlCommand command = connection.CreateCommand();
            command.CommandText = "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() " +
                                  "AND TABLE_TYPE='BASE TABLE' AND ENGINE<>'InnoDB' ORDER BY TABLE_NAME";
            var tables = new List<string>();
            using (MySqlDataReader reader = command.ExecuteReader())
            {
                while (reader.Read()) tables.Add(reader.GetString(0));
            }
            if (tables.Count == 0) return;

            command.CommandText = "SELECT @@SESSION.sql_mode";
            string mode = Convert.ToString(command.ExecuteScalar());
            command.CommandText = "SET SESSION sql_mode=@mode";
            command.Parameters.AddWithValue("@mode", string.Join(",", mode.Split(',').Where(m => m != "NO_ZERO_DATE" && m != "NO_ZERO_IN_DATE")));
            command.ExecuteNonQuery();
            try
            {
                foreach (string table in tables)
                {
                    command.CommandText = "ALTER TABLE `" + table.Replace("`", "``") + "` ENGINE=InnoDB";
                    command.ExecuteNonQuery();
                    Output.WriteLine("[SCHEMA]   " + table + " -> InnoDB");
                }
            }
            finally
            {
                command.Parameters["@mode"].Value = mode;
                command.CommandText = "SET SESSION sql_mode=@mode";
                command.ExecuteNonQuery();
            }
        }

        /// <summary>
        /// Migration 3. Mail, the ignore list, learned recipes, death penalties, ground items and CS Assist tickets used to
        /// get their tables only when a player first used the feature, so a fresh database didn't have its whole schema
        /// (and a backup taken before then didn't either). Creates every one that's missing; existing tables and rows are
        /// left alone. The statements are the features' own (FirstUseTables), so the two can't disagree.
        /// </summary>
        internal static void CreateFirstUseTables(MySqlConnection connection)
        {
            using MySqlCommand command = connection.CreateCommand();
            foreach (string statement in FirstUseTables.All)
            {
                command.CommandText = statement;
                command.ExecuteNonQuery();
            }
        }

        internal sealed class MySqlStore : IStore, IDisposable
        {
            private readonly MySqlConnection connection;

            public MySqlStore(string connectionString)
            {
                connection = new MySqlConnection(connectionString);
                connection.Open();
            }

            public void Lock()
            {
                using MySqlCommand command = connection.CreateCommand();
                command.CommandText = "SELECT GET_LOCK(CONCAT(DATABASE(),'.','" + LockName + "'), 300)";
                if (Convert.ToInt64(command.ExecuteScalar() ?? 0L) != 1)
                    throw new InvalidOperationException("Timed out waiting for another server's schema migration on this database");
            }

            public void Unlock()
            {
                using MySqlCommand command = connection.CreateCommand();
                command.CommandText = "SELECT RELEASE_LOCK(CONCAT(DATABASE(),'.','" + LockName + "'))";
                command.ExecuteScalar();
            }

            public void EnsureVersionTable()
            {
                using MySqlCommand command = connection.CreateCommand();
                command.CommandText = "CREATE TABLE IF NOT EXISTS " + VersionTable + " (" +
                                      "version INT NOT NULL PRIMARY KEY, name VARCHAR(200) NOT NULL, " +
                                      "applied_at DATETIME NOT NULL, duration_ms INT NOT NULL) ENGINE=InnoDB";
                command.ExecuteNonQuery();
            }

            public ISet<int> AppliedVersions()
            {
                var versions = new HashSet<int>();
                using MySqlCommand command = connection.CreateCommand();
                command.CommandText = "SELECT version FROM " + VersionTable;
                using MySqlDataReader reader = command.ExecuteReader();
                while (reader.Read()) versions.Add(reader.GetInt32(0));
                return versions;
            }

            public void Apply(SchemaMigration migration) => migration.Apply(connection);

            public void Record(SchemaMigration migration, long elapsedMs)
            {
                using MySqlCommand command = connection.CreateCommand();
                command.CommandText = "INSERT INTO " + VersionTable + " (version, name, applied_at, duration_ms) " +
                                      "VALUES (@v, @n, UTC_TIMESTAMP(), @d)";
                command.Parameters.AddWithValue("@v", migration.Version);
                command.Parameters.AddWithValue("@n", migration.Name);
                command.Parameters.AddWithValue("@d", (int)Math.Min(int.MaxValue, elapsedMs));
                command.ExecuteNonQuery();
            }

            public void Dispose() => connection.Dispose();
        }
    }
}
