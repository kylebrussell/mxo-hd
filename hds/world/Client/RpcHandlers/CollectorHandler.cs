using System;
using System.Collections.Generic;
using hds.shared;

namespace hds
{
    public sealed class CollectorExchange
    {
        public UInt16 RewardSlot { get; }
        public IReadOnlyList<(UInt16 Slot, int Remaining)> Consumed { get; }

        public CollectorExchange(UInt16 rewardSlot, IReadOnlyList<(UInt16 Slot, int Remaining)> consumed)
        {
            RewardSlot = rewardSlot;
            Consumed = consumed;
        }
    }

    /// <summary>The native collector dialog. Azuna exchanges ten Function Data for her surveillance.</summary>
    internal static class CollectorHandler
    {
        private const UInt32 AzunaStaticId = 0x2890033d;
        private const UInt32 StoryCollectorStaticId = 0x07a005ac;
        internal const UInt32 FunctionData = 48150;
        private const UInt32 Surveillance = 48149;
        private const int RequiredData = 10;
        private const float InteractionDistance = 450;
        private const UInt32 OfferText = 0x040006c3;
        private const UInt32 ClosingText = 0x040006c0;

        private static (double X, double Y, double Z) InteractionPosition(StaticWorldObject collector)
        {
            // Retail-client QA on 2026-11-11 placed the player beside Azuna here. Her drawn position
            // is about 8.5 m from the static's CSV origin, beyond the collector interaction radius.
            return collector.metrId == 2 && collector.mxoStaticId == AzunaStaticId
                ? (-146195, -55, 50682)
                : (collector.pos_x, collector.pos_y, collector.pos_z);
        }

