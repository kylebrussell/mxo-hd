using System;
using MySqlConnector;
namespace hds.databases
{
    public partial class MyWorldDbAccess
    {
        /// <summary>Compare the selected row and atomically remove it and credit the signed-INT account.</summary>
        public InventoryPayout ExchangeInventoryForInfo(uint character,ushort slot,uint expectedGoid,int expectedCount,uint quote)
        {
            if(!Crafting.IsBagSlot(slot)||expectedGoid==0)return null;
            // Inventory and characters are converted by the existing startup migrations before listeners open.
            using var connection=new MySqlConnection(connectionString);connection.Open();
            using var tx=connection.BeginTransaction();using var c=connection.CreateCommand();c.Transaction=tx;
            c.Parameters.AddWithValue("@char",character);c.Parameters.AddWithValue("@slot",slot);
            c.Parameters.AddWithValue("@goid",expectedGoid);c.Parameters.AddWithValue("@count",Math.Max(1,expectedCount));
            c.CommandText="DELETE FROM inventory WHERE charId=@char AND slot=@slot AND goid=@goid AND GREATEST(count,1)=@count LIMIT 1";
            if(c.ExecuteNonQuery()!=1)return null;
            c.CommandText="SELECT cash FROM characters WHERE charId=@char FOR UPDATE";
            object raw=c.ExecuteScalar();if(raw==null||raw==DBNull.Value)return null;
            return CommitInventoryPayout(c, tx, Convert.ToInt64(raw), quote);
        }

        public InventoryPayout RecycleStorageCode(uint character, ushort slot, out uint status)
        {
            status = CentralStorage.InvalidStorageLocation;
            if (!CentralStorage.IsStorageSlot(slot)) return null;

            using var connection = new MySqlConnection(connectionString);
            connection.Open();
            using var tx = connection.BeginTransaction();
            using var command = new MySqlCommand("SELECT cash FROM characters WHERE charId=@char FOR UPDATE", connection, tx);
            command.Parameters.AddWithValue("@char", character);
            object raw = command.ExecuteScalar();
            status = CentralStorage.InvalidTransaction;
            if (raw == null || raw == DBNull.Value) return null;

            command.Parameters.AddWithValue("@slot", slot);
            command.CommandText = "SELECT id,ability_id,level,is_loaded FROM char_abilities WHERE char_id=@char AND slot=@slot FOR UPDATE";
            uint id, value;
            int level;
            using (var rows = command.ExecuteReader())
            {
                status = CentralStorage.StorageEmpty;
                if (!rows.Read()) return null;
                status = CentralStorage.InvalidStorageItem;
                id = rows.GetUInt32(0);
                if (!AbilityAcquisition.TryDescriptor(rows.GetInt64(1), out value) || rows.GetBoolean(3)) return null;
                level = rows.GetInt32(2);
                if (rows.Read()) return null;
            }

            uint goid = CodeStorage.GoidOf(value);
            bool validCode = CodeStorage.IsCode(value)
                ? goid != 0 && (value & 127u) == 0 && level >= 0 && level < CodeStorage.MaxCount
                : OrdinaryItemCode.Valid(value, level) && OrdinaryItemCode.CanMaterialize(CraftingRules.Find(goid));
            if (!validCode) return null;

            command.Parameters.AddWithValue("@id", id);
            command.CommandText = "DELETE FROM char_abilities WHERE id=@id";
            status = CentralStorage.InvalidTransaction;
            if (command.ExecuteNonQuery() != 1) return null;
            var payout = CommitInventoryPayout(command, tx, Convert.ToInt64(raw), VendorPricing.GetRecyclePrice(goid));
            if (payout != null) status = CentralStorage.Success;
            return payout;
        }

        private static InventoryPayout CommitInventoryPayout(MySqlCommand command, MySqlTransaction tx, long balance, uint quote)
        {
            uint cash = VendorTrading.Credit(balance, quote, out uint credited);
            if (cash != balance)
            {
                command.Parameters.AddWithValue("@cash", cash);
                command.CommandText = "UPDATE characters SET cash=@cash WHERE charId=@char";
                if (command.ExecuteNonQuery() != 1) return null;
            }
            tx.Commit();
            return new InventoryPayout { Cash = cash, Credited = credited };
        }
    }
}
