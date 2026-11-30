using System;
using System.Collections.Generic;
using System.Text;

using hds.shared;

namespace hds
{
    public readonly struct WhoEntry
    {
        public string Handle { get; }
        public string FactionName { get; }
        public UInt32 Discipline { get; }
        public byte Level { get; }
        public bool IsOnTeam { get; }

        public WhoEntry(string handle, string factionName, UInt32 discipline, byte level, bool isOnTeam)
        {
            Handle = handle ?? string.Empty;
            FactionName = factionName ?? string.Empty;
            Discipline = discipline;
            Level = level;
            IsOnTeam = isOnTeam;
        }
    }

    public partial class ServerPackets
    {
        public const int MaxWhoEntries = 25;

        /// <summary>
        /// Retail 81 53 /who reply (<c>Characters</c> array + <c>TooMany</c> flag).
        /// Header: <c>81 53</c>, array offset <c>05 00</c>, <c>TooMany</c> u8, <c>Count</c> u16 LE.
        /// Each 11-byte entry: <c>00</c>, <c>CharacterNameOffset</c> u16 LE (relative to entry start),
        /// <c>FactionNameOffset</c> u16 LE (relative to entry start), <c>Discipline</c> u32 LE,
        /// <c>CharacterLevel</c> u8, <c>IsOnTeam</c> u8; followed by sized NUL-terminated Latin-1 string pairs.
        /// Verified against client.dll (0x621628a0, 0x621207d0) and retail captures
        /// (PacketsWhiteHallwaysWarboyTeleportDoors:5187, PacketsDoorsAloneInWhiteHalls:784, ProxyM2:3015, ProxyM2_5:10338/10373).
        /// </summary>
        public static byte[] BuildWhoResponse(IReadOnlyList<WhoEntry> entries, bool tooMany)
        {
            int count = entries == null ? 0 : entries.Count;
            byte[][] handleBytes = new byte[count][];
            byte[][] factionBytes = new byte[count][];
            for (int i = 0; i < count; i++)
            {
                handleBytes[i] = Encoding.Latin1.GetBytes(entries[i].Handle ?? string.Empty);
                factionBytes[i] = Encoding.Latin1.GetBytes(entries[i].FactionName ?? string.Empty);
            }

            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_CHAT_WHO_RESPONSE, 0);
            pak.AddUint16(5, 1); // offset to Characters array (right after TooMany)
            pak.AddByte(tooMany ? (byte)1 : (byte)0);
            pak.AddUint16((UInt16)count, 1);

            int stringPos = 7 + (count * 11);
            for (int i = 0; i < count; i++)
            {
                int entryPos = 7 + (i * 11);
                UInt16 handleOffset = (UInt16)(stringPos - entryPos);
                stringPos += handleBytes[i].Length + 3;
                UInt16 factionOffset = (UInt16)(stringPos - entryPos);
                stringPos += factionBytes[i].Length + 3;

                pak.AddByte(0x00);
                pak.AddUint16(handleOffset, 1);
                pak.AddUint16(factionOffset, 1);
                pak.AddUint32(entries[i].Discipline, 1);
                pak.AddByte(entries[i].Level);
                pak.AddByte(entries[i].IsOnTeam ? (byte)1 : (byte)0);
            }

            for (int i = 0; i < count; i++)
            {
                pak.AddUint16((UInt16)(handleBytes[i].Length + 1), 1);
                pak.AddByteArray(handleBytes[i]);
                pak.AddByte(0x00);

                pak.AddUint16((UInt16)(factionBytes[i].Length + 1), 1);
                pak.AddByteArray(factionBytes[i]);
                pak.AddByte(0x00);
            }

            return pak.ReturnFinalPacket();
        }

        public void SendWhoCMD(WorldClient client, IReadOnlyList<WhoEntry> entries, bool tooMany)
        {
            if (client == null)
            {
                return;
            }
            client.messageQueue.addRpcMessage(BuildWhoResponse(entries, tooMany));
            client.FlushQueue();
        }

        public void SendWhoCMD(WorldClient client)
        {
            List<WhoEntry> entries = CommandHandler.CollectOnlineWhoEntries(string.Empty, out bool tooMany);
            SendWhoCMD(client, entries, tooMany);
        }

        public void sendWhereami(WorldClient client, byte[] xPos, byte[] yPos, byte[] zPos)
        {
            WorldClient target = client ?? Store.currentClient;
            if (target == null)
            {
                return;
            }
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_CHAT_WHEREAMI_RESPONSE, 0);
            pak.AddByteArray(xPos);
            pak.AddByteArray(yPos);
            pak.AddByteArray(zPos);
            pak.AddByte(0x07);
            pak.AddByte(0x01);
            pak.AddByte(0x00);
            target.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
            target.FlushQueue();
        }
    }
}
