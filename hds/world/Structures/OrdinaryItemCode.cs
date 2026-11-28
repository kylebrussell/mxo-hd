using System;
using System.Linq;

namespace hds
{
    /// <summary>Ordinary archive item codes, distinct from flagged uploaded bits/fragments.</summary>
    public static class OrdinaryItemCode
    {
        public sealed class Entry { public ushort Slot; public uint Base; public int Charges; public uint Goid => (Base >> 7) & 0x7ffff; }
        public const int MaxCharges = 127;
        public static bool Valid(uint value, int charges) => (value & 0x8000007f) == 0 && charges >= 1 && charges <= MaxCharges;
        public static uint Packed(uint value, int charges) => (value & ~127u) | (uint)charges;
        /// <summary>Whether the Writer can create a new code with the shipped default charge count.</summary>
        public static bool Supported(uint goid)
        {
            var item = CraftingRules.Find(goid);
            return item != null && item.DefaultCodeCharges >= 1 && item.DefaultCodeCharges <= MaxCharges && CanMaterialize(item);
        }

        // An owned code already carries its charge count. Only writing a new code needs a shipped default.
        internal static bool CanMaterialize(CraftingRules.Item item) => item != null && !item.CantCraft &&
            item.Price >= 0 && item.Complexity >= 0 && item.Complexity <= 255 && Crafting.Recipes.ContainsKey(item.Goid);
        public static bool IsConsumable(uint category) => (category & 0xffff) == 0x4349; // Little-endian FourCC starts with IC.
        // Native6207f650: signed16 totals, explicit float32 stores, final clamp after both reductions.
        public static float Seconds(int complexity, int skill, int reduction, int consumableReduction)
        {
            float first = (float)((2 * complexity - (short)skill + 2) * (100 - (short)reduction) * .01);
            float second = (float)(first * (100 - (short)consumableReduction) * .01);
            return Math.Clamp(second, 3f, 50f);
        }
        // Native62080630: float32 operands and .12f, then truncation (626a92d8).
        // Round each arithmetic step to the native UI's single precision; double promotion
        // underquotes integral boundaries (75 -> 8 instead of the displayed 9).
        // Negative modifiers increase price. Nonnegative charge retains the script discount<=1 policy.
        public static long Cost(CraftingRules.Item item, int modifier530)
        {
            float price = unchecked((uint)(item.Price ?? throw new ArgumentException("Ordinary IC compilation requires a proven VendorPrice", nameof(item))));
            float discounted = price * (float)(100 - (short)modifier530);
            float scaled = discounted * .12f;
            float total = scaled / 100f;
            return Math.Max(0, (long)total);
        }
        public static bool Succeeds(int skill, int complexity, int roll, int specialization) =>
            CraftingRules.Succeeds(skill, complexity, roll, specialization);
        public static byte[] Update(ushort slot, uint value, int charges) => new byte[] { 0x69, 0, (byte)slot, (byte)(slot >> 8) }
            .Concat(BitConverter.GetBytes(Packed(value, charges))).Concat(new byte[2]).ToArray();
    }
}
