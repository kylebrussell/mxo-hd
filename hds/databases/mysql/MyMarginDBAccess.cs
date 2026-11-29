using System;
using System.Collections;
using System.Collections.Generic;
using System.Data;
using System.Linq;
using System.Text;
using hds.databases.Entities;
using Microsoft.EntityFrameworkCore;
using MySqlConnector;

using hds.databases.interfaces;
using hds.shared;

namespace hds.databases{

    public partial class MyMarginDBAccess : IMarginDBHandler{

        private static readonly HashSet<string> AllowedRsiColumns = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "sex", "body", "hat", "face", "shirt", "coat", "pants", "shoes",
            "gloves", "glasses", "hair", "facialdetail", "shirtcolor", "pantscolor",
            "coatcolor", "shoecolor", "glassescolor", "haircolor", "skintone",
            "tattoo", "facialdetailcolor", "leggins"
        };

        internal static bool IsAllowedRsiColumn(string field)
        {
            return !string.IsNullOrEmpty(field) && AllowedRsiColumns.Contains(field);
        }

		private readonly string connectionString;
		
		public MyMarginDBAccess() : this(MyAuthDBAccess.BuildConnectionString(Store.config.dbParams))
		{
		}

		internal MyMarginDBAccess(string connectionString)
		{
			this.connectionString = connectionString ?? throw new ArgumentNullException(nameof(connectionString));
		}

        public Character GetCharInfo(int charId)
        {
	        using (var connection = new MySqlConnection(connectionString))
	        {
		        connection.Open();
		        using (var cmd = connection.CreateCommand())
		        {
			        cmd.CommandText =
				        "SELECT charId, userId, worldId, status, handle, firstName, lastName, background, " +
				        "x, y, z, rotation, healthC, healthM, innerStrC, innerStrM, level, profession, trait_id, " +
				        "alignment, pvpflag, conquest_points, exp, cash, repMero, repMachine, repNiobe, repEPN, " +
				        "repCYPH, repGM, repZion, district, districtId, factionId, crewId, is_deleted, is_online, created " +
				        "FROM characters WHERE charId = @charId LIMIT 2";
			        cmd.Parameters.AddWithValue("@charId", (ulong)charId);
			        using (var reader = cmd.ExecuteReader())
			        {
				        if (!reader.Read()) return null;
				        var character = new Character
				        {
					        CharId = reader.GetUInt64(0),
					        UserId = reader.GetUInt32(1),
					        WorldId = reader.GetUInt16(2),
					        Status = reader.GetByte(3),
					        Handle = reader.IsDBNull(4) ? "" : reader.GetString(4),
					        FirstName = reader.IsDBNull(5) ? "" : reader.GetString(5),
					        LastName = reader.IsDBNull(6) ? "" : reader.GetString(6),
					        Background = reader.IsDBNull(7) ? "" : reader.GetString(7),
					        X = reader.GetFloat(8),
					        Y = reader.GetFloat(9),
					        Z = reader.GetFloat(10),
					        Rotation = reader.GetInt32(11),
					        HealthC = reader.GetInt32(12),
					        HealthM = reader.GetInt32(13),
					        InnerStrC = reader.GetInt32(14),
					        InnerStrM = reader.GetInt32(15),
					        Level = reader.GetInt32(16),
					        Profession = reader.GetInt16(17),
					        TraitId = reader.IsDBNull(18) ? (uint?)null : reader.GetUInt32(18),
					        Alignment = reader.GetInt16(19),
					        Pvpflag = reader.GetInt16(20),
					        ConquestPoints = reader.GetInt32(21),
					        Exp = reader.GetInt32(22),
					        Cash = reader.GetInt32(23),
					        RepMero = reader.GetInt32(24),
					        RepMachine = reader.GetInt32(25),
					        RepNiobe = reader.GetInt32(26),
					        RepEpn = reader.GetInt32(27),
					        RepCyph = reader.GetInt32(28),
					        RepGm = reader.GetInt32(29),
					        RepZion = reader.GetInt32(30),
					        District = reader.IsDBNull(31) ? "" : reader.GetString(31),
					        DistrictId = reader.GetUInt32(32),
					        FactionId = reader.GetUInt32(33),
					        CrewId = reader.GetUInt32(34),
					        IsDeleted = reader.GetInt32(35),
					        IsOnline = reader.GetSByte(36),
					        Created = reader.IsDBNull(37) ? default : reader.GetDateTime(37)
				        };
				        if (reader.Read()) throw new InvalidOperationException("Multiple characters matched charId " + charId);
				        return character;
			        }
		        }
	        }
        }

