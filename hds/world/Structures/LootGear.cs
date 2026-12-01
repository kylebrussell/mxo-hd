using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace hds
{
    /// <summary>
    /// The gear families of NPC corpse loot and their quality (docs/NPC-LOOT.md). Retail's RewardTables were never shipped:
    /// every chance, pool and quality weight here is a server choice fitted to the 55 retail corpses
    /// (research/abilities/inspect_npc_loot.py).
    /// </summary>
    public static class LootGear
    {
        // Share of retail corpses holding each family.
        public const double WeaponChance = 0.16, ClothingChance = 0.15, ToolChance = 0.05, FragmentChance = 0.04;

        /// <summary>
        /// The instance byte is the top byte of the item descriptor: stability in bits 28-30 and purity in bits 26-27
        /// (client getInstDataFromStability 62691650, getInstDataFromPurity 626916b0). Retail gear decoded to purity 1-2
        /// and stability 1-4 (0x14-0x44); Code Bits, pills, exile weapons and fragments carried 0.
        /// </summary>
        public static byte Instance(int purity, int stability) => (byte)(((stability & 7) << 4) | ((purity & 3) << 2));
        public static int Purity(byte instance) => (instance >> 2) & 3;
        public static int Stability(byte instance) => (instance >> 4) & 7;

        // Fitted to the 20 retail gear rows: purity 1 x9, 2 x11; stability 1 x8, 2 x8, 3 x3, 4 x1.
        public const double PurityTwoChance = 0.55;
        public static readonly double[] StabilityWeights = { 0.40, 0.40, 0.15, 0.05 };

        public static byte RollQuality(Random random)
        {
            int purity = random.NextDouble() < PurityTwoChance ? 2 : 1;
            double pick = random.NextDouble(), sum = 0;
            int stability = StabilityWeights.Length;
            for (int i = 0; i < StabilityWeights.Length; i++)
            {
                sum += StabilityWeights[i];
                if (pick < sum) { stability = i + 1; break; }
            }
            return Instance(purity, stability);
        }

        public sealed class Weapon
        {
            public readonly uint Goid; public readonly string Name; public readonly int ReqLevel;
            public Weapon(uint goid, string name, int reqLevel) { Goid = goid; Name = name; ReqLevel = reqLevel; }
        }

        private static readonly Regex BaseWeapon = new Regex(@"^(Revolver|AutomaticRifle|SemiAutoPistol|Shotgun|Submachinegun)\d+a?$");
        private static readonly Lazy<IReadOnlyList<Weapon>> weapons = new Lazy<IReadOnlyList<Weapon>>(LoadWeapons);
        private static readonly Lazy<(IReadOnlyList<uint> Clothing, IReadOnlyDictionary<int, uint> Fragments, IReadOnlyDictionary<uint, string> Names)>
            objects = new Lazy<(IReadOnlyList<uint>, IReadOnlyDictionary<int, uint>, IReadOnlyDictionary<uint, string>)>(LoadObjects);
        private static readonly Lazy<IReadOnlyList<uint>> tools = new Lazy<IReadOnlyList<uint>>(LoadTools);

        public static IReadOnlyList<Weapon> Weapons => weapons.Value;
        public static IReadOnlyList<uint> Clothing => objects.Value.Clothing;
        public static IReadOnlyList<uint> Tools => tools.Value;
        public static string NameOf(uint goid) => objects.Value.Names.TryGetValue(goid, out var name) ? name : goid.ToString();
        public static bool IsKnown(uint goid) => objects.Value.Names.ContainsKey(goid);

        /// <summary>The base gun series a player can wield at the NPC's level, from the top ten levels of what is eligible.
        /// Server choice: retail showed Revolver0 (level 0) from a level-1 NPC and level-45 guns from level-79 NPCs.</summary>
        public static IReadOnlyList<Weapon> WeaponPool(ushort level)
        {
            var eligible = Weapons.Where(w => w.ReqLevel <= level).ToList();
            if (eligible.Count == 0) eligible = Weapons.Where(w => w.ReqLevel == Weapons.Min(x => x.ReqLevel)).ToList();
            int top = eligible.Max(w => w.ReqLevel);
            return eligible.Where(w => w.ReqLevel >= top - 10).ToList();
        }

        /// <summary>VariableFrag_R tier by level band, one per ten levels (server choice).</summary>
        public static uint Fragment(ushort level)
        {
            var fragments = objects.Value.Fragments;
            int tier = Math.Clamp(1 + level / 10, 1, fragments.Keys.Max());
            while (!fragments.ContainsKey(tier)) tier--;
            return fragments[tier];
        }

        /// <summary>Gear families rolled independently at their retail shares, each with a rolled quality byte.</summary>
        public static IEnumerable<(uint Goid, byte Instance)> Roll(ushort level, Random random)
        {
            if (random.NextDouble() < WeaponChance)
            {
                var pool = WeaponPool(level);
                yield return (pool[random.Next(pool.Count)].Goid, RollQuality(random));
            }
            if (random.NextDouble() < ClothingChance && Clothing.Count > 0)
                yield return (Clothing[random.Next(Clothing.Count)], RollQuality(random));
            if (random.NextDouble() < ToolChance && Tools.Count > 0)
                yield return (Tools[random.Next(Tools.Count)], RollQuality(random));
            if (random.NextDouble() < FragmentChance)
                yield return (Fragment(level), 0);
        }

        private static IReadOnlyList<Weapon> LoadWeapons()
        {
            var result = new List<Weapon>();
            bool header = true;
            foreach (string raw in File.ReadLines(DataLoader.DataPath("weapons.csv")))
            {
                string line = raw.Trim();
                if (line.Length == 0 || line.StartsWith("#")) continue;
                if (header) { header = false; continue; }
                string[] c = line.Split(',');
                // goid,name,category,baseDamage,rangeMetres,reuseSeconds,reqCharLevel,reqAbility,reqAbilityLevel,noise
                if (c.Length < 10 || !uint.TryParse(c[0], out uint goid) || c[7].Length != 0 || !BaseWeapon.IsMatch(c[1])) continue;
                result.Add(new Weapon(goid, c[1], int.TryParse(c[6], out int req) ? req : 0));
            }
            return result;
        }

        private static (IReadOnlyList<uint>, IReadOnlyDictionary<int, uint>, IReadOnlyDictionary<uint, string>) LoadObjects()
        {
            var clothing = new List<uint>();
            var fragments = new Dictionary<int, uint>();
            var names = new Dictionary<uint, string>();
            var fragment = new Regex(@"^VariableFrag_R(\d+)$");
            foreach (string line in File.ReadLines(DataLoader.DataPath("gameobjects.csv")))
            {
                string[] c = line.Split(',');
                if (c.Length < 2 || !uint.TryParse(c[1], out uint goid)) continue;
                names[goid] = c[0];
                if (c[0].StartsWith("Fclothing_", StringComparison.Ordinal) || c[0].StartsWith("Mclothing_", StringComparison.Ordinal))
                    clothing.Add(goid);
                var match = fragment.Match(c[0]);
                if (match.Success) fragments[int.Parse(match.Groups[1].Value)] = goid;
            }
            clothing.Sort();
            return (clothing, fragments, names);
        }

        private static IReadOnlyList<uint> LoadTools()
        {
            using var document = JsonDocument.Parse(File.ReadAllText(DataLoader.DataPath("ability_tools.json")));
            return document.RootElement.GetProperty("tools").EnumerateArray()
                .Select(row => row[0].GetUInt32()).Distinct().OrderBy(goid => goid).ToList();
        }
    }
}
