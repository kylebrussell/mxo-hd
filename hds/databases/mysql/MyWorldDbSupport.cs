using System;
using System.Collections.Generic;

namespace hds.databases
{
    public partial class MyWorldDbAccess
    {
        public uint FindSupportGroup(string name, bool faction)
        {
            object id = ScalarQuery(faction ? "SELECT id FROM factions WHERE name=@name AND deleted_at IS NULL LIMIT 1" :
                "SELECT id FROM crews WHERE crew_name=@name AND (deleted_at IS NULL OR deleted_at < '1971-01-01') LIMIT 1",
                new KeyValuePair<string, object>("@name", name));
            return id == null || id == DBNull.Value ? 0 : Convert.ToUInt32(id);
        }
        private readonly object localSupportTableLock = new object();
        private volatile bool localSupportTableEnsured;

        private void EnsureLocalSupport()
        {
            if (localSupportTableEnsured) return;
            lock (localSupportTableLock)
            {
                if (localSupportTableEnsured) return;
                NonQuery("CREATE TABLE IF NOT EXISTS local_support_tickets (" +
                    "id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,charId INT UNSIGNED NOT NULL,handle VARCHAR(128) NOT NULL," +
                    "body TEXT NOT NULL,created INT UNSIGNED NOT NULL,modified INT UNSIGNED NOT NULL,cancelled TINYINT NOT NULL DEFAULT 0," +
                    "INDEX owner_idx(charId)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
                // CS Assist's bug reports (81 ae with IsBug): kept apart, never listed as tickets.
                NonQuery("CREATE TABLE IF NOT EXISTS local_bug_reports (" +
                    "id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,charId INT UNSIGNED NOT NULL,handle VARCHAR(128) NOT NULL," +
                    "body TEXT NOT NULL,created INT UNSIGNED NOT NULL,INDEX owner_idx(charId)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
                // CS Assist ticket comments (81 b0 on an existing ticket -> 81 b6 comment records, preserving ticket body).
                NonQuery("CREATE TABLE IF NOT EXISTS local_support_comments (" +
                    "id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,ticketId INT UNSIGNED NOT NULL,charId INT UNSIGNED NOT NULL," +
                    "authorType TINYINT UNSIGNED NOT NULL DEFAULT 2,handle VARCHAR(128) NOT NULL,body TEXT NOT NULL," +
                    "created INT UNSIGNED NOT NULL,INDEX ticket_idx(ticketId)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
                localSupportTableEnsured = true;
            }
        }

        public List<LocalSupport.Ticket> SupportTickets(uint character)
        {
            EnsureLocalSupport();
            var tickets = new List<LocalSupport.Ticket>();
            QueryRows("SELECT id,handle,body,created,modified,cancelled FROM local_support_tickets WHERE charId = @charId ORDER BY id DESC LIMIT 100",
                r => tickets.Add(new LocalSupport.Ticket
                {
                    Id = Convert.ToUInt32(r[0]),
                    Character = character,
                    Handle = Convert.ToString(r[1]),
                    Text = Convert.ToString(r[2]),
                    Created = Convert.ToUInt32(r[3]),
                    Modified = Convert.ToUInt32(r[4]),
                    Cancelled = Convert.ToBoolean(r[5])
                }),
                P("@charId", character));
            return tickets;
        }

        public List<LocalSupport.Comment> SupportTicketComments(uint character, uint ticketId)
        {
            EnsureLocalSupport();
            var comments = new List<LocalSupport.Comment>();
            QueryRows("SELECT c.id,c.ticketId,c.authorType,c.handle,c.body,c.created " +
                "FROM local_support_comments c INNER JOIN local_support_tickets t ON t.id = c.ticketId " +
                "WHERE c.ticketId = @ticketId AND t.charId = @charId ORDER BY c.id ASC LIMIT 200",
                r => comments.Add(new LocalSupport.Comment
                {
                    Id = Convert.ToUInt32(r[0]),
                    TicketId = Convert.ToUInt32(r[1]),
                    AuthorType = Convert.ToUInt32(r[2]),
                    Handle = Convert.ToString(r[3]),
                    Text = Convert.ToString(r[4]),
                    Created = Convert.ToUInt32(r[5])
                }),
                P("@ticketId", ticketId), P("@charId", character));
            return comments;
        }

        public uint SaveBugReport(uint character, string handle, string text)
        {
            EnsureLocalSupport();
            NonQuery("INSERT INTO local_bug_reports(charId,handle,body,created) VALUES(@char,@handle,@body,@now)",
                P("@char", character), P("@handle", handle), P("@body", text), P("@now", TimeUtils.getUnixTimeUint32()));
            object id = ScalarQuery("SELECT MAX(id) FROM local_bug_reports WHERE charId=@char", P("@char", character));
            return id == null || id == DBNull.Value ? 0 : Convert.ToUInt32(id);
        }

        public uint SaveSupportTicket(uint character, string handle, uint ticket, string text, bool cancel)
        {
            EnsureLocalSupport(); OpenConnection();
            try
            {
                using var tx = conn.BeginTransaction(); using var c = conn.CreateCommand(); c.Transaction = tx;
                void Parameter(string name, object value) { var p = c.CreateParameter(); p.ParameterName = name; p.Value = value; c.Parameters.Add(p); }
                Parameter("@char", character); Parameter("@handle", handle); Parameter("@body", text);
                Parameter("@id", ticket); Parameter("@now", TimeUtils.getUnixTimeUint32());
                if (ticket == 0 && !cancel)
                {
                    c.CommandText = "SELECT COUNT(*) FROM local_support_tickets WHERE charId=@char AND cancelled=0 FOR UPDATE";
                    if (Convert.ToInt32(c.ExecuteScalar()) >= 10) return 0;
                    c.CommandText = "INSERT INTO local_support_tickets(charId,handle,body,created,modified) VALUES(@char,@handle,@body,@now,@now)";
                    c.ExecuteNonQuery(); c.CommandText = "SELECT LAST_INSERT_ID()"; ticket = Convert.ToUInt32(c.ExecuteScalar());
                }
                else if (cancel)
                {
                    c.CommandText = "UPDATE local_support_tickets SET cancelled=1,modified=@now WHERE id=@id AND charId=@char AND cancelled=0";
                    if (c.ExecuteNonQuery() != 1) return 0;
                }
                else
                {
                    // Comment on an existing owned open ticket (81 b0 with text): keep the original ticket body intact
                    // and append a separate comment row returned as 81 b6 (client.dll 0x621b2fa0). Check ownership with
                    // SELECT ... FOR UPDATE rather than UPDATE rowcount so two comments in the same second both succeed.
                    c.CommandText = "SELECT 1 FROM local_support_tickets WHERE id=@id AND charId=@char AND cancelled=0 FOR UPDATE";
                    if (c.ExecuteScalar() == null) return 0;
                    c.CommandText = "UPDATE local_support_tickets SET modified=@now WHERE id=@id AND charId=@char AND cancelled=0";
                    c.ExecuteNonQuery();
                    Parameter("@authorType", LocalSupport.AuthorTypePlayer);
                    c.CommandText = "INSERT INTO local_support_comments(ticketId,charId,authorType,handle,body,created) VALUES(@id,@char,@authorType,@handle,@body,@now)";
                    c.ExecuteNonQuery();
                }
                tx.Commit(); return ticket;
            }
            finally { CloseConnection(); }
        }
    }
}
