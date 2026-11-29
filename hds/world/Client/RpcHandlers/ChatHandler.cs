using System;
using System.Collections.Generic;
using System.Text;
using hds.shared;

namespace hds
{
    public class ChatHandler
    {

        private ChatCommandsHelper chatCommands;


        public void processChat(ref byte[] packetData)
        {

            //10 00 08 00 00 00 00 06 00 3f 53 61 76 65 00
            // The text length is a u16 (it used to be read as one byte, which broke lines over 255 characters).
            SocialRequests.ChatLine line;
            if (!SocialRequests.TryParseChat(packetData, out line) || string.IsNullOrEmpty(line.Text))
            {
                return;
            }

            UInt16 typeId = line.Channel;
            chatCommands = new ChatCommandsHelper();
            {
                string text = line.Text;

                if (text[0] == '?')
                {
                    //Maybe a parameter			
                    chatCommands.parseCommand(text); // Parse for commands
                }
                else if (ChatRoomHandler.TrySendRoomLine(Store.currentClient, packetData, text))
                {
                    // /room <room> <text>
                }
                else if (SocialHandler.TrySendGroupChat(Store.currentClient, line.Channel, text))
                {
                    // Crew, faction or team channel.
                }
                else
                {
                    // Area say (28 10 00), shout (28 10 01), or free-text emote (28 20 00).
                    ServerPackets pak = new ServerPackets();
                    pak.SendChatMessage(Store.currentClient, text, Store.currentClient.playerData.getCharID(), StringUtils.charBytesToString_NZ(Store.currentClient.playerInstance.CharacterName.getValue()), typeId, line.IsShout);
                }
            }

        }

        public void ProcessWhisperPlayer(ref byte[] rpcData)
        {
            // 29 07 00 2e 00 00 <counter> 25 00 "SOE+MXO+Vector-Hostile+AfterWhoruNeo" 23 00 <text>
            // (mxopackets1_entilsar_enti_lastday2 21:45:22; the counter went 00, 01, 02 ... per tell).
            WorldClient senderClient = Store.currentClient;
            string receiverHandleServerString;
            string receiverMessage;
            if (senderClient == null || rpcData == null || rpcData.Length < 6 ||
                !SocialRequests.TryReadSized(rpcData, (rpcData[0] | (rpcData[1] << 8)) - 1, out receiverHandleServerString) ||
                !SocialRequests.TryReadSized(rpcData, (rpcData[2] | (rpcData[3] << 8)) - 1, out receiverMessage))
            {
                return;
            }

            if (string.IsNullOrEmpty(receiverMessage))
            {
                return;
            }

            byte chatCounter = rpcData[5];
            // Validate the SOE+MXO+<world>+<handle> prefix against this server's world name so tells addressed to
            // another world (e.g. "/tell Vector.QAFriend hi") do not leak to a same-named local player.
            if (!MailPackets.TryLocalRecipient(receiverHandleServerString, ChatAddress.WorldName, out string cleanHandle))
            {
                SocialHandler.Send(senderClient, SocialPackets.TellResult(chatCounter, false));
                return;
            }

            WorldClient receiver = SocialHandler.FindOnlineByHandle(cleanHandle);
            if (receiver != null && receiver != senderClient && IgnoreFilter.Ignores(receiver, senderClient))
            {
                // The chat service refused a tell to a player who ignores the sender (LTOBJSRV_SOECHAT_IGNORING).
                SocialHandler.Send(senderClient, SocialPackets.TellResult(chatCounter, IgnoreListPackets.Ignoring));
                return;
            }
            if (receiver != null)
            {
                string sender = ChatAddress.Of(SocialHandler.HandleOf(senderClient));
                SocialHandler.Send(receiver, SocialPackets.ChatMessage(SocialPackets.ChatTell, 0, sender, receiverMessage));
                if (receiver != senderClient && receiver.playerInstance.AFK.getValue()[0] != 0)
                    ClientActionsHandler.Notice(senderClient, SocialHandler.HandleOf(receiver) + " is away.");
            }

            // Retail answered every tell with 2c: delivered, or 41 when nobody had that handle.
            SocialHandler.Send(senderClient, SocialPackets.TellResult(chatCounter, receiver != null));
        }
    }
}
