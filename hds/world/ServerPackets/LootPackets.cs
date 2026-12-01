using System;
using System.Collections.Generic;
using hds.shared;
namespace hds
{
    public partial class ServerPackets
    {
        public void SendLootAccepted(WorldClient client, (byte[] Data, UInt32 Item)[] claimed = null)
        {
            client.messageQueue.addRpcMessage(BuildLootAccepted(claimed ?? Array.Empty<(byte[], UInt32)>()));
            client.FlushQueue();
        }

        /// <summary>Server 81 1a closes the client's container window (client dispatcher 62179a05).</summary>
        internal static byte[] BuildLootClosed() => new byte[] { 0x81, 0x1a };

        /// <summary>
        /// 81 89 Receiver u32, Item u32 (client handler 621e9f60 -> 621e6a00). The client prints "%s received %s."
        /// (0x8000000c) in its Loot chat channel (9), naming the receiver "You" (0x80000014) when it is the player's own
        /// character id and the item by its own name. Every retail Take All answered each taken row with one of these,
        /// after the 81 20 (docs/LOOT-ANNOUNCEMENTS.md).
        /// </summary>
        internal static byte[] BuildLootReceived(UInt32 receiver, UInt32 item)
        {
            var packet = new byte[10];
            packet[0] = 0x81;
            packet[1] = 0x89;
            BitConverter.GetBytes(receiver).CopyTo(packet, 2);
            BitConverter.GetBytes(item).CopyTo(packet, 6);
            return packet;
        }

        /// <summary>
        /// 81 8a Item u32, Team u8 (client handler 621e67f0). With Team 0 the client prints, in its Loot chat channel,
        /// "You would have received %s but you have one and it is a singleton." (0x80000085) when its own singleton
        /// check (625f1c10) fails, otherwise "You would have received %s but you did not have room in your inventory."
        /// (0x8000000d). Retail sent Team 0 for each row a solo Take All could not place.
        /// </summary>
        internal static byte[] BuildLootNotReceived(UInt32 item)
        {
            var packet = new byte[7];
            packet[0] = 0x81;
            packet[1] = 0x8a;
            BitConverter.GetBytes(item).CopyTo(packet, 2);
            return packet;
        }

        /// <summary>The retail order after a Take All's 81 20: one 81 8a per row left behind, then one 81 89 per taken row.</summary>
        internal static List<byte[]> BuildLootAnnouncements(UInt32 receiver, IEnumerable<UInt32> taken, IEnumerable<UInt32> leftBehind)
        {
            var packets = new List<byte[]>();
            foreach (UInt32 item in leftBehind) packets.Add(BuildLootNotReceived(item));
            foreach (UInt32 item in taken) packets.Add(BuildLootReceived(receiver, item));
            return packets;
        }

        /// <summary>81 20 removes each listed claimed identity; unclaimed items must not be listed.</summary>
        internal static byte[] BuildLootAccepted((byte[] Data, UInt32 Item)[] claimed)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_LOOT_ACCEPTED_RESPONSE,0);
            pak.AddUint16(12, 1); // ItemArray offset
            pak.AddUint32(0, 1); // Status
            pak.AddUint32(0, 1); // InfoAmount
            pak.AddUint16((UInt16)claimed.Length, 1);
            foreach ((byte[] data, UInt32 item) in claimed)
            {
                pak.AddByteArray(data);
                pak.AddUint32(item, 1);
            }
            return pak.ReturnFinalPacket();
        }
    }
}
