using System;
using System.Data.Common;
using System.Linq;
using hds.shared;

namespace hds{

    class VendorHandler{
        public const double MaxOpenHorizontalDistance = 1500.0;
        public const double MaxOpenVerticalDistance = 1000.0;
        public const double MaxSessionHorizontalDistance = 2500.0;
        public const double MaxSessionVerticalDistance = 1500.0;

        internal static void ClearSession(WorldClient client)
        {
            if (client?.playerData == null) return;
            client.playerData.activeVendor = null;
            client.playerData.activeVendorHasAnchor = false;
            client.playerData.activeCollector = null;
        }

        internal static bool IsWithinDistance(WorldClient client, double targetX, double targetY, double targetZ,
            double maxHorizontal, double maxVertical)
        {
            if (client?.playerInstance == null) return false;
            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref x, ref y, ref z);
            double dx = x - targetX;
            double dz = z - targetZ;
            return Math.Abs(y - targetY) <= maxVertical &&
                   dx * dx + dz * dz <= maxHorizontal * maxHorizontal;
        }

        internal static bool IsWithinSessionRange(WorldClient client)
        {
            var data = client?.playerData;
            if (data == null || !data.activeVendorHasAnchor) return true;
            return IsWithinDistance(client, data.activeVendorAnchorX, data.activeVendorAnchorY, data.activeVendorAnchorZ,
                MaxSessionHorizontalDistance, MaxSessionVerticalDistance);
        }

        internal static bool CanOpenVendor(WorldClient client, StaticWorldObject merchant, out string refusal)
        {
            refusal = null;
            var data = client?.playerData;
            if (data == null || client.playerInstance == null ||
                !data.getOnWorld() || data.worldChangePending || data.waitForRPCShutDown || data.DistrictIsLA() ||
                data.isDead || data.duelDeath || data.isJackoutInProgress ||
                CombatManager.GetHandler(client).isCombatRunning)
            {
                return false;
            }

            if (merchant != null)
            {
                if (merchant.metrId != data.getDistrictId() ||
                    !IsWithinDistance(client, merchant.pos_x, merchant.pos_y, merchant.pos_z,
                        MaxOpenHorizontalDistance, MaxOpenVerticalDistance))
                {
                    refusal = "Move closer to the vendor to trade.";
                    return false;
                }
            }

            return true;
        }

        internal static bool HasSession(WorldClient client)
        {
            var data = client?.playerData;
            if (data != null && client.playerInstance != null &&
                data.activeVendor != null && data.activeVendor.metrId == data.getDistrictId() &&
                data.activeVendorGeneration == data.worldGeneration &&
                data.getOnWorld() && !data.worldChangePending && !data.waitForRPCShutDown && !data.DistrictIsLA() &&
                !data.isDead && !data.duelDeath && !data.isJackoutInProgress &&
                !CombatManager.GetHandler(client).isCombatRunning &&
                IsWithinSessionRange(client))
            {
                return true;
            }

            if (data != null)
            {
                data.activeVendor = null;
                data.activeVendorHasAnchor = false;
            }
            return false;
        }

        /// <summary>Native6210ab10 reads Appraise and Slot as separate bytes. Normal sales are00+slot.</summary>
        internal static UInt16 ParseSellSlot(byte[] packet) => packet[1];

