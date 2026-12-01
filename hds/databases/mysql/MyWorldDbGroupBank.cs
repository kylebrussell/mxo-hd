using System;
using MySqlConnector;

namespace hds.databases
{
    public partial class MyWorldDbAccess
    {
        public (uint Cash, string Refusal) TransferGroupMoney(uint character, byte type, uint groupId, uint amount, bool deposit)
        {
            const string unavailable = "That group bank is no longer available to you.";
            bool faction = type == SocialPackets.GroupFaction;
            if (groupId == 0 || (!faction && type != SocialPackets.GroupCrew)) return (0, unavailable);
            if (amount == 0) return (0, "Enter an amount greater than zero.");

            using var connection = new MySqlConnection(connectionString);
            connection.Open();
            using var tx = connection.BeginTransaction();
            using var command = new MySqlCommand(null, connection, tx);
            string bankTable = faction ? "factions" : "crews";
            command.CommandText = "SELECT cash,handle,crewId,factionId FROM characters WHERE charId=@char AND is_deleted=0 FOR UPDATE";
            command.Parameters.AddWithValue("@char", character);
            long cash;
            string actorHandle;
            uint charCrewId;
            uint charFactionId;
            using (var row = command.ExecuteReader())
            {
                if (!row.Read()) return (0, unavailable);
                cash = row.GetInt32(0);
                actorHandle = row.IsDBNull(1) ? "" : row.GetString(1);
                charCrewId = Convert.ToUInt32(row.GetValue(2));
                charFactionId = Convert.ToUInt32(row.GetValue(3));
            }
            if ((faction ? charFactionId : charCrewId) != groupId) return (0, unavailable);

            long bank;
            command.Parameters.AddWithValue("@group", groupId);
            if (faction)
            {
                // Keep lock order characters -> crews -> factions consistent with rank/leave/eject transactions.
                string crewMaster = "";
                uint crewFactionId = 0;
                ushort crewRank = 0;
                if (!deposit)
                {
                    if (charCrewId == 0)
                        return (0, "Only a rank 1 crew captain can withdraw from the faction bank.");
                    command.Parameters.AddWithValue("@crew", charCrewId);
                    command.CommandText = "SELECT master_player_handle,faction_id,faction_rank FROM crews " +
                        "WHERE id=@crew AND (deleted_at IS NULL OR deleted_at < '1971-01-01') FOR UPDATE";
                    using (var row = command.ExecuteReader())
                    {
                        if (!row.Read()) return (0, unavailable);
                        crewMaster = row.IsDBNull(0) ? "" : row.GetString(0);
                        crewFactionId = Convert.ToUInt32(row.GetValue(1));
                        crewRank = unchecked((ushort)row.GetInt16(2));
                    }
                    if (crewFactionId != groupId) return (0, unavailable);
                }

                command.CommandText = "SELECT money,master_player_handle FROM factions " +
                    "WHERE id=@group AND (deleted_at IS NULL OR deleted_at < '1971-01-01') FOR UPDATE";
                string factionMaster;
                using (var row = command.ExecuteReader())
                {
                    if (!row.Read()) return (0, unavailable);
                    bank = Convert.ToInt64(row.GetValue(0));
                    factionMaster = row.IsDBNull(1) ? "" : row.GetString(1);
                }
                if (!deposit && !FCHandler.CanWithdrawFromFactionBank(actorHandle, crewMaster, crewRank, factionMaster))
                    return (0, "Only a rank 1 crew captain can withdraw from the faction bank.");
            }
            else
            {
                command.CommandText = "SELECT money,master_player_handle FROM crews " +
                    "WHERE id=@group AND (deleted_at IS NULL OR deleted_at < '1971-01-01') FOR UPDATE";
                string crewMaster;
                using (var row = command.ExecuteReader())
                {
                    if (!row.Read()) return (0, unavailable);
                    bank = Convert.ToInt64(row.GetValue(0));
                    crewMaster = row.IsDBNull(1) ? "" : row.GetString(1);
                }
                if (!deposit)
                {
                    bool isCaptain = false, isFirstMate = false;
                    command.CommandText = "SELECT is_captain,is_first_mate FROM crew_members " +
                        "WHERE crew_id=@group AND char_id=@char LIMIT 1 FOR UPDATE";
                    using (var row = command.ExecuteReader())
                    {
                        if (row.Read())
                        {
                            isCaptain = row.GetBoolean(0);
                            isFirstMate = row.GetBoolean(1);
                        }
                    }
                    if (!FCHandler.CanWithdrawFromCrewBank(actorHandle, crewMaster, isCaptain, isFirstMate))
                        return (0, "Only the crew captain or first mate can withdraw from the crew bank.");
                }
            }

            if (cash < 0 || bank < 0) return (0, "The transfer could not be saved. Your information was kept.");
            if (!FCHandler.CanMoveMoney(deposit, cash, bank, amount))
                return (0, deposit ? "You do not have that much information." : "The bank does not hold that much information.");

            cash += deposit ? -(long)amount : amount;
            bank += deposit ? amount : -(long)amount;
            if (cash > int.MaxValue || bank > (faction ? (long)int.MaxValue : uint.MaxValue))
                return (0, "The destination cannot hold that much information.");

            command.CommandText = "UPDATE " + bankTable + " SET money=@bank WHERE id=@group";
            command.Parameters.AddWithValue("@bank", bank);
            if (command.ExecuteNonQuery() != 1) return (0, unavailable);
            command.CommandText = "UPDATE characters SET cash=@cash WHERE charId=@char";
            command.Parameters.AddWithValue("@cash", cash);
            if (command.ExecuteNonQuery() != 1) return (0, unavailable);
            tx.Commit();
            return ((uint)cash, null);
        }
    }
}