        public Rsivalue LoadAppearance(int charId)
        {
            using (var connection = new MySqlConnection(connectionString))
            {
                connection.Open();
                using (var cmd = connection.CreateCommand())
                {
                    cmd.CommandText =
                        "SELECT charid, sex, body, hat, face, shirt, coat, pants, shoes, gloves, glasses, hair, " +
                        "facialdetail, shirtcolor, pantscolor, coatcolor, shoecolor, glassescolor, haircolor, " +
                        "skintone, tattoo, facialdetailcolor, leggins FROM rsivalues WHERE charid = @charId LIMIT 2";
                    cmd.Parameters.AddWithValue("@charId", charId);
                    using (var reader = cmd.ExecuteReader())
                    {
                        if (!reader.Read()) return null;
                        var rsi = new Rsivalue
                        {
                            Charid = reader.GetInt16(0),
                            Sex = reader.GetInt16(1),
                            Body = reader.GetInt16(2),
                            Hat = reader.GetInt16(3),
                            Face = reader.GetInt16(4),
                            Shirt = reader.GetInt16(5),
                            Coat = reader.GetInt16(6),
                            Pants = reader.GetInt16(7),
                            Shoes = reader.GetInt16(8),
                            Gloves = reader.GetInt16(9),
                            Glasses = reader.GetInt16(10),
                            Hair = reader.GetInt16(11),
                            Facialdetail = reader.GetInt16(12),
                            Shirtcolor = reader.GetInt16(13),
                            Pantscolor = reader.GetInt16(14),
                            Coatcolor = reader.GetInt16(15),
                            Shoecolor = reader.GetInt16(16),
                            Glassescolor = reader.GetInt16(17),
                            Haircolor = reader.GetInt16(18),
                            Skintone = reader.GetInt16(19),
                            Tattoo = reader.GetInt16(20),
                            Facialdetailcolor = reader.GetInt16(21),
                            Leggins = reader.GetInt16(22)
                        };
                        if (reader.Read()) throw new InvalidOperationException("Multiple rsivalues matched charId " + charId);
                        return rsi;
                    }
                }
            }
        }

        public List<MarginInventoryItem> LoadInventory(int charId)
        {
	        List<MarginInventoryItem> inventory = new List<MarginInventoryItem>();
	        using (var connection = new MySqlConnection(connectionString))
	        {
		        connection.Open();
		        using (var cmd = connection.CreateCommand())
		        {
			        cmd.CommandText = "SELECT goid, purity, count, slot FROM inventory WHERE charId = @charId";
			        cmd.Parameters.AddWithValue("@charId", (ulong)charId);
			        using (var reader = cmd.ExecuteReader())
			        {
				        while (reader.Read())
				        {
					        MarginInventoryItem item = new MarginInventoryItem();
					        item.setItemID(unchecked((uint)reader.GetInt64(0)));
					        item.setPurity(unchecked((UInt16)reader.GetInt32(1)));
					        item.setAmount(unchecked((UInt16)reader.GetInt32(2)));
					        item.setSlot(reader.GetByte(3));
					        inventory.Add(item);
				        }
			        }
		        }
	        }
	        return inventory;
        }

        public string LoadAllHardlines()
        {
	        StringBuilder hexpacket = new StringBuilder(512);
	        using (var connection = new MySqlConnection(connectionString))
	        {
		        connection.Open();
		        using (var cmd = connection.CreateCommand())
		        {
			        cmd.CommandText = "SELECT DistrictId, HardLineId FROM data_hardlines";
			        using (var reader = cmd.ExecuteReader())
			        {
				        while (reader.Read())
				        {
					        UInt16 districtId = reader.GetUInt16(0);
					        UInt16 hardLineId = reader.GetUInt16(1);
					        string districtHex = StringUtils.bytesToString_NS(NumericalUtils.uint16ToByteArrayShort(districtId));
					        string hardlineHex = StringUtils.bytesToString_NS(NumericalUtils.uint16ToByteArray(hardLineId, 1));
					        hexpacket.Append(districtHex).Append(hardlineHex).Append("0000");
				        }
			        }
		        }
	        }
	        return hexpacket.ToString();
        }