        internal static string GetRefusal(WorldClient client, out bool ignoreSilently)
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
                return "You cannot use a collector while trading.";
            }
            if (client.playerData.isDead || client.playerData.duelDeath || client.playerData.isJackoutInProgress)
            {
                return "You cannot use a collector right now.";
            }
            if (CombatManager.GetHandler(client).isCombatRunning)
            {
                return "You cannot use a collector while in combat.";
            }
            return null;
        }

        public static bool TryOpen(WorldClient client, StaticWorldObject collector)
        {
            bool azuna = collector?.mxoStaticId == AzunaStaticId && collector.metrId == 2;
            bool story = collector?.mxoStaticId == StoryCollectorStaticId && collector.metrId == 3;
            if (!azuna && !story)
            {
                return false;
            }
            string refusal = GetRefusal(client, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return true;
            }
            if (refusal != null)
            {
                new ServerPackets().sendSystemChatMessage(client, refusal, "BROADCAST");
                client.FlushQueue();
                return true;
            }
            if (!CanReach(client, collector))
            {
                new ServerPackets().sendSystemChatMessage(client, azuna ? "Move closer to Azuna to trade." : "Move closer to the collector to trade.", "BROADCAST");
                client.FlushQueue();
                return true;
            }

            client.playerData.activeCollector = collector;
            byte[] session = Guid.NewGuid().ToByteArray();
            client.messageQueue.addRpcMessage(CollectorPosition(session, collector));
            client.messageQueue.addRpcMessage(CollectorText(session, azuna ? OfferText : 0x040006e2, azuna ? ClosingText : 0x04000640));
            if (story)
            {
                List<Mission> offers = MissionTickets.MerovingianOffers();
                for (byte index = 0; index < offers.Count; index++)
                {
                    client.messageQueue.addRpcMessage(CollectorItem(session, 0, offers[index].entryItem, false,
                        index, 0x040006e2u + index, 0x04000640));
                }
            }
            else
            {
                for (int item = 0; item < RequiredData; item++)
                {
                    client.messageQueue.addRpcMessage(CollectorItem(session, FunctionData, item == 0 ? Surveillance : 0, false));
                }
            }
            client.messageQueue.addRpcMessage(CollectorItem(session, 0, 0, true));
            client.FlushQueue();
            return true;
        }

        public static void Exchange(WorldClient client, byte[] payload)
        {
            // 81 16 <item-set index u8> <prize-index count u16>. These collectors offer fixed prizes.
            if (client?.playerData == null || payload == null)
            {
                return;
            }
            StaticWorldObject collector = client.playerData.activeCollector;
            if (collector == null || payload.Length != 3 || payload[1] != 0 || payload[2] != 0)
            {
                return;
            }
            string refusal = GetRefusal(client, out bool ignoreSilently);
            if (ignoreSilently)
            {
                client.playerData.activeCollector = null;
                return;
            }
            if (refusal != null)
            {
                client.playerData.activeCollector = null;
                new ServerPackets().sendSystemChatMessage(client, refusal, "BROADCAST");
                Close(client, false);
                return;
            }

            bool story = collector.mxoStaticId == StoryCollectorStaticId && collector.metrId == 3;
            List<Mission> offers = story ? MissionTickets.MerovingianOffers() : null;
            if (payload[0] >= (story ? offers.Count : 1))
            {
                return;
            }
            client.playerData.activeCollector = null;
            if (!CanReach(client, collector))
            {
                Close(client, false);
                return;
            }
            UInt32 reward = story ? offers[payload[0]].entryItem : Surveillance;

            CollectorExchange exchange;
            try
            {
                exchange = Store.dbManager.WorldDbHandler.ExchangeCollectorItems(
                    client.playerData.getCharID(), story ? 0 : FunctionData, story ? 0 : RequiredData, reward,
                    uniqueReward: story || ItemRules.IsSingleton(reward));
            }
            catch (MySqlConnector.MySqlException error)
            {
                Output.WriteDebugLog("[COLLECTOR] Exchange failed: " + error.Message);
                exchange = null;
            }

            var packets = new ServerPackets();
            if (exchange == null)
            {
                packets.sendSystemChatMessage(client, ItemRules.IsSingleton(reward) && !story
                    ? ItemRules.CollectorDuplicateSingleton : story
                    ? "You already have that mission ticket, or your inventory is full."
                    : "Azuna requires ten Function Data and room for her surveillance.", "BROADCAST");
                Close(client, false);
                return;
            }

            NotifyExchange(client, exchange, reward);
            Close(client, true);
        }

        internal static void NotifyExchange(WorldClient client, CollectorExchange exchange, UInt32 reward)
        {
            var packets = new ServerPackets();
            foreach ((UInt16 slot, int remaining) in exchange.Consumed)
            {
                if (remaining == 0)
                {
                    packets.sendInventoryItemDelete(slot, client);
                }
                else
                {
                    client.messageQueue.addRpcMessage(ItemStacks.BuildStackCount(slot, remaining));
                }
            }
            packets.sendInventoryItemAdd(exchange.RewardSlot, reward, 0, 0, client);
        }

        private static bool CanReach(WorldClient client, StaticWorldObject collector)
        {
            if (client.playerData.getDistrictId() != collector.metrId)
            {
                return false;
            }
            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref x, ref y, ref z);
            var position = InteractionPosition(collector);
            double dx = x - position.X, dz = z - position.Z;
            return Math.Abs(y - position.Y) <= InteractionDistance &&
                   dx * dx + dz * dz <= InteractionDistance * InteractionDistance;
        }

        public static bool DropsFunctionData(Mob mob)
        {
            if (mob.missionInstance != 0 || mob.getDistrict() != 2 || mob.getName() != "Override Function")
            {
                return false;
            }
            // The captured Creston Heights spawns are around Azuna's museum floor.
            StaticWorldObject azuna = DataLoader.getInstance().getObjectValues(AzunaStaticId, 2);
            return azuna?.metrId == 2 && Math.Abs(mob.getYPos() - azuna.pos_y) <= 600 &&
                   HorizontalDistanceSquared(mob.getXPos(), mob.getZPos(), azuna) <= 4000 * 4000;
        }

        private static double HorizontalDistanceSquared(double x, double z, StaticWorldObject collector)
        {
            double dx = x - collector.pos_x;
            double dz = z - collector.pos_z;
            return dx * dx + dz * dz;
        }

        // Retail sent 81 15, 81 13 and one or more 81 14 rows followed by a final empty 81 14.
        private static byte[] CollectorPosition(byte[] session, StaticWorldObject collector)
        {
            PacketContent packet = new PacketContent();
            packet.AddHexBytes("8115");
            packet.AddByteArray(session);
            var position = InteractionPosition(collector);
            packet.AddDoubleLtVector3d(position.X, position.Y, position.Z);
            packet.AddFloat(InteractionDistance, 1);
            packet.AddHexBytes("0000000000"); // visible trade and requirements, all required, fixed prizes, first set
            return packet.ReturnFinalPacket();
        }

        private static byte[] CollectorText(byte[] session, UInt32 offerText, UInt32 closingText)
        {
            PacketContent packet = new PacketContent();
            packet.AddHexBytes("8113");
            packet.AddByteArray(session);
            packet.AddUint32(offerText, 1); // InitialID
            packet.AddUint32(offerText, 1); // IncompleteID
            packet.AddUint32(offerText, 1); // CompleteID
            packet.AddUint32(closingText, 1);
            return packet.ReturnFinalPacket();
        }

        private static byte[] CollectorItem(byte[] session, UInt32 required, UInt32 prize, bool final,
            byte itemSet = 0, UInt32 offerText = 0, UInt32 closingText = 0)
        {
            PacketContent packet = new PacketContent();
            packet.AddHexBytes("8114");
            packet.AddByteArray(session);
            packet.AddByte(itemSet);
            packet.AddUint32(required, 1);
            packet.AddUint32(0, 1); // ReqData
            packet.AddUint32(prize, 1);
            packet.AddUint32(0, 1); // PrizeData
            packet.AddByte(final ? (byte)1 : (byte)0);
            packet.AddUint32(offerText, 1);
            packet.AddUint32(offerText, 1);
            packet.AddUint32(offerText, 1);
            packet.AddUint32(closingText, 1);
            return packet.ReturnFinalPacket();
        }

        private static void Close(WorldClient client, bool showClosing)
        {
            client.messageQueue.addRpcMessage(new byte[] { 0x81, 0x17, 0, 0, 0, 0, showClosing ? (byte)1 : (byte)0 });
            client.FlushQueue();
        }
    }
}
