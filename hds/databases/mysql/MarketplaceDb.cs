using System;
using System.Collections.Generic;
using System.Data;
using System.Linq;
using hds.shared;
using MySqlConnector;

namespace hds.databases
{
    /// <summary>
    /// Marketplace and inventory queries for the marketplace. Kept apart from MyWorldDbAccess (own pooled
    /// connections, parameterized SQL) so it does not collide with other work on that class.
    /// Table <c>marketplace</c>: id, category (hex of the 4-byte tag), itemID, purity (item descriptor),
    /// delistPrice, price, charID (seller), charRep, is_sold, created (unix time).
    /// </summary>
    public partial class MarketplaceDb
    {
        private static readonly object IdLock = new object();

        private static MySqlConnection Open()
        {
            var config = Store.config;
            var conn = new MySqlConnection("Server=" + config.dbParams.Host + ";Port=" + config.dbParams.Port +
                                           ";Database=" + config.dbParams.DatabaseName + ";User ID=" +
                                           config.dbParams.Username + ";Password=" + config.dbParams.Password +
                                           ";Pooling=true;");
            conn.Open();
            return conn;
        }

        private static MySqlCommand Cmd(MySqlConnection conn, string sql, params object[] nameValues)
        {
            var cmd = conn.CreateCommand();
            cmd.CommandText = sql;
            for (int i = 0; i + 1 < nameValues.Length; i += 2)
            {
                cmd.Parameters.AddWithValue((string) nameValues[i], nameValues[i + 1]);
            }

            return cmd;
        }

        public static string CategoryKey(UInt32 category) => category.ToString("x8");

        private static MarketListing Read(IDataRecord r)
        {
            return new MarketListing
            {
                Id = Convert.ToUInt32(r["id"]),
                Category = Convert.ToUInt32(Convert.ToString(r["category"]), 16),
                GoId = unchecked((UInt32) Convert.ToInt64(r["itemID"])),
                Descriptor = unchecked((UInt32) Convert.ToInt32(r["purity"])),
                DelistPrice = Convert.ToUInt32(r["delistPrice"]),
                Price = Convert.ToUInt32(r["price"]),
                SellerCharId = Convert.ToUInt32(r["charID"]),
                SellerRep = (byte) Convert.ToInt32(r["charRep"]),
                Sold = Convert.ToInt32(r["is_sold"]) != 0,
                Created = Convert.ToUInt32(r["created"])
            };
        }

        /// <summary>Unsold Browse matches after an exclusive listing ID, in the captured retail order.</summary>
        public List<MarketListing> FindForSale(MarketplaceRequests.Search search, int take)
        {
            var result = new List<MarketListing>();
            var parameters = new List<object>
            {
                "@a", CategoryKey(search.Category & 0x7fffffff), "@b", CategoryKey(search.Category | 0x80000000),
                "@max", search.MaxPrice == 0 ? uint.MaxValue : search.MaxPrice,
                "@after", search.AfterId, "@take", take,
                "@class", unchecked((int)search.ClassData), "@instance", unchecked((int)search.InstanceData)
            };
            string sql = "SELECT * FROM marketplace WHERE is_sold=0 AND category IN (@a,@b) AND price<=@max AND id>@after " +
                "AND (@class=0 OR itemID=@class) AND (@instance=0 OR purity=@instance)";
            var nonTradeable = DataMining.NonTradeableGoids;
            if (nonTradeable.Count > 0)
            {
                var names = new string[nonTradeable.Count];
                for (int i = 0; i < names.Length; i++)
                {
                    names[i] = "@blockedItem" + i;
                    parameters.Add(names[i]);
                    parameters.Add(nonTradeable[i]);
                }
                sql += " AND itemID NOT IN (" + string.Join(",", names) + ")";
            }
            var excluded = search.BannedOrganizations.Distinct().ToArray();
            if (excluded.Length > 0)
            {
                var names = new string[excluded.Length];
                for (int i = 0; i < excluded.Length; i++)
                {
                    names[i] = "@org" + i;
                    parameters.Add(names[i]);
                    parameters.Add(excluded[i]);
                }
                sql += " AND charRep NOT IN (" + string.Join(",", names) + ")";
            }
            using (var conn = Open())
            using (var cmd = Cmd(conn, sql + " ORDER BY id LIMIT @take", parameters.ToArray()))
            using (var r = cmd.ExecuteReader())
            {
                while (r.Read())
                {
                    result.Add(Read(r));
                }
            }

            return result;
        }