        public List<MarginAbilityItem> LoadAbilities(int charId)
        {
	        List<MarginAbilityItem> abilities = new List<MarginAbilityItem>();
	        using (var connection = new MySqlConnection(connectionString))
	        {
		        connection.Open();
		        using (var cmd = connection.CreateCommand())
		        {
			        cmd.CommandText = "SELECT slot, ability_id, level, is_loaded FROM char_abilities WHERE char_id = @charId AND slot < @firstSlot ORDER BY slot";
			        cmd.Parameters.AddWithValue("@charId", (uint)charId);
			        cmd.Parameters.AddWithValue("@firstSlot", (int)CharacterAttributes.FirstSlot);
			        using (var reader = cmd.ExecuteReader())
			        {
				        while (reader.Read())
				        {
					        MarginAbilityItem ability = new MarginAbilityItem();
					        ability.setSlot(unchecked((ushort)reader.GetInt32(0)));
					        ability.setAbilityID(unchecked((Int32)reader.GetInt64(1)));
					        ability.setLevel(unchecked((UInt16)reader.GetUInt32(2)));
					        ability.setLoaded(reader.GetBoolean(3));
					        abilities.Add(ability);
				        }
			        }
		        }
	        }
	        return abilities;
        }


        public UInt32 getNewCharnameID(string handle, UInt32 userId)
        {
	        using (var connection = new MySqlConnection(connectionString))
	        {
		        connection.Open();
		        using (var cmd = connection.CreateCommand())
		        {
			        cmd.CommandText = "SELECT charId FROM characters WHERE handle = @handle AND is_deleted = 0 LIMIT 1";
			        cmd.Parameters.AddWithValue("@handle", handle ?? "");
			        object existing = cmd.ExecuteScalar();
			        if (existing != null && existing != DBNull.Value && Convert.ToUInt64(existing) != 0)
			        {
				        return 0;
			        }
		        }
	        }

	        return CreateNewCharacter(handle, userId, 1);
		}
		
        public UInt32 CreateNewCharacter(string handle,UInt32 userid,UInt32 worldId)=>ReserveCharacter(handle,userid,worldId);

        public void updateCharacter(string firstName, string lastName, string background, UInt32 charID)
        {
            using (var connection = new MySqlConnection(connectionString))
            {
                connection.Open();
                using (var cmd = connection.CreateCommand())
                {
                    cmd.CommandText = "UPDATE characters SET firstName = @firstName, lastName = @lastName, background = @background WHERE charid = @charId";
                    cmd.Parameters.AddWithValue("@firstName", firstName ?? "");
                    cmd.Parameters.AddWithValue("@lastName", lastName ?? "");
                    cmd.Parameters.AddWithValue("@background", background ?? "");
                    cmd.Parameters.AddWithValue("@charId", charID);
                    cmd.ExecuteNonQuery();
                }
            }
        }


        public void updateRSIValue(string field, string value, UInt32 charID)
        {
            if (!IsAllowedRsiColumn(field))
            {
                throw new ArgumentException("Unknown RSI column: " + field, nameof(field));
            }
            using (var connection = new MySqlConnection(connectionString))
            {
                connection.Open();
                using (var cmd = connection.CreateCommand())
                {
                    cmd.CommandText = "UPDATE rsivalues SET `" + field + "` = @value WHERE charid = @charId";
                    cmd.Parameters.AddWithValue("@value", value);
                    cmd.Parameters.AddWithValue("@charId", charID);
                    cmd.ExecuteNonQuery();
                }
            }
        }

