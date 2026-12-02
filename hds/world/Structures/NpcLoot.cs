using System;
using System.Collections.Generic;
using System.Data.Common;
using System.Linq;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Items a killed NPC drops (docs/NPC-LOOT.md). Retail drew them from rewardselection's RewardTables, which were never
    /// shipped, so the odds below are a server choice fitted to the 55 distinct retail corpses in research/packet-dumps
    /// (research/abilities/inspect_npc_loot.py). Info follows the shipped rshooks.RunPocketChange (KillExperience).
    /// </summary>
    public static class NpcLoot
    {
        public const UInt32 CodeBit1 = 7332; // Code Bit 1 .. Code Bit 8 are 7332 .. 7339
        public const UInt32 HealthPill1 = 2399;

        /// <summary>Health Pill 1.0 .. 5.0 (ConsumableItems).</summary>
        public static readonly UInt32[] HealthPills = { 2399, 6897, 6924, 6925, 7913 };
        /// <summary>The exile weapons retail corpses dropped: Wooden Stake, Silver Bullet, Holy Water.</summary>
        public static readonly UInt32[] ExileWeapons = { 2504, 2505, 8253 };

        // Server choice fitted to 55 retail corpses: the share of corpses holding each family. Families are rolled
        // independently, which also matches retail's 0/1/2-item spread (mean 1.07). Weapons (16%), clothing (15%),
        // tools (5%) and fragments (4%) carry a purity descriptor and are not dropped yet (docs/NPC-LOOT.md).
        public const double CodeBitChance = 0.47, HealthPillChance = 0.11, ExileWeaponChance = 0.07;
        internal const string AtomicFixture = "MXO_CORPSE_TAKE_ALL_QA";
        private const double ReplacementCloseWaitSeconds = 2;

        /// <summary>
        /// Retail never auto-pushed 81 19 on NPC death (82/82 retail 81 19 replies answered client 80 c7).
        /// For our automatic post-kill corpse popup, wait briefly after SendNpcDies + SendCombatEnd so the
        /// 7.6005 client exits the interlock UI before receiving 81 1a + 81 19.
        /// </summary>
        public const double AutoOpenAfterCombatEndSeconds = 0.25;

        /// <summary>Any Code Bit 1-8: retail's tier did not follow the NPC's level (a level-1 Chopper Runner dropped Code
        /// Bit 5, a level-4 Watchman Code Bit 8, zombies tiers 3-8).</summary>
        public static UInt32 CodeBit(Random random) => CodeBit1 + (UInt32)random.Next(8);

        /// <summary>Health Pill tier by NPC level band, one per ten levels up to 5.0. Server choice: retail showed 1.0 at
        /// level 1, 2.0 at 10 and 5.0 at 13 and 79.</summary>
        public static UInt32 HealthPillFor(ushort level) => HealthPills[Math.Clamp(level / 10, 0, HealthPills.Length - 1)];

        /// <summary>Every family, plain and gear, with each item's instance byte (0 for plain items).</summary>
        public static List<(UInt32 Goid, byte Instance)> RollDrops(ushort level, Random random)
        {
            var drops = Roll(level, random).Select(goid => (goid, (byte)0)).ToList();
            drops.AddRange(LootGear.Roll(level, random));
            return drops;
        }

        public static List<UInt32> Roll(ushort level, Random random)
        {
            List<UInt32> items = new List<UInt32>();
            if (random.NextDouble() < CodeBitChance) items.Add(CodeBit(random));
            if (random.NextDouble() < HealthPillChance) items.Add(HealthPillFor(level));
            if (random.NextDouble() < ExileWeaponChance) items.Add(ExileWeapons[random.Next(ExileWeapons.Length)]);
            return items;
        }

        /// <summary>
        /// Retail loot window: <c>81 19 00 00 00 00 10 00 &lt;info u32&gt; 00 00 00 00 &lt;count u16&gt;</c> then per item
        /// <c>00 00 00 &lt;flags&gt; &lt;goid u32&gt;</c> (e.g. <c>... 03 00 | 00 00 00 00 a7 1c 00 00 | 00 00 00 00 51 b8 00 00 | ...</c>).
        /// Code Bits and pills had flags 00; mission items go out with 08, which the client already accepted.
        /// </summary>
        public static byte[] BuildLootWindow(UInt32 info, IList<UInt32> items, IList<byte> flags)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_LOOT_WINDOW_RESPONSE, 0);
            pak.AddHexBytes("000000001000");
            pak.AddUint32(info, 1);
            pak.AddHexBytes("00000000");
            pak.AddUint16((UInt16)items.Count, 1);
            for (int i = 0; i < items.Count; i++)
            {
                pak.AddHexBytes("000000");
                pak.AddByte(flags[i]);
                pak.AddUint32(items[i], 1);
            }
            return pak.ReturnFinalPacket();
        }

        public static void Drop(WorldClient client, Mob source, UInt32 info, UInt32 missionItem, IEnumerable<UInt32> items)
        {
            DropAndRegister(client, source, info, missionItem, items, deferPresentation: false);
        }

        /// <summary>
        /// Records a freshly killed NPC's corpse loot in the recipient's cache (and mission checkpoint when applicable).
        /// When <paramref name="deferPresentation"/> is true, the corpse is immediately lootable via manual double-click
        /// (<c>80 c7 ... 05 00</c>), while the automatic <c>81 1a</c> + <c>81 19</c> popup is left for
        /// <see cref="ScheduleAutoOpen"/> after combat teardown and SQL commit.
        /// </summary>
        internal static NpcLootCache.Corpse DropAndRegister(WorldClient client, Mob source, UInt32 info, UInt32 missionItem,
            IEnumerable<UInt32> items, bool deferPresentation, IEnumerable<byte> instances = null)
        {
            if (client.playerData.missionProgress != null && client.playerData.missionMobs.Contains(source))
            {
                return MissionPersistence.Mutate(client, () => DropCore(client, source, info, missionItem, items, deferPresentation, instances));
            }
            return DropCore(client, source, info, missionItem, items, deferPresentation, instances);
        }

        private static NpcLootCache.Corpse DropCore(WorldClient client, Mob source, UInt32 info, UInt32 missionItem,
            IEnumerable<UInt32> items, bool deferPresentation, IEnumerable<byte> instances)
        {
            if (Environment.GetEnvironmentVariable(AtomicFixture) == "1" && client.playerData.getCharID() == 110 &&
                (source.getName() == "Loot Test Dummy" || source.getName() == "Loot Spare Dummy") &&
                (Store.config?.dbParams?.DatabaseName?.StartsWith("mxotest_", StringComparison.Ordinal) ?? false))
            {
                info = source.getName() == "Loot Test Dummy" ? 25u : 35u;
                items = new[] { CodeBit1, HealthPill1 };
                instances = null;
            }
            lock (client.playerData.loot)
            {
                NpcLootCache.Corpse corpse = client.playerData.loot.Add(source, info, missionItem, items, instances);
                if (!deferPresentation)
                {
                    SendWindow(client, corpse);
                }
                return corpse;
            }
        }

        /// <summary>
        /// Schedules the automatic post-kill <c>81 1a</c> + <c>81 19</c> corpse window after combat teardown.
        /// Call only after any mission SQL mutation has committed.
        /// </summary>
        internal static void ScheduleAutoOpen(WorldClient client, NpcLootCache.Corpse corpse,
            double delaySeconds = AutoOpenAfterCombatEndSeconds)
        {
            if (client == null || corpse == null) return;
            long epoch = client.TransportFence.Capture();
            int worldGen = client.playerData.worldGeneration;
            int combatGen = client.playerData.combatGeneration;
            DelayedActions.AfterFor(client, delaySeconds, () => TryPresentAutoOpen(client, corpse, epoch, worldGen, combatGen));
        }

        internal static bool TryPresentAutoOpen(WorldClient client, NpcLootCache.Corpse corpse,
            long epoch, int worldGen, int combatGen)
        {
            if (client == null || corpse == null || !client.Alive || !client.playerData.getOnWorld() ||
                client.playerData.worldGeneration != worldGen || client.playerData.combatGeneration != combatGen ||
                !client.TransportFence.IsCurrent(epoch))
            {
                return false;
            }

            lock (client.playerData.loot)
            {
                if (!client.playerData.loot.WindowOpen || !ReferenceEquals(client.playerData.loot.Current, corpse) ||
                    !corpse.Available || corpse.Presented)
                {
                    return false;
                }
                SendWindow(client, corpse);
                Output.WriteDebugLog($"[COMBAT] Loot window sent with {corpse.Info} info and {corpse.Items.Count + (corpse.MissionItem == 0 ? 0 : 1)} items");
            }
            client.FlushQueue(false, true);
            return true;
        }

        internal static string GetLootRefusal(WorldClient client, out bool ignoreSilently)
        {
            ignoreSilently = false;
            if (client?.playerData == null || !client.playerData.getOnWorld() || client.playerData.DistrictIsLA() ||
                client.playerData.worldChangePending || client.playerData.waitForRPCShutDown)
            {
                ignoreSilently = true;
                return null;
            }
            if (TradeHandler.HasActiveSession(client))
            {
                return "You cannot loot while trading.";
            }
            if (client.playerData.isDead || client.playerData.duelDeath || client.playerData.isJackoutInProgress)
            {
                return "You cannot loot right now.";
            }
            return null;
        }

        /// <summary>Reopens the killer's saved contents for this corpse, including a partially looted full bag.</summary>
        public static void Open(WorldClient client, UInt64 entity)
        {
            string refusal = GetLootRefusal(client, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return;
            }
            if (refusal != null)
            {
                new ServerPackets().sendSystemChatMessage(client, refusal, "BROADCAST");
                client.FlushQueue();
                return;
            }
            lock (client.playerData.loot)
            {
                SendWindow(client, client.playerData.loot.Select(entity));
            }
            client.FlushQueue(false, true);
        }

        private static void SendWindow(WorldClient client, NpcLootCache.Corpse corpse)
        {
            var loot = client.playerData.loot;
            if (corpse != null) corpse.Presented = true; // Manual Search also reserves a pending presentation.
            if (loot.Replacement is NpcLootCache.PendingPresentation waiting)
            {
                waiting.Corpse = corpse;
                return;
            }
            if (!loot.HasPresentedWindow)
            {
                SendWindowContents(client, corpse, clearCache: true);
                return;
            }

            // The native client echoes 81 1a when it actually closes the previous visible window.
            // Expose the new selection only after that echo, so the old close cannot clear it.
            var pending = new NpcLootCache.PendingPresentation(client, corpse);
            loot.Replacement = pending;
            loot.HasPresentedWindow = false;
            client.messageQueue.addRpcMessage(ServerPackets.BuildLootClosed());
            // A client whose old window was already hidden can clear its cache without echoing the close.
            DelayedActions.AfterFor(client, ReplacementCloseWaitSeconds, () => CompleteReplacement(client, pending, echoed: false));
        }

        /// <summary>Dev only (?lootroll): replaces the open corpse's items with the given ones and shows the window again.</summary>
        internal static bool ReplaceCurrentCorpseItems(WorldClient client, IEnumerable<UInt32> items, IEnumerable<byte> instances)
        {
            lock (client.playerData.loot)
            {
                var corpse = client.playerData.loot.Current;
                if (corpse == null || !client.playerData.loot.WindowOpen) return false;
                corpse.Items.Clear();
                corpse.Instances.Clear();
                corpse.Items.AddRange(items);
                corpse.Instances.AddRange(instances);
                // The ordinary re-presentation: 81 1a, wait for the client's 81 1a echo (or 2 s), then the new 81 19.
                // Writing 81 1a + 81 19 directly let the echo close the new window, so Take All found none open.
                SendWindow(client, corpse);
                return true;
            }
        }

        internal static bool AcknowledgeWindowClose(WorldClient client)
        {
            var loot = client.playerData.loot;
            NpcLootCache.PendingPresentation pending;
            lock (loot) pending = loot.Replacement;
            if (pending == null) return false;
            CompleteReplacement(client, pending, echoed: true);
            return true;
        }

        private static void CompleteReplacement(WorldClient client, NpcLootCache.PendingPresentation pending, bool echoed)
        {
            var data = client.playerData;
            var loot = data.loot;
            lock (loot)
            {
                if (!ReferenceEquals(loot.Replacement, pending)) return;
                loot.Replacement = null;
                if (!client.Alive || !data.getOnWorld() || data.worldChangePending ||
                    data.worldGeneration != pending.World || !client.TransportFence.IsCurrent(pending.Transport) ||
                    !loot.WindowOpen || !ReferenceEquals(loot.Current, pending.Corpse)) return;
                SendWindowContents(client, pending.Corpse);
                Output.WriteDebugLog($"[LOOT] Replacement window opened char={data.getCharID()} closeEcho={echoed}");
            }
            client.FlushQueue(false, true);
        }

        private static void SendWindowContents(WorldClient client, NpcLootCache.Corpse corpse, bool clearCache = false)
        {
            List<UInt32> items = new List<UInt32>();
            List<byte> flags = new List<byte>();
            if (corpse != null)
            {
                if (corpse.MissionItem != 0)
                {
                    items.Add(corpse.MissionItem);
                    flags.Add(0x08);
                }
                for (int i = 0; i < corpse.Items.Count; i++)
                {
                    items.Add(corpse.Items[i]);
                    flags.Add(corpse.InstanceAt(i)); // retail: 00 for plain items, the purity/stability byte for gear
                }
            }
            client.playerData.loot.HasPresentedWindow = true;
            if (clearCache)
                foreach (var reply in BuildLootPresentation(corpse?.Info ?? 0, items, flags))
                    client.messageQueue.addRpcMessage(reply);
            else
                client.messageQueue.addRpcMessage(BuildLootWindow(corpse?.Info ?? 0, items, flags));
        }

        // Client6202088b returns a cached container without showing it. Close the previous UI
        // before replacing its selection;811a clears that cache, then8119 creates a visible window.
        internal static byte[][] BuildLootPresentation(UInt32 info,IList<UInt32> items,IList<byte> flags) =>
            new[]{ServerPackets.BuildLootClosed(),BuildLootWindow(info,items,flags)};

        /// <summary>Grants the selected corpse once, retaining every item that does not fit.</summary>
        public static bool TryTakeAll(WorldClient client)
        {
            if (client?.playerData == null) return false;
            lock(client.playerData.missionSync)
            {
                Mob source;
                lock(client.playerData.loot)source=client.playerData.loot.Current?.Source;
                if(client.playerData.missionProgress!=null&&source!=null&&client.playerData.missionMobs.Contains(source))
                    return MissionPersistence.Mutate(client,()=>TryTakeAllCore(client));
            }
            return TryTakeAllCore(client);
        }
        private static bool TryTakeAllCore(WorldClient client)
        {
            string refusal = GetLootRefusal(client, out bool ignoreSilently);
            if (ignoreSilently) return true;
            if (refusal != null)
            {
                lock (client.playerData.loot)
                {
                    if (!client.playerData.loot.WindowOpen) return false;
                    if (client.playerData.loot.Replacement != null) return true;
                    NpcLootCache.Corpse refusedCorpse = client.playerData.loot.Current;
                    client.messageQueue.addRpcMessage(ServerPackets.BuildSystemChatMessage(refusal, "BROADCAST"));
                    if (refusedCorpse != null) SendWindow(client, refusedCorpse);
                }
                client.FlushQueue();
                return true;
            }
            Mob emptied = null;
            ServerPackets packets = new ServerPackets();
            lock (client.playerData.loot)
            {
                if (!client.playerData.loot.WindowOpen)
                {
                    return false;
                }
                if (client.playerData.loot.Replacement != null) return true; // The request belongs to the old window.
                NpcLootCache.Corpse corpse = client.playerData.loot.Current;
                if (corpse == null)
                {
                    packets.SendLootAccepted(client);
                    return true;
                }

                bool missionCorpse = client.playerData.missionProgress != null && client.playerData.missionMobs.Contains(corpse.Source);
                if (!missionCorpse && corpse.MissionItem == 0)
                {
                    if (ClaimOrdinary(client, corpse) && corpse.Items.Count == 0) emptied = corpse.Source;
                }
                else
                {
                    UInt32 credited = 0;
                    if (corpse.Info > 0)
                    {
                        if (missionCorpse)
                        {
                            long before = client.playerData.getInfo();
                            corpse.Info = 0;
                            MissionPersistence.Save(client);
                            credited = (UInt32)Math.Max(0, client.playerData.getInfo() - before);
                        }
                        else
                        {
                            long before = client.playerData.getInfo();
                            UInt32 total = (UInt32)Math.Min(before + (long)corpse.Info, UInt32.MaxValue);
                            credited = (UInt32)Math.Max(0, total - before);
                            Store.dbManager.WorldDbHandler.SaveInfo(client, total);
                            client.playerData.setInfo(total);
                            corpse.Info = 0;
                        }
                    }
                    foreach (byte[] record in ServerPackets.BuildCorpseInfo(credited, (UInt32)client.playerData.getInfo()))
                        client.messageQueue.addRpcMessage(record);
                    var claimed = GiveItems(client, corpse);
                    if (corpse.MissionItem != 0 && MissionRuntime.OnMissionItemLooted(client, corpse.MissionItem))
                    {
                        claimed.Add((new byte[] { 0, 0, 0, 0x08 }, corpse.MissionItem));
                        corpse.MissionItem = 0;
                    }
                    client.messageQueue.addRpcMessage(ServerPackets.BuildLootAccepted(claimed.ToArray()));
                    foreach (byte[] line in ServerPackets.BuildLootAnnouncements(client.playerData.getCharID(),
                                 claimed.Select(c => c.Item), corpse.Items))
                        client.messageQueue.addRpcMessage(line);
                    client.FlushQueue();
                    if (corpse.Items.Count == 0 && corpse.MissionItem == 0) emptied = corpse.Source;
                }
            }
            // Tutorial callbacks can remove NPCs. Keep their lock outside the loot cache's lock.
            if (emptied != null)
            {
                TutorialMission.Of(client)?.OnCorpseLooted(emptied);
            }
            return true;
        }

        private static bool ClaimOrdinary(WorldClient client, NpcLootCache.Corpse corpse)
        {
            var publication = new AbilityAcquisition.Publication(client);
            (uint Cash, uint Credited, (int Index, ushort Slot, int Count, bool Added)[] Items) result;
            try
            {
                result = Store.dbManager.WorldDbHandler.ClaimCorpseLoot(publication.Character, corpse.Info, corpse.Items, corpse.Instances);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[LOOT] Take All rolled back char={publication.Character}: {error.Message}");
                result = default;
            }
            if (result.Items == null)
            {
                if (publication.Publish(client, ServerPackets.BuildSystemChatMessage(
                        "The loot could not be saved. The items and information were kept.", "BROADCAST")))
                {
                    SendWindow(client, corpse);
                    client.FlushQueue();
                }
                return false;
            }

            // Retail: 80 e7 +Info "from searching a body" (only when Info was credited), then 80 e4 total, both source 0x17.
            var replies = ServerPackets.BuildCorpseInfo(result.Credited, result.Cash);
            var claimed = new (byte[] Data, uint Item)[result.Items.Length];
            for (int i = 0; i < result.Items.Length; i++)
            {
                var item = result.Items[i];
                uint goid = corpse.Items[item.Index];
                byte instance = corpse.InstanceAt(item.Index);
                claimed[i] = (TakenData(instance), goid);
                replies.Add(!item.Added ? ItemStacks.BuildStackCount(item.Slot, item.Count)
                    : AbilityProgression.IsAbilityCode(goid) ? ServerPackets.BuildAbilityCodeAdd(item.Slot, goid)
                    : ServerPackets.BuildInventoryItemAdd(item.Slot, goid, 0,
                        instance != 0 ? instance : (ushort)(RangedWeapons.IsGun(goid) ? 0x10 : 0)));
            }
            for (int i = result.Items.Length - 1; i >= 0; i--)
                corpse.RemoveItemAt(result.Items[i].Index);
            replies.Add(ServerPackets.BuildLootAccepted(claimed));
            // Rows that did not fit (or a singleton already owned) stay in the corpse; the client words each 81 8a itself.
            replies.AddRange(ServerPackets.BuildLootAnnouncements(publication.Character, claimed.Select(c => c.Item), corpse.Items));
            Output.WriteDebugLog($"[LOOT] Take All committed char={publication.Character} items={claimed.Length} info={corpse.Info}");
            corpse.Info = 0;
            if (publication.PublishPurchase(client, result.Cash, replies.ToArray())) client.FlushQueue();
            return true;
        }

        /// <summary>
        /// 81 1b "loot one item" (ListID u32, ObjectID u32, InstanceData u32). client.dll 7.6005 compiles the record but never
        /// sends it (docs/CLIENT-ACTIONS.md), so this is OURS for clients that do: ObjectID is the item's GOID and
        /// InstanceData the window row's leading u32 (flag 0x08 in its top byte marks the mission item). One matching item
        /// is granted if it fits and answered with the same 81 20 claimed identity as Take All; Info stays for Take All.
        /// </summary>
        public static bool TryTakeOne(WorldClient client, UInt32 goid, UInt32 instanceData)
        {
            if (client?.playerData == null) return false;
            lock(client.playerData.missionSync)
            {
                Mob source;
                lock(client.playerData.loot)source=client.playerData.loot.Current?.Source;
                if(client.playerData.missionProgress!=null&&source!=null&&client.playerData.missionMobs.Contains(source))
                    return MissionPersistence.Mutate(client,()=>TryTakeOneCore(client,goid,instanceData));
            }
            return TryTakeOneCore(client,goid,instanceData);
        }
        private static bool TryTakeOneCore(WorldClient client, UInt32 goid, UInt32 instanceData)
        {
            string refusal = GetLootRefusal(client, out bool ignoreSilently);
            if (ignoreSilently) return true;
            if (refusal != null)
            {
                lock (client.playerData.loot)
                {
                    if (!client.playerData.loot.WindowOpen) return false;
                    if (client.playerData.loot.Replacement != null) return true;
                    NpcLootCache.Corpse refusedCorpse = client.playerData.loot.Current;
                    client.messageQueue.addRpcMessage(ServerPackets.BuildSystemChatMessage(refusal, "BROADCAST"));
                    if (refusedCorpse != null) SendWindow(client, refusedCorpse);
                }
                client.FlushQueue();
                return true;
            }
            Mob emptied = null;
            lock (client.playerData.loot)
            {
                if (!client.playerData.loot.WindowOpen) return false;
                if (client.playerData.loot.Replacement != null) return true;
                NpcLootCache.Corpse corpse = client.playerData.loot.Current;
                var claimed = new List<(byte[] Data, UInt32 Item)>();
                var leftBehind = new List<UInt32>();
                if (corpse != null)
                {
                    bool missionRow = (instanceData >> 24) == 0x08;
                    if (missionRow && corpse.MissionItem != 0 && corpse.MissionItem == goid)
                    {
                        if (MissionRuntime.OnMissionItemLooted(client, corpse.MissionItem))
                        {
                            claimed.Add((new byte[] { 0, 0, 0, 0x08 }, corpse.MissionItem));
                            corpse.MissionItem = 0;
                        }
                    }
                    else if (!missionRow)
                    {
                        int index = corpse.Items.IndexOf(goid);
                        byte instance = corpse.InstanceAt(index);
                        if (index >= 0 && GiveItem(client, goid, instance))
                        {
                            corpse.RemoveItemAt(index);
                            claimed.Add((TakenData(instance), goid));
                        }
                        else if (index >= 0) leftBehind.Add(goid);
                    }
                    if (claimed.Count > 0 && corpse.Items.Count == 0 && corpse.MissionItem == 0 && corpse.Info == 0)
                        emptied = corpse.Source;
                }
                Output.WriteDebugLog("[LOOT] Take one " + goid + " instance " + instanceData.ToString("x8") + ": " +
                                     (claimed.Count > 0 ? "granted" : "not granted"));
                client.messageQueue.addRpcMessage(ServerPackets.BuildLootAccepted(claimed.ToArray()));
                foreach (byte[] line in ServerPackets.BuildLootAnnouncements(client.playerData.getCharID(),
                             claimed.Select(c => c.Item), leftBehind))
                    client.messageQueue.addRpcMessage(line);
                client.FlushQueue();
            }
            if (emptied != null) TutorialMission.Of(client)?.OnCorpseLooted(emptied);
            return true;
        }

        /// <summary>
        /// An 81 20 taken entry's instance data: the same 00 00 00 &lt;byte&gt; its 81 19 row was presented with. The client
        /// (handler 621e2bb0, row removal 621cd6d0) drops a window row only when both the goid and this u32 match, so a
        /// gear row answered with zeros stayed in the window and the client never closed it.
        /// </summary>
        internal static byte[] TakenData(byte instance) => new byte[] { 0, 0, 0, instance };

        private static bool GiveItem(WorldClient client, UInt32 goid, byte instance)
        {
            // Existing inventory policy stacks Code Bits/pills and refuses a full bag. A rolled instance byte (purity and
            // stability) is the item's descriptor type; otherwise the retail tutorial's weapon descriptor 0x10 for a gun.
            UInt16 type = instance != 0 ? instance : RangedWeapons.GetStats(goid) != null ? (UInt16)0x10 : (UInt16)0;
            // The caller answers a refusal with 81 8a, which the client words itself (no room, or a singleton already held).
            UInt16 slot = InventoryHandler.AddItem(client, goid, type, (uint)instance << 24, reportRefusal: false);
            Output.WriteDebugLog("[LOOT] Item " + goid + " into slot " + slot);
            return slot != 0;
        }

        /// <summary>Removes each granted item immediately, so a later failure cannot grant it again on retry.</summary>
        private static List<(byte[] Data, UInt32 Item)> GiveItems(WorldClient client, NpcLootCache.Corpse corpse)
        {
            var claimed = new List<(byte[] Data, UInt32 Item)>();
            int index = 0;
            while (index < corpse.Items.Count)
            {
                UInt32 goid = corpse.Items[index];
                byte instance = corpse.InstanceAt(index);
                if (!GiveItem(client, goid, instance)) index++;
                else
                {
                    corpse.RemoveItemAt(index);
                    claimed.Add((TakenData(instance), goid));
                }
            }
            return claimed;
        }

        /// <summary>Grants one copy of <paramref name="goid"/> from the corpse and removes only that copy.</summary>
        internal static List<(byte[] Data, UInt32 Item)> ClaimOne(List<UInt32> items, UInt32 goid, Func<UInt32,bool> give)
        {
            var claimed = new List<(byte[] Data, UInt32 Item)>();
            int index = items.IndexOf(goid);
            if (index >= 0 && give(goid))
            {
                items.RemoveAt(index);
                claimed.Add((new byte[4], goid));
            }
            return claimed;
        }

        internal static List<(byte[] Data, UInt32 Item)> ClaimItems(List<UInt32> items, Func<UInt32,bool> give)
        {
            var claimed = new List<(byte[] Data, UInt32 Item)>();
            int index = 0;
            while (index < items.Count)
            {
                UInt32 goid = items[index];
                if (!give(goid)) index++;
                else
                {
                    items.RemoveAt(index);
                    claimed.Add((new byte[4], goid));
                }
            }
            return claimed;
        }
    }
}
