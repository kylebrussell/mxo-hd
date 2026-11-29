using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using hds.shared;

namespace hds
{
    public partial class ServerPackets
    {
        /// <summary>
        /// Horizontal range in world units (cm) for non-shout area say (<c>28 10 00</c>) and free-text emotes
        /// (<c>28 20 00</c>), matching <c>ViewVisibleThread.ViewRange</c> (50 m). Shouts (<c>28 10 01</c>) reach
        /// the entire district.
        /// </summary>
        public const double AreaChatRange = 5000.0;

        /// <summary>
        /// Builds a retail <c>2e</c> area/shout/emote chat message preserving the <c>bShout</c> byte at offset +2
        /// (verified against PacketsGotIntoHelAgain.log.txt:38466).
        /// </summary>
        public static byte[] BuildAreaChatMessage(byte channel, bool isShout, UInt32 charId, string handle, string message)
        {
            byte[] handleBytes = Encoding.Latin1.GetBytes(handle ?? string.Empty);
            byte[] messageBytes = Encoding.Latin1.GetBytes(message ?? string.Empty);
            UInt32 offsetMessage = (uint)(36 + handleBytes.Length + 3);

            PacketContent pak = new PacketContent();
            pak.AddByte((byte)RPCResponseHeaders.SERVER_CHAT_MESSAGE_RESPONSE);
            pak.AddByte(channel);
            pak.AddByte(isShout ? (byte)1 : (byte)0);
            pak.AddUint32(charId, 1);
            pak.AddUint32(36, 1);
            pak.AddUint32(offsetMessage, 1);
            pak.AddHexBytes("000000000000000000000000000000000000000000"); // 21 reserved/header bytes
            pak.AddUint16((UInt16)(handleBytes.Length + 1), 1);
            pak.AddByteArray(handleBytes);
            pak.AddByte(0x00);
            pak.AddUint16((UInt16)(messageBytes.Length + 1), 1);
            pak.AddByteArray(messageBytes);
            pak.AddByte(0x00);
            return pak.ReturnFinalPacket();
        }

        internal static bool ShouldDeliverAreaChat(WorldClient speaker, WorldClient listener, bool isShout)
        {
            if (speaker?.playerData == null || listener?.playerData == null || listener.IsBot)
            {
                return false;
            }
            if (!speaker.playerData.getOnWorld() || speaker.playerData.DistrictIsLA())
            {
                return false;
            }
            if (!listener.playerData.getOnWorld() || listener.playerData.DistrictIsLA())
            {
                return false;
            }
            if (listener.playerData.getCharID() == speaker.playerData.getCharID())
            {
                return false;
            }
            if (listener.playerData.getDistrictId() != speaker.playerData.getDistrictId())
            {
                return false;
            }
            if (IgnoreFilter.Ignores(listener, speaker))
            {
                return false;
            }
            if (isShout)
            {
                return true;
            }

            if (speaker.playerInstance != null && listener.playerInstance != null)
            {
                double sx = 0, sy = 0, sz = 0;
                double lx = 0, ly = 0, lz = 0;
                NumericalUtils.LtVector3dToDoubles(speaker.playerInstance.Position.getValue(), ref sx, ref sy, ref sz);
                NumericalUtils.LtVector3dToDoubles(listener.playerInstance.Position.getValue(), ref lx, ref ly, ref lz);
                double dx = sx - lx;
                double dz = sz - lz;
                if ((dx * dx) + (dz * dz) > AreaChatRange * AreaChatRange)
                {
                    return false;
                }
            }

            return true;
        }

        public void SendChatMessage(WorldClient fromClient, string message, UInt32 charId, string handle, UInt16 scopeId)
        {
            SendChatMessage(fromClient, message, charId, handle, scopeId, false);
        }

        public void SendChatMessage(WorldClient fromClient, string message, UInt32 charId, string handle, UInt16 scopeId, bool isShout)
        {
            WorldClient speaker = fromClient ?? Store.currentClient;
            if (speaker == null)
            {
                return;
            }

            byte[] packet = BuildAreaChatMessage((byte)scopeId, isShout, charId, handle, message);

            switch (scopeId)
            {
                // 20 = Faction_Broadcast - never used ?
                case 18:
                    UInt32 crewId =
                        NumericalUtils.ByteArrayToUint32(speaker.playerInstance.CrewID.getValue(), 1);
                    Store.world.SendRPCToCrewMembers(crewId, speaker, packet, false);
                    break;
                case 19:
                case 20:
                    UInt32 factionId =
                        NumericalUtils.ByteArrayToUint32(speaker.playerInstance.FactionID.getValue(), 1);
                    Store.world.SendRPCToFactionMembers(factionId, speaker, packet, false);
                    break;

                case 21:
                    UInt32 missionTeamId =
                        NumericalUtils.ByteArrayToUint32(speaker.playerInstance.MissionTeamID.getValue(), 1);
                    Store.world.SendRPCToMissionTeamMembers(missionTeamId, speaker, packet, false);
                    break;

                default:
                    foreach (WorldClient listener in WorldServer.ClientSnapshot())
                    {
                        if (!ShouldDeliverAreaChat(speaker, listener, isShout))
                        {
                            continue;
                        }
                        listener.messageQueue.addRpcMessage(packet);
                        listener.FlushQueue();
                    }
                    break;
            }
        }

        public void sendSystemChatMessage(WorldClient client, string message, string type)
        {
            client.messageQueue.addRpcMessage(BuildSystemChatMessage(message, type));
            client.FlushQueue();
        }

        internal static byte[] BuildSystemChatMessage(string message, string type)
        {
            byte typeByte;
            switch (type)
            {
                case "SYSTEM":
                    typeByte = 0x07;
                    break;
                case "MODAL":
                    typeByte = 0x17;
                    break;
                case "FRAMEMODAL":
                    typeByte = 0xd7;
                    break;
                case "BROADCAST":
                    typeByte = 0xc7;
                    break;

                default:
                    typeByte = 0x07;
                    break;
            }

            byte[] hexContents =
                StringUtils.hexStringToBytes("00000000000000000024000000000000000000000000000000000000000000000000");

            PacketContent pak = new PacketContent();
            pak.AddByte((byte)RPCResponseHeaders.SERVER_CHAT_MESSAGE_RESPONSE);
            pak.AddByte(typeByte);
            pak.AddByteArray(hexContents);
            pak.AddSizedTerminatedString(message);

            return pak.ReturnFinalPacket();
        }
    }
}