        /// <summary>A new character's starting health, inner strength and attributes (retail level 1 values).</summary>
        public void SetStartingStats(UInt32 charID)
        {
            UInt16 health = PlayerProgression.MaxHealthAtLevel(1);
            UInt16 innerStrength = PlayerProgression.MaxInnerStrengthAtLevel(1);
            using (var connection = new MySqlConnection(connectionString))
            {
                connection.Open();
                using (var cmd = connection.CreateCommand())
                {
                    cmd.CommandText = "UPDATE characters SET healthC = @health, healthM = @health, innerStrC = @innerStrength, innerStrM = @innerStrength WHERE charId = @charId";
                    cmd.Parameters.AddWithValue("@health", health);
                    cmd.Parameters.AddWithValue("@innerStrength", innerStrength);
                    cmd.Parameters.AddWithValue("@charId", charID);
                    cmd.ExecuteNonQuery();
                }
            }

            SetStartingAttributes(charID);
        }

        public void SetStartingAttributes(UInt32 charID)
        {
            uint? trait=GetCharInfo(checked((int)charID))?.TraitId;
            CharacterPersonality.Resolve(trait);
            foreach (byte attribute in CharacterAttributes.All)
            {
                addAbility(CharacterAttributes.RowValueOf(attribute), CharacterAttributes.SlotOf(attribute), charID, CharacterAttributes.BaseValue(attribute,trait), 0);
            }
        }

        public Dictionary<byte, UInt16> LoadCharacterAttributes(int charId)
        {
            var rows = new List<AttributeAllocation.Row>(5);
            using (var connection = new MySqlConnection(connectionString))
            {
                connection.Open();
                using (var cmd = connection.CreateCommand())
                {
                    cmd.CommandText = "SELECT id, slot, ability_id, level FROM char_abilities WHERE char_id = @charId AND slot IN (598,599,601,602,604) ORDER BY id";
                    cmd.Parameters.AddWithValue("@charId", (uint)charId);
                    using (var reader = cmd.ExecuteReader())
                    {
                        while (reader.Read())
                        {
                            rows.Add(new AttributeAllocation.Row(
                                reader.GetUInt32(0),
                                reader.GetInt32(1),
                                reader.GetInt64(2),
                                reader.GetUInt32(3)));
                        }
                    }
                }
            }
            return AttributeAllocation.ReadValues(rows);
        }

        public void addAbility(Int32 abilityID, UInt16 slotID, UInt32 charID, UInt16 level, UInt16 is_loaded)
        {
            using (var connection = new MySqlConnection(connectionString))
            {
                connection.Open();
                using (var cmd = connection.CreateCommand())
                {
                    cmd.CommandText = "INSERT INTO char_abilities SET char_id = @charId, slot = @slotId, ability_id = @abilityId, level = @level, is_loaded = @isLoaded, added = NOW()";
                    cmd.Parameters.AddWithValue("@charId", charID);
                    cmd.Parameters.AddWithValue("@slotId", slotID);
                    cmd.Parameters.AddWithValue("@abilityId", abilityID);
                    cmd.Parameters.AddWithValue("@level", level);
                    cmd.Parameters.AddWithValue("@isLoaded", is_loaded);
                    cmd.ExecuteNonQuery();
                }
            }
        }


	    public void AddItemToSlot(UInt32 itemGoId, ushort slotId, UInt32 charId)
	    {

		    // Faster way instead of checking on every item type 
		    if (itemGoId != 0 && slotId != 0 && charId != 0)
		    {
			    using (var connection = new MySqlConnection(connectionString))
			    {
				    connection.Open();
				    using (var cmd = connection.CreateCommand())
				    {
					    cmd.CommandText = "INSERT INTO inventory SET charId = @charId, goid = @goid, slot = @slot, created = NOW()";
					    cmd.Parameters.AddWithValue("@charId", charId);
					    cmd.Parameters.AddWithValue("@goid", itemGoId);
					    cmd.Parameters.AddWithValue("@slot", slotId);
					    cmd.ExecuteNonQuery();
				    }
			    }
		    }
	    }

	    public void deleteCharacter(UInt64 charId)
        {
            // This is a "soft-delete" Method. The Data wouldnt be deleted but will be invisible to the users.
            using (var connection = new MySqlConnection(connectionString))
            {
                connection.Open();
                using (var cmd = connection.CreateCommand())
                {
                    cmd.CommandText = "UPDATE characters SET is_deleted = 1 WHERE charId = @charId";
                    cmd.Parameters.AddWithValue("@charId", charId);
                    cmd.ExecuteNonQuery();
                }
            }
        }
	}
}
