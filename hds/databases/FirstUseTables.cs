using System.Collections.Generic;

namespace hds.databases
{
    /// <summary>
    /// Tables the server used to create only when a feature first touched them (a first mail, ignore, recipe, death,
    /// ground item or support ticket). Migration 3 creates them all up front, so a fresh production database has its
    /// whole schema after the first start (or <c>--migrate</c>). The feature code keeps its own
    /// <c>CREATE TABLE IF NOT EXISTS</c> from these same strings, so an older database still works and the two can't drift.
    /// </summary>
    public static class FirstUseTables
    {
        public const string Mail =
            "CREATE TABLE IF NOT EXISTS mail (" +
            "id INT UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "ownerCharId INT UNSIGNED NOT NULL, " +
            "sender VARCHAR(128) NOT NULL DEFAULT '', " +
            "folder VARCHAR(64) NOT NULL DEFAULT '', " +
            "category VARCHAR(32) NOT NULL DEFAULT 'PLAYER', " +
            "sentTime INT UNSIGNED NOT NULL DEFAULT 0, " +
            "status INT UNSIGNED NOT NULL DEFAULT 1, " +
            "subject VARCHAR(255) NOT NULL DEFAULT '', " +
            "body TEXT NOT NULL, " +
            "items VARCHAR(1024) NOT NULL DEFAULT '', " +
            "PRIMARY KEY (id), KEY owner (ownerCharId)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

        public const string IgnoreList =
            "CREATE TABLE IF NOT EXISTS ignorelist (charId INT UNSIGNED NOT NULL, handle VARCHAR(64) NOT NULL, " +
            "PRIMARY KEY (charId, handle)) ENGINE=InnoDB DEFAULT CHARSET=latin1";

        public const string CharRecipes =
            "CREATE TABLE IF NOT EXISTS char_recipes (charId INT UNSIGNED NOT NULL, " +
            "goid BIGINT UNSIGNED NOT NULL, PRIMARY KEY (charId,goid)) ENGINE=InnoDB";

        public const string CharDeathPenalty =
            "CREATE TABLE IF NOT EXISTS char_death_penalty " +
            "(charId INT UNSIGNED PRIMARY KEY, factor FLOAT NOT NULL, updatedAt DOUBLE NOT NULL) ENGINE=InnoDB";

        public const string WorldLuggables =
            "CREATE TABLE IF NOT EXISTS world_luggables (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, " +
            "goid SMALLINT UNSIGNED NOT NULL, district SMALLINT UNSIGNED NOT NULL, x DOUBLE NOT NULL,y DOUBLE NOT NULL," +
            "z DOUBLE NOT NULL) ENGINE=InnoDB";

        public const string LocalSupportTickets =
            "CREATE TABLE IF NOT EXISTS local_support_tickets (" +
            "id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,charId INT UNSIGNED NOT NULL,handle VARCHAR(128) NOT NULL," +
            "body TEXT NOT NULL,created INT UNSIGNED NOT NULL,modified INT UNSIGNED NOT NULL,cancelled TINYINT NOT NULL DEFAULT 0," +
            "INDEX owner_idx(charId)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

        /// <summary>CS Assist's bug reports (81 ae with IsBug): kept apart, never listed as tickets.</summary>
        public const string LocalBugReports =
            "CREATE TABLE IF NOT EXISTS local_bug_reports (" +
            "id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,charId INT UNSIGNED NOT NULL,handle VARCHAR(128) NOT NULL," +
            "body TEXT NOT NULL,created INT UNSIGNED NOT NULL,INDEX owner_idx(charId)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

        /// <summary>CS Assist ticket comments (81 b0 on an existing ticket -> 81 b6 comment records, preserving ticket body).</summary>
        public const string LocalSupportComments =
            "CREATE TABLE IF NOT EXISTS local_support_comments (" +
            "id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,ticketId INT UNSIGNED NOT NULL,charId INT UNSIGNED NOT NULL," +
            "authorType TINYINT UNSIGNED NOT NULL DEFAULT 2,handle VARCHAR(128) NOT NULL,body TEXT NOT NULL," +
            "created INT UNSIGNED NOT NULL,INDEX ticket_idx(ticketId)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

        /// <summary>Every statement, in the order migration 3 runs them.</summary>
        public static readonly IReadOnlyList<string> All = new[]
        {
            Mail, IgnoreList, CharRecipes, CharDeathPenalty, WorldLuggables,
            LocalSupportTickets, LocalBugReports, LocalSupportComments,
        };
    }
}
