using System;
using System.Collections.Generic;
using hds.world.Structures;
using MySqlConnector;

namespace hds.databases
{
    public partial class MyWorldDbAccess
    {
        public (uint Status, ushort Rank) ChangeFactionRank(uint captain, uint crew, uint faction, uint targetCrew, bool promote)
        {
            if (faction == 0 || crew == 0) return (SocialPackets.FactionPromoterNotFound, 0);

            using var connection = new MySqlConnection(connectionString);
            connection.Open();
            using var transaction = connection.BeginTransaction();
            using var command = new MySqlCommand(null, connection, transaction);
            command.Parameters.AddWithValue("@captain", captain);
            command.Parameters.AddWithValue("@crew", crew);
            command.Parameters.AddWithValue("@faction", faction);
            command.Parameters.AddWithValue("@target", targetCrew);

            // Lock the faction row first so concurrent rank changes serialize cleanly before locking crews.
            command.CommandText = "SELECT master_player_handle FROM factions WHERE id=@faction " +
                "AND (deleted_at IS NULL OR deleted_at < '1971-01-01') FOR UPDATE";
            string factionLeader;
            using (var row = command.ExecuteReader())
            {
                if (!row.Read()) return (SocialPackets.FactionPromoterNotFound, 0);
                factionLeader = row.GetString(0);
            }

            command.CommandText = "SELECT handle FROM characters WHERE charId=@captain AND crewId=@crew " +
                "AND factionId=@faction AND is_deleted=0 FOR UPDATE";
            string captainHandle;
            using (var row = command.ExecuteReader())
            {
                if (!row.Read()) return (SocialPackets.FactionPromoterNotFound, 0);
                captainHandle = row.GetString(0);
            }

            // Lock all active crews of the faction in deterministic order to enforce the rank pyramid atomically.
            command.CommandText = "SELECT id,faction_rank,master_player_handle FROM crews WHERE faction_id=@faction " +
                "AND (deleted_at IS NULL OR deleted_at < '1971-01-01') ORDER BY id FOR UPDATE";
            var allCrewRanks = new List<ushort>();
            bool foundActor = false;
            bool foundTarget = false;
            ushort actorRank = 0;
            ushort targetRank = 0;
            using (var row = command.ExecuteReader())
            {
                while (row.Read())
                {
                    uint rowCrewId = unchecked((uint)row.GetInt32(0));
                    string rowMaster = row.GetString(2);
                    ushort effective = FactionRanks.Effective(unchecked((ushort)row.GetInt16(1)),
                        string.Equals(rowMaster, factionLeader, StringComparison.OrdinalIgnoreCase));
                    allCrewRanks.Add(effective);

                    if (rowCrewId == crew && string.Equals(rowMaster, captainHandle, StringComparison.OrdinalIgnoreCase))
                    {
                        foundActor = true;
                        actorRank = effective;
                    }

                    if (rowCrewId == targetCrew)
                    {
                        foundTarget = true;
                        targetRank = effective;
                    }
                }
            }

            if (!foundActor) return (SocialPackets.FactionPromoterNotFound, 0);
            if (!foundTarget) return (SocialPackets.FactionPromoteeNotFound, 0);

            uint status = FactionRanks.Change(actorRank, targetRank, promote, allCrewRanks, out ushort rank);
            if (status != SocialPackets.ResultOk) return (status, 0);

            command.Parameters.AddWithValue("@rank", rank);
            command.CommandText = "UPDATE crews SET faction_rank=@rank WHERE id=@target AND faction_id=@faction";
            if (command.ExecuteNonQuery() != 1) return (SocialPackets.FactionPromoteeNotFound, 0);

            transaction.Commit();
            return (SocialPackets.ResultOk, rank);
        }
    }
}
