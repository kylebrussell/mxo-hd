using System;
using System.Collections.Generic;
using System.Linq;

namespace hds
{
    /// <summary>
    /// Dev only (?lootroll [count] [level], MXO_DEV_COMMANDS=1): rolls ordinary corpses with the live loot rules and prints
    /// the tally, then puts a sample of the rolled gear into the open loot window of the player's current corpse so its
    /// purity and stability can be checked in the window and, after Take All, in the bag (docs/NPC-LOOT.md).
    /// </summary>
    public static class NpcLootTally
    {
        public sealed class Tally
        {
            public int Corpses, Empty, Items;
            public long Info;
            public readonly SortedDictionary<string, int> Families = new SortedDictionary<string, int>();
            public readonly SortedDictionary<int, int> CodeBitTiers = new SortedDictionary<int, int>();
            public readonly SortedDictionary<int, int> Purity = new SortedDictionary<int, int>();
            public readonly SortedDictionary<int, int> Stability = new SortedDictionary<int, int>();
            public readonly List<(uint Goid, byte Instance)> Gear = new List<(uint Goid, byte Instance)>();
        }

        public static string Family(uint goid, byte instance)
        {
            if (goid >= NpcLoot.CodeBit1 && goid < NpcLoot.CodeBit1 + 8) return "code bit";
            if (NpcLoot.HealthPills.Contains(goid)) return "health pill";
            if (NpcLoot.ExileWeapons.Contains(goid)) return "exile weapon";
            if (LootGear.Weapons.Any(w => w.Goid == goid)) return "weapon";
            if (LootGear.Clothing.Contains(goid)) return "clothing";
            if (LootGear.Tools.Contains(goid)) return "tool";
            return instance == 0 ? "fragment" : "other";
        }

        public static Tally Roll(int corpses, ushort level, Random random)
        {
            var tally = new Tally { Corpses = corpses };
            for (int i = 0; i < corpses; i++)
            {
                var drops = NpcLoot.RollDrops(level, random);
                tally.Info += KillExperience.PocketChange(random, level);
                tally.Items += drops.Count;
                if (drops.Count == 0) tally.Empty++;
                foreach (string family in drops.Select(d => Family(d.Goid, d.Instance)).Distinct())
                    tally.Families[family] = tally.Families.GetValueOrDefault(family) + 1;
                foreach (var (goid, instance) in drops)
                {
                    if (goid >= NpcLoot.CodeBit1 && goid < NpcLoot.CodeBit1 + 8)
                    {
                        int tier = (int)(goid - NpcLoot.CodeBit1) + 1;
                        tally.CodeBitTiers[tier] = tally.CodeBitTiers.GetValueOrDefault(tier) + 1;
                    }
                    if (instance == 0) continue;
                    tally.Gear.Add((goid, instance));
                    tally.Purity[LootGear.Purity(instance)] = tally.Purity.GetValueOrDefault(LootGear.Purity(instance)) + 1;
                    tally.Stability[LootGear.Stability(instance)] = tally.Stability.GetValueOrDefault(LootGear.Stability(instance)) + 1;
                }
            }
            return tally;
        }

        public static IEnumerable<string> Lines(Tally tally, ushort level)
        {
            yield return $"Loot roll: {tally.Corpses} corpses at level {level}: {tally.Items} items, {tally.Empty} with none, {tally.Info} info.";
            yield return "Corpses holding: " + string.Join(", ", tally.Families.Select(f => $"{f.Key} {f.Value}"));
            yield return "Code Bit tiers: " + string.Join(" ", tally.CodeBitTiers.Select(t => $"{t.Key}x{t.Value}"));
            yield return "Gear purity: " + string.Join(" ", tally.Purity.Select(p => $"P{p.Key}x{p.Value}")) +
                         "; stability: " + string.Join(" ", tally.Stability.Select(s => $"S{s.Key}x{s.Value}"));
            foreach (var (goid, instance) in tally.Gear.Take(6))
                yield return $"  {LootGear.NameOf(goid)} ({goid}) purity {LootGear.Purity(instance)} stability {LootGear.Stability(instance)} (0x{instance:x2})";
        }

        /// <summary>?iteminfo lines: each bag row's stored descriptor byte, purity and stability.</summary>
        public static IEnumerable<string> ItemInfoLines(IReadOnlyList<(ushort Slot, uint Goid, uint Purity)> rows)
        {
            if (rows.Count == 0) { yield return "No matching bag item."; yield break; }
            foreach (var (slot, goid, purity) in rows)
            {
                byte instance = (byte)(purity >> 24);
                yield return $"Bag slot {slot}: {LootGear.NameOf(goid)} ({goid}) descriptor 0x{instance:x2}: " +
                             (instance == 0 ? "plain item" : $"purity {LootGear.Purity(instance)} stability {LootGear.Stability(instance)}");
            }
        }

        public const int MaxLoadedItems = 8;

        /// <summary>
        /// Dev only (?lootitems goid ...): the open corpse window gets exactly these plain items (instance byte 0), up to
        /// eight known GOB items, re-presented the ordinary way. Info stays as rolled. Used to check Take All's 81 89 /
        /// 81 8a loot lines with a chosen mix of items that fit, items that do not, and a singleton already held.
        /// </summary>
        public static void LoadItems(WorldClient client, IEnumerable<string> arguments)
        {
            var items = new List<uint>();
            foreach (string argument in arguments)
                if (uint.TryParse(argument, out uint goid) && LootGear.IsKnown(goid) && items.Count < MaxLoadedItems) items.Add(goid);
            var packets = new ServerPackets();
            bool shown = items.Count > 0 && NpcLoot.ReplaceCurrentCorpseItems(client, items, items.Select(_ => (byte)0));
            packets.sendSystemChatMessage(client, items.Count == 0
                ? $"Use ?lootitems <goid> [goid ...] with up to {MaxLoadedItems} known items."
                : shown ? $"Put {items.Count} items into your open corpse window: " + string.Join(", ", items.Select(LootGear.NameOf)) + "."
                : "Kill an NPC and run ?lootitems while its corpse window is open.", "BROADCAST");
            Output.WriteDebugLog($"[LOOT-ITEMS] char={client.playerData.getCharID()} items={string.Join(",", items)} shown={shown}");
            client.FlushQueue();
        }

        /// <summary>Runs ?lootroll for a player: chat tally, then up to four rolled gear items in the current corpse.</summary>
        public static void Run(WorldClient client, int corpses, ushort level)
        {
            var tally = Roll(corpses, level, new Random());
            var packets = new ServerPackets();
            foreach (string line in Lines(tally, level)) packets.sendSystemChatMessage(client, line, "BROADCAST");
            var sample = tally.Gear.GroupBy(g => Family(g.Goid, g.Instance)).Select(g => g.First()).Take(4).ToList();
            bool shown = sample.Count > 0 && NpcLoot.ReplaceCurrentCorpseItems(client, sample.Select(g => g.Goid), sample.Select(g => g.Instance));
            packets.sendSystemChatMessage(client, shown
                ? $"Put {sample.Count} sample gear items into your open corpse window; Take All to check them in the bag."
                : "Kill an NPC and run ?lootroll while its corpse window is open to see sample gear in it.", "BROADCAST");
            Output.WriteDebugLog($"[LOOT-ROLL] char={client.playerData.getCharID()} corpses={corpses} level={level} items={tally.Items} " +
                                 $"empty={tally.Empty} families={string.Join(",", tally.Families.Select(f => f.Key + "=" + f.Value))} sample={sample.Count}");
            client.FlushQueue();
        }
    }
}
