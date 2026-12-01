using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;

namespace hds
{
    /// <summary>
    /// Singleton items: a player may hold only one (docs/ITEM-SINGLETONS.md). The client checks InvItem/Singleton
    /// (625f1c10, string at 6288c98c) against what the player already owns before buying (622014d0), and its string table
    /// holds the refusals 0x80000087/88/89. data/singleton_items.json is extracted from the GOB
    /// (research/items/extract_stackable.py).
    /// </summary>
    public static class ItemRules
    {
        /// <summary>Client strings 0x80000088, 0x80000087 and 0x80000089.</summary>
        public const string AlreadyHaveSingleton = "You already have one of that Singleton item.";
        public const string PartnerHasSingleton = "Your trade partner already has a singleton that you are trading to them.";
        public const string CollectorDuplicateSingleton = "Collector trade failed because it would give you a duplicate Singleton.";

        private static readonly Lazy<HashSet<uint>> singletons = new Lazy<HashSet<uint>>(Load);

        public static bool IsSingleton(uint goid) => singletons.Value.Contains(goid);

        private static HashSet<uint> Load()
        {
            var set = new HashSet<uint>();
            try
            {
                string path = DataLoader.DataPath("singleton_items.json");
                if (!File.Exists(path)) return set;
                using var document = JsonDocument.Parse(File.ReadAllText(path));
                foreach (var goid in document.RootElement.GetProperty("singleton").EnumerateArray()) set.Add(goid.GetUInt32());
            }
            catch (Exception error)
            {
                Output.WriteDebugLog("[ITEMS] singleton_items.json not loaded: " + error.Message);
            }
            return set;
        }
    }
}
