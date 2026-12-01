using System;
using System.Collections.Generic;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Stacked inventory items (Code Bits, code fragments, pills). Retail keeps a stack's size as
    /// (count - 1) * 4:
    /// <list type="bullet">
    /// <item>in the item add <c>5e &lt;slot&gt; &lt;goid&gt; 00 00 &lt;amount&gt; &lt;type&gt; 01</c>, e.g. a marketplace stack of 20 Code
    /// Bit 8 <c>5e 44 00 ab 1c 00 00 00 00 4c 00 01</c> (luizoe_recursion1 line 409; it sold for 20,000, 9 for 9,000 with
    /// amount 20, 4 for 4,000 with amount 0c);</item>
    /// <item>in the stack update <c>69 01 &lt;slot u32&gt; &lt;(count - 1) * 4 u32&gt;</c>: buying Icy Snowballs one at a time
    /// (RajkoPacketsNearTheEnd_PacketsMovingAroundDowntown 20240-20374) sent 5e with amount 00, then 69 01 36 00 00 00
    /// with 04, 08, 0c, ...; using an Oracle cookie from a stack sent 69 01 instead of 5f.</item>
    /// </list>
    /// The database <c>inventory.count</c> holds the number of items; 0 (every older row) means one.
    /// </summary>
    public static class ItemStacks
    {
        /// <summary>
        /// At most 32: the client reads a stack's size as ((descriptor &gt;&gt; 18) &amp; 31) + 1 at every site that decodes it
        /// (16 shr 0x12 / and 0x1f pairs, e.g. 621db73c), so a 33rd item would show as 1 (docs/ITEM-STACKS.md).
        /// </summary>
        public const int MaxStack = 32;

        public static int CountFromDb(int dbCount)
        {
            return Math.Max(1, dbCount);
        }

        /// <summary>The 5e / margin-inventory amount byte for a stack of <paramref name="count"/>.</summary>
        public static byte AmountByte(int count)
        {
            int clamped = Math.Min(MaxStack, Math.Max(1, count));
            return (byte)((clamped - 1) << 2);
        }

        /// <summary><c>69 01 &lt;slot u32&gt; &lt;(count - 1) * 4 u32&gt;</c></summary>
        public static byte[] BuildStackCount(UInt16 slot, int count)
        {
            PacketContent pak = new PacketContent();
            pak.AddByte(0x69);
            pak.AddByte(0x01);
            pak.AddUint32(slot, 1);
            pak.AddUint32((UInt32)((Math.Max(1, count) - 1) << 2), 1);
            return pak.ReturnFinalPacket();
        }

        /// <summary>Code Bits, code fragments and consumables stack; everything else takes a slot each.</summary>
        /// <summary>
        /// The client's own rule (isStackable 625d9f90): InvItem/IsAConsumable, a CodeFragment component, or
        /// InvItem/IsStackable, extracted from the GOB into data/stackable_items.json (research/items/extract_stackable.py).
        /// Without that file the older hand list below applies.
        /// </summary>
        public static bool IsStackable(UInt32 goid)
        {
            var client = clientStackable.Value;
            if (client != null) return client.Contains(goid) || ConsumableItems.Items.ContainsKey(goid);
            return LegacyStackable(goid);
        }

        private static readonly Lazy<HashSet<UInt32>> clientStackable = new Lazy<HashSet<UInt32>>(LoadClientStackable);

        private static HashSet<UInt32> LoadClientStackable()
        {
            try
            {
                string path = DataLoader.DataPath("stackable_items.json");
                if (!System.IO.File.Exists(path)) return null;
                using var document = System.Text.Json.JsonDocument.Parse(System.IO.File.ReadAllText(path));
                var set = new HashSet<UInt32>();
                foreach (var goid in document.RootElement.GetProperty("stackable").EnumerateArray()) set.Add(goid.GetUInt32());
                return set;
            }
            catch (Exception error)
            {
                Output.WriteDebugLog("[ITEMS] stackable_items.json not loaded: " + error.Message);
                return null;
            }
        }

        internal static bool LegacyStackable(UInt32 goid)
        {
            if (goid >= 7332 && goid <= 7339)
            {
                return true; // Code Bit 1-8
            }

            if (ConsumableItems.Items.ContainsKey(goid))
            {
                return true;
            }

            // Class Routines, Function Subroutines and Variable Fragments (invitems.txt ClassFrag_*, FuncFrag_*,
            // VariableFrag_*; cookbook types FCC0, FFC0, FVC0).
            return (goid >= 2435 && goid <= 2480) || goid == 7458 || (goid >= 9139 && goid <= 9170);
        }
    }
}