        public void processBuyItem(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (client?.playerData == null) return;
            lock (client.playerData.craftingSync) BuyItem(client, packet);
        }
        private static void BuyItem(WorldClient client, byte[] packet)
        {
            var stamp = new AbilityAcquisition.Publication(client);
            if (!HasSession(client))
            {
                RefuseBuy(client, stamp, "Open a vendor before trading.");
                return;
            }
            if (VendorBuyback.TryBuyback(packet))
            {
                VendorBuyback.Handle(client, true);
                return;
            }
            if (packet.Length != 5 || packet[4] != 0)
            {
                RefuseBuy(client, stamp, "This vendor purchase request is not supported.");
                return;
            }
            UInt32 itemGoID = BitConverter.ToUInt32(packet, 0);
            if (Array.IndexOf(client.playerData.activeVendor.items, itemGoID) < 0)
            {
                RefuseBuy(client, stamp, "This vendor does not sell that item.");
                return;
            }

            if (AbilityProgression.IsAbilityCode(itemGoID))
            {
                AbilityAcquisition.Receipt receipt;
                try
                {
                    receipt = Store.dbManager.WorldDbHandler.AcquireAbility(stamp.Character, itemGoID, VendorPricing.GetBuyPrice(itemGoID));
                }
                catch (Exception error)
                {
                    Output.WriteDebugLog("[ABILITY ACQUISITION] Purchase refused/rolled back: " + error.Message);
                    RefuseBuy(client, stamp, PurchaseRefusal(error));
                    return;
                }
                byte[][] acquiredPackets={ServerPackets.BuildAbilityCodeAdd(receipt.BagSlot,itemGoID),
                    ServerPackets.BuildInfoDelta((long)receipt.Cash-receipt.BeforeCash,ServerPackets.InfoReasonVendorBuy),
                    ServerPackets.BuildInfoCurrent(receipt.Cash,ServerPackets.InfoReasonVendorBuy),
                    ServerPackets.BuildAbilityCodeBuyAck(itemGoID,receipt.Price)};
                if (stamp.PublishPurchase(client, receipt.Cash, acquiredPackets)) client.FlushQueue();
                return;
            }
            (ushort Slot, int Count, uint Cash, uint Price) receiptItem;
            try
            {
                receiptItem = Store.dbManager.WorldDbHandler.PurchaseVendorItem(stamp.Character, itemGoID);
            }
            catch (Exception error) when (error is AbilityAcquisition.Refusal || error is DbException || error is InvalidOperationException)
            {
                Output.WriteDebugLog($"[VENDOR] Purchase refused char={stamp.Character} item={itemGoID}: {error.Message}");
                RefuseBuy(client, stamp, PurchaseRefusal(error));
                return;
            }
            var (slot, count, cash, price) = receiptItem;
            const uint reason = ServerPackets.InfoReasonVendorBuy;
            var added = count == 1 ? ServerPackets.BuildInventoryItemAdd(slot, itemGoID, 0, 0x10) : ItemStacks.BuildStackCount(slot, count);
            Output.WriteDebugLog($"[VENDOR] Bought char={stamp.Character} item={itemGoID} slot={slot} count={count} price={price} cash={cash}");
            if (stamp.PublishPurchase(client, cash, added, ServerPackets.BuildInfoDelta(-(long)price, reason),
                ServerPackets.BuildInfoCurrent(cash, reason), ServerPackets.BuildVendorBuyAck(itemGoID, ServerPackets.DefaultItemDescriptor, price)))
                client.FlushQueue();
        }

        private static string PurchaseRefusal(Exception error) => error is AbilityAcquisition.Refusal ? error.Message :
            "The purchase could not be completed. Your information was kept.";

        private static void RefuseBuy(WorldClient client, AbilityAcquisition.Publication stamp, string message)
        {
            if (stamp.Publish(client, ServerPackets.BuildSystemChatMessage(message, "BROADCAST"), VendorBuyback.RefusalAck()))
                client.FlushQueue();
        }

        public void processSellItem(ref byte[] packet)
        {
            WorldClient client=Store.currentClient;
            if (client?.playerData == null) return;
            lock(client.playerData.craftingSync)
            {
                if (!HasSession(client))
                {
                    ClientActionsHandler.Notice(client, "Open a vendor before trading.");
                    client.FlushQueue();
                    return;
                }
                if(!VendorTrading.TrySellRequest(packet,out bool appraise,out byte slot))return;
                if(!appraise){VendorBuyback.Handle(client,false,slot);return;}
                var db=Store.dbManager.WorldDbHandler;
                Crafting.InventoryItem item=db.GetInventoryItems(client.playerData.getCharID()).FirstOrDefault(i=>i.Slot==slot);
                if(item.Goid==0){ClientActionsHandler.Notice(client,"There is nothing to sell in that slot.");client.FlushQueue();return;}
                uint quote=VendorPricing.GetSellPrice(item.Goid);
                if(quote==0){ClientActionsHandler.Notice(client,"This item cannot be sold.");client.FlushQueue();return;}
                client.messageQueue.addRpcMessage(ServerPackets.BuildVendorItemSellAck(item.Goid,item.Count,quote,true));
                client.FlushQueue();
            }
        }
    }
}
