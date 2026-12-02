using System;
using hds.world.Structures;
using MySqlConnector;

namespace hds.databases
{
    public partial class MyWorldDbAccess
    {
        public (uint FactionId, uint Refusal) AdmitCrewMember(uint crew, uint inviter, uint invitee,
            bool inviterIsBot, bool inviteeIsBot, string foundingName)
        {
            if (crew == 0 || inviter == invitee) return (0, SocialPackets.CrewRequestError);

            using var connection = new MySqlConnection(connectionString);
            connection.Open();
            using var transaction = connection.BeginTransaction();
            using var command = new MySqlCommand(null, connection, transaction);
            command.Parameters.AddWithValue("@crew", crew);
            command.Parameters.AddWithValue("@inviter", inviter);
            command.Parameters.AddWithValue("@invitee", invitee);
            command.Parameters.AddWithValue("@foundingName", (object) foundingName ?? DBNull.Value);
            command.CommandText = "SELECT faction_id, master_player_handle FROM crews WHERE id=@crew " +
                "AND (deleted_at IS NULL OR deleted_at < '1971-01-01') " +
                "AND (@foundingName IS NULL OR crew_name=@foundingName) FOR UPDATE";
            uint faction;
            string masterHandle;
            using (var reader = command.ExecuteReader())
            {
                if (!reader.Read()) return (0, SocialPackets.CrewRequestError);
                faction = Convert.ToUInt32(reader.GetValue(0));
                masterHandle = reader.IsDBNull(1) ? string.Empty : reader.GetString(1);
            }

            if (!inviterIsBot)
            {
                command.CommandText = "SELECT p.handle, IFNULL(m.is_captain, 0), IFNULL(m.is_first_mate, 0) " +
                    "FROM characters p LEFT JOIN crew_members m ON m.crew_id=@crew AND m.char_id=p.charId " +
                    "WHERE p.charId=@inviter AND p.crewId=@crew AND p.is_deleted=0 FOR UPDATE";
                using var inviterReader = command.ExecuteReader();
                if (!inviterReader.Read()) return (0, SocialPackets.CrewRequestError);
                string inviterHandle = inviterReader.IsDBNull(0) ? string.Empty : inviterReader.GetString(0);
                bool isCaptain = Convert.ToInt32(inviterReader.GetValue(1)) != 0 ||
                    string.Equals(inviterHandle, masterHandle, StringComparison.OrdinalIgnoreCase);
                bool isFirstMate = Convert.ToInt32(inviterReader.GetValue(2)) != 0;
                if (!isCaptain && !isFirstMate) return (0, SocialPackets.CrewRequestError);
            }

            // SocialBot's membership is held in memory. It has no character or roster row to write.
            if (!inviteeIsBot)
            {
                command.CommandText = "SELECT COUNT(*) FROM crew_members WHERE crew_id=@crew FOR UPDATE";
                if (Convert.ToInt32(command.ExecuteScalar()) >= SocialGroups.MaxCrewMembers)
                    return (0, SocialPackets.CrewFull);
                command.CommandText = "SELECT charId FROM characters WHERE charId=@invitee " +
                    "AND crewId=0 AND factionId=0 AND is_deleted=0 FOR UPDATE";
                if (command.ExecuteScalar() == null) return (0, SocialPackets.CrewCurrentMember);
                command.CommandText = "SELECT id FROM crew_members WHERE crew_id=@crew AND char_id=@invitee LIMIT 1 FOR UPDATE";
                if (command.ExecuteScalar() != null) return (0, SocialPackets.CrewCurrentMember);
                command.CommandText = "INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at) " +
                    "VALUES(@crew,@invitee,0,0,NOW())";
                command.ExecuteNonQuery();
                command.Parameters.AddWithValue("@faction", faction);
                command.CommandText = "UPDATE characters SET crewId=@crew,factionId=@faction WHERE charId=@invitee";
                if (command.ExecuteNonQuery() != 1) return (0, SocialPackets.CrewRequestError);
            }

            transaction.Commit();
            return (faction, SocialPackets.ResultOk);
        }
    }
}