        public List<MarketListing> FindBySeller(UInt32 charId, UInt32 afterId, int take)
        {
            var result = new List<MarketListing>();
            using (var conn = Open())
            using (var cmd = Cmd(conn,
                "SELECT * FROM marketplace WHERE charID=@c AND is_sold=0 AND id>@after ORDER BY id LIMIT @take",
                "@c", charId, "@after", afterId, "@take", take))
            using (var r = cmd.ExecuteReader())
            {
                while (r.Read())
                {
                    result.Add(Read(r));
                }
            }

            return result;
        }

        public MarketListing Find(UInt32 listingId)
        {
            using (var conn = Open())
            using (var cmd = Cmd(conn, "SELECT * FROM marketplace WHERE id = @id", "@id", (long) listingId))
            using (var r = cmd.ExecuteReader())
            {
                return r.Read() ? Read(r) : null;
            }
        }

        /// <summary>The item in one of the player's inventory slots (goid 0 when empty).</summary>
        public void GetInventoryItem(UInt32 charId, UInt16 slot, out UInt32 goId, out UInt32 purity)
        {
            goId = 0;
            purity = 0;
            using (var conn = Open())
            using (var cmd = Cmd(conn, "SELECT goid, purity FROM inventory WHERE charId = @c AND slot = @s LIMIT 1",
                       "@c", (long) charId, "@s", (int) slot))
            using (var r = cmd.ExecuteReader())
            {
                if (r.Read())
                {
                    goId = Convert.ToUInt32(Convert.ToInt64(r.GetValue(0)));
                    purity = unchecked((UInt32) Convert.ToInt32(r.GetValue(1)));
                }
            }
        }

        /// <summary>Items in the stack at that slot (the count column; 0 and 1 both mean a single item).</summary>
        public int GetInventoryCount(UInt32 charId, UInt16 slot)
        {
            using (var conn = Open())
            using (var cmd = Cmd(conn, "SELECT count FROM inventory WHERE charId = @c AND slot = @s LIMIT 1",
                       "@c", (long) charId, "@s", (int) slot))
            {
                object value = cmd.ExecuteScalar();
                return value == null || value is DBNull ? 0 : Convert.ToInt32(value);
            }
        }

        public void RemoveInventoryItem(UInt32 charId, UInt16 slot)
        {
            using (var conn = Open())
            {
                Cmd(conn, "DELETE FROM inventory WHERE charId = @c AND slot = @s LIMIT 1", "@c", (long) charId, "@s", (int) slot)
                    .ExecuteNonQuery();
            }
        }

        public void AddInventoryItem(UInt32 charId, UInt16 slot, UInt32 goId, UInt32 purity)
        {
            using (var conn = Open())
            {
                Cmd(conn, "INSERT INTO inventory (charId, goid, slot, count, purity, created) VALUES (@c, @g, @s, 0, @p, NOW())",
                    "@c", (long) charId, "@g", (long) goId, "@s", (int) slot, "@p", unchecked((int) purity)).ExecuteNonQuery();
            }
        }

        /// <summary>Credits an offline seller (the online case goes through the player's live info).</summary>
        public void AddCash(UInt32 charId, UInt32 amount)
        {
            using (var conn = Open())
            {
                Cmd(conn, "UPDATE characters SET cash = cash + @a WHERE charId = @c", "@a", (long) amount, "@c", (long) charId)
                    .ExecuteNonQuery();
            }
        }
    }
}
