using System;
using System.Collections.Generic;
using System.Data.Common;
using hds.databases.interfaces;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Uploading Code Bits and code fragments into code storage at a hardline, and taking compile ingredients
    /// from storage. See <see cref="CodeStorage"/> for the retail records.
    /// </summary>
    public static class CodeStorageHandler
    {
        internal static string GetUploadRefusal(WorldClient client, out bool ignoreSilently)
        {
            ignoreSilently = false;
            if (client?.playerData == null || client.playerData.worldChangePending)
            {
                ignoreSilently = true;
                return null;
            }
            if (TradeHandler.HasActiveSession(client))
            {
                return "You cannot upload code while trading.";
            }
            if (client.playerData.isDead || client.playerData.duelDeath || client.playerData.isJackoutInProgress)
            {
                return "You cannot upload code right now.";
            }
            return null;
        }

        /// <summary>Commit the bulk code transfer and queue its inventory updates and 81 18 result.</summary>
        public static void QueueUpload(WorldClient client, bool reportHardlineStatus)
        {
            string refusal = GetUploadRefusal(client, out bool ignoreSilently);
            if (ignoreSilently) return;
            if (refusal != null)
            {
                client.messageQueue.addRpcMessage(ServerPackets.BuildSystemChatMessage(refusal, "BROADCAST"));
                client.messageQueue.addRpcMessage(CentralStorage.BuildUploadResult(0, false, CentralStorage.InvalidTransaction));
                return;
            }
            lock (client.playerData.craftingSync) UploadLocked(client, reportHardlineStatus);
        }

        private static void UploadLocked(WorldClient client, bool reportHardlineStatus)
        {
            var publication = new AbilityAcquisition.Publication(client);
            uint character = publication.Character;
            var db = Store.dbManager.WorldDbHandler;
            var packets = new List<byte[]>();
            CodeStorage.UploadPlan plan = db.UploadCodeStacks(character);
            List<Crafting.InventoryItem> bag;
            try { bag = db.GetInventoryItems(character); }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[ABILITY ACQUISITION] Could not read upload candidates char={character}: {error.Message}");
                bag = new List<Crafting.InventoryItem>();
                packets.Add(ServerPackets.BuildSystemChatMessage("Ability codes could not be checked. They were kept.", "BROADCAST"));
            }
            int learned = 0;
            foreach (var item in bag)
            {
                if (!AbilityAcquisition.UploadCandidate(item)) continue;
                try
                {
                    AddLearnPackets(packets, db.AcquireAbility(character, item.Goid, 0, item.Slot, null), false);
                    learned++;
                }
                catch (Exception error)
                {
                    Output.WriteDebugLog("[ABILITY ACQUISITION] Upload refused/rolled back: " + error.Message);
                    packets.Add(ServerPackets.BuildSystemChatMessage(error is AbilityAcquisition.Refusal ? error.Message :
                        "The ability upload could not be completed. Its code was kept.", "BROADCAST"));
                }
            }

            int uploaded = learned + (plan?.ItemsMoved ?? 0);
            if (uploaded > 0)
                packets.Insert(0, CodeStorage.BuildUploadMessage(StringUtils.charBytesToString_NZ(client.playerInstance.CharacterName.getValue())));
            if (plan == null)
            {
                packets.Add(ServerPackets.BuildSystemChatMessage("The code upload could not be saved. Your Code Bits and fragments were kept.", "BROADCAST"));
            }
            else if (plan.ItemsMoved > 0)
            {
                foreach (ushort slot in plan.ClearedBagSlots) packets.Add(ServerPackets.BuildInventoryItemDelete(slot));
                foreach (var stack in plan.ShrunkBagSlots) packets.Add(ItemStacks.BuildStackCount(stack.Key, stack.Value));
                foreach (var entry in plan.Updated) packets.Add(CodeStorage.BuildUpdate(entry.Slot, entry.Goid, entry.Count));
                foreach (var entry in plan.Added) packets.Add(CodeStorage.BuildAdd(entry.Slot, entry.Goid, entry.Count));
                Output.WriteDebugLog($"[CODE STORAGE] Uploaded {plan.ItemsMoved} items: {plan.ClearedBagSlots.Count} bag slots emptied, " +
                    $"{plan.Updated.Count} entries grew, {plan.Added.Count} new");
            }

            uint status = CentralStorage.Success;
            if (plan == null || plan.HasRemainder)
                status = uploaded > 0 ? CentralStorage.PartialUpload :
                    plan == null ? CentralStorage.InvalidTransaction : CentralStorage.StorageFull;
            if (status != CentralStorage.Success)
                packets.Add(CentralStorage.BuildUploadResult(uploaded, learned > 0, status));
            else if (uploaded == 0 && reportHardlineStatus)
                packets.Add(HardlineBooths.BuildUploadDone());
            else
                packets.Add(HardlineBooths.BuildItemsUploaded(uploaded, learned > 0));
            publication.Publish(client, packets.ToArray());
        }

        /// <summary>
        /// Hardline booth action 04 on a server without the travel booth handling: upload, then the 81 18 answer
        /// retail sent after an upload with code (crashover2k uploadcodebits 235, abilitychangecoder 61114).
        /// </summary>
        public static void ProcessUploadRequest(WorldClient client)
        {
            if (client == null) return;
            QueueUpload(client, reportHardlineStatus: false);
            client.FlushQueue();
        }

        internal static void PublishLearn(WorldClient client,AbilityAcquisition.Receipt receipt,AbilityAcquisition.Publication publication,bool la=false)
        {
            var packets = new List<byte[]>();
            AddLearnPackets(packets, receipt, la);
            publication.Publish(client, packets.ToArray());
        }

        private static void AddLearnPackets(List<byte[]> packets, AbilityAcquisition.Receipt receipt, bool la)
        {
            uint value = 0x80000000u | ((uint)AbilityAcquisition.Identity(receipt.Goid) << 10) | 1u;
            packets.Add(ServerPackets.BuildInventoryItemDelete(receipt.BagSlot));
            packets.Add(ServerPackets.BuildKnownAbilityAdd(receipt.ArchiveSlot, value));
            if (la) packets.Add(CentralStorage.BuildUploadResult(1, true, CentralStorage.Success));
        }

        /// <summary>Takes one item from storage: 69 00 with the new count, or 5f with PersonalInventoryItem 0 for the last one.</summary>
        public static void TakeOne(WorldClient client, UInt16 storageSlot)
        {
            UInt32 charId = client.playerData.getCharID();
            IWorldDBHandler db = Store.dbManager.WorldDbHandler;
            foreach (CodeStorage.Entry entry in db.GetCodeStorage(charId))
            {
                if (entry.Slot != storageSlot)
                {
                    continue;
                }

                if (entry.Count > 1)
                {
                    db.SetCodeStorageCount(charId, storageSlot, entry.Count - 1);
                    client.messageQueue.addRpcMessage(CodeStorage.BuildUpdate(storageSlot, entry.Goid, entry.Count - 1));
                }
                else
                {
                    // client.dll 0x621e1b20 clears the known-abilities entry and the storage window.
                    db.RemoveCodeStorage(charId, storageSlot);
                    client.messageQueue.addRpcMessage(CodeStorage.BuildRemove(storageSlot));
                    Output.WriteDebugLog("[CODE STORAGE] Last " + entry.Goid + " used from storage slot " + storageSlot);
                }
                return;
            }
        }

        /// <summary>Storage entries as InventoryItems for <see cref="Crafting.MatchIngredients"/> (slot | StorageSlotFlag).</summary>
        public static List<Crafting.InventoryItem> AsIngredients(IEnumerable<CodeStorage.Entry> stored)
        {
            List<Crafting.InventoryItem> items = new List<Crafting.InventoryItem>();
            foreach (CodeStorage.Entry entry in stored)
            {
                items.Add(new Crafting.InventoryItem((UInt16)(Crafting.StorageSlotFlag | entry.Slot), entry.Goid, entry.Count));
            }
            return items;
        }
    }
}
