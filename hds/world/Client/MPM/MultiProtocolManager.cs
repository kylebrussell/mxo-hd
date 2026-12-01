using System;
using System.Buffers.Binary;
using System.Collections;

using hds.shared;

namespace hds{


	public class MultiProtocolManager{

		private int offset;
		private byte[] buffer;
		
		private readonly Protocol03Manager man03;
		private readonly Protocol04Manager man04;

        public MultiProtocolManager() {

            offset = 0;
            buffer = null;
            man03 = new Protocol03Manager();
            man04 = new Protocol04Manager();

        }

		
		private void ParsePlainContent(ref byte[] packetData){
			
			Store.currentClient.messageQueue.addRawMessage(packetData);
		}
		
		private void ParseContent(byte[] packetData, int length){

			if (packetData == null || length <= 0 || length > packetData.Length)
			{
				return;
			}

			buffer = packetData;
			offset = 0; //initialize to initial byte
			
            byte temp = packetData[offset++];
            bool isAck = (temp & 0x02) != 0;
            bool isResetDone = (temp & 0x40) != 0;
            bool hasSimTime = (temp & 0x80) != 0;

            /* Flag Field
             * 1 - unknown / nothing
               2 - isAck (should always be )
               3 - unknown currently
               4 - unknown currently
               5 - SERVERFLAGS_RESETRCC 
               6 - CLIENTFLAGS_RESETDONE (so its done)
               7 - SERVERFLAG_SIMTIME (aka 0x82, 0xc2)
            */

            if (!isAck)
            {
                Output.WriteDebugLog("[WARNING] Packet has acked not set and is encrypted");
            }

            if (hasSimTime)
            {
                if (offset + 4 > length) return;
                float simTime = BinaryPrimitives.ReadSingleLittleEndian(packetData.AsSpan(offset, 4));
                offset += 4;
                Store.currentClient.playerData.setClientSimTime(simTime);
            }


            if (isResetDone)
            {
                Output.WriteDebugLog("[CLIENT] CLIENTFLAGS_RESETDONE received");
                var resetClient = Store.currentClient;
                long resetEpoch = resetClient.TransportFence.Capture();
                try
                {
                // No transport gate around life/control cleanup: those paths can flush other clients.
                SafeFloorProbe.ClearBeforeEpoch(resetClient, resetEpoch);
                PosterBoxFloorProbe.Clear(resetClient);
                AbilityAuras.Clear(resetClient, announce: false);
                EmoteHandler.ClearEmoteStance(resetClient);
                TeleportHandler.CancelEmergencyJackout(resetClient, notify: false);
                resetClient.playerData.setOnWorld(false);
                if (!resetClient.TransportFence.ApplyReset(resetEpoch, () =>
                {
                // Reset comm
                Store.currentClient.playerData.setCseq(0);
                Store.currentClient.playerData.setSseq(0);
                Store.currentClient.playerData.setPss(0x00);
                Store.currentClient.playerData.setRPCShutDown(false);
                Store.currentClient.playerData.setRPCCounter(0);
                // The client's counters started again: what was sent before can't be resent with its old counter
                Store.currentClient.messageQueue.ForgetSentRpcs(resetClient.playerData.DistrictIsLA());
                Store.currentClient.messageQueue.ForgetWorldObjects();
                man04.ResetReceiveWindow();
                Store.currentClient.viewMan.Clear();
                Store.currentClient.playerData.worldChangePending = false;
                })) return;
                // The client dropped all its views with the old world, and any fight with them.
                CombatManager.GetHandler(Store.currentClient).AbandonCombat();
                TradeHandler.Abort(Store.currentClient);
                SubwayHandler.Forget(Store.currentClient);
                lock (Store.currentClient.playerData.openDoors)
                {
                    Store.currentClient.playerData.openDoors.Clear(); // their views went with the old world
                }
                PlayerHandler handler = new PlayerHandler();
                QueueWorldSetup(handler, attributesFirst: !resetClient.playerData.DistrictIsLA());
                BuddylistHandler.FlushDeferredPresence(resetClient);
                }
                finally { resetClient.TransportFence.Resume(resetEpoch); }
            }


			if (length > 1 && isAck)
			{
				//Not just ACK nor Resetting

				if (offset < length && packetData[offset] == 0x05)
				{
					offset = offset + 4 <= length ? offset + 4 : length;
					Output.writeToLogForConsole("Its a 05 Packet");
					Store.currentClient.messageQueue.ackOnlyCount = Store.currentClient.messageQueue.ackOnlyCount + 1;
					Store.currentClient.FlushQueue();
					// We dont need a handler for 05 Packets (as there is only one as i see lol)

				}

				if (offset < length && packetData[offset] == 0x03)
				{
					// Is a 03 packet
					offset++;
					offset = man03.ParseSlice(offset, buffer, length);
				}


				if (offset < length)
				{
					// There is no more info if we'r out of offset

					if (packetData[offset] == 0x04)
					{
						// Is a 04 packet
						offset++;
						offset = man04.ParseSlice(offset, buffer, length);
					}
				}

				if (Store.currentClient.messageQueue.ObjectMessagesQueue.Count == 0 &&
				    Store.currentClient.messageQueue.RPCMessagesQueue.Count == 0)
				{
					// nothing to send ? we should really ack something then
					Store.currentClient.messageQueue.ackOnlyCount = Store.currentClient.messageQueue.ackOnlyCount + 1;
					Store.currentClient.FlushQueue();
				}

			}
			else
			{
				// we have just ackonly but we need to send it 
				Store.currentClient.messageQueue.ackOnlyCount++;
			}
			
		}
	
		
		public void Parse(bool encryptedPacket,byte[] packetData){
            if (packetData == null) return;
            ParseSlice(encryptedPacket, packetData, packetData.Length);
		}

		internal void ParseSlice(bool encryptedPacket, byte[] packetData, int length){
            if (packetData == null || length <= 0 || length > packetData.Length) return;

            if (!encryptedPacket){
                byte[] plain = packetData.Length == length ? packetData : packetData.AsSpan(0, length).ToArray();
                // UDP Session is not established and packet is not encrypted - only a verified >=15-byte init is accepted.
                if (!Store.currentClient.playerData.getUDPSEssionEstablished()){
                    Output.WriteUnencryptedPacketLog(plain,"CLIENT");
                    if (plain.Length >= 15)
                    {
                        var tempIniHelper = new PlayerHandler();
                        if (!tempIniHelper.processInitUDPSession(ref plain))
                        {
                            return;
                        }
                        Store.currentClient.playerData.setUDPSessionEstablished(true);
                        Store.currentClient.playerData.setPss(0x00);
                        QueueWorldSetup(tempIniHelper, attributesFirst: false);
                    }
                    return;
                }

                Output.WriteUnencryptedPacketLog(plain,"CLIENT");
                ParsePlainContent(ref plain);
                return;
            }

            // Parse encrypted directly from caller-provided buffer slice (zero allocation).
            ParseContent(packetData, length);
		}

        private static void QueueWorldSetup(PlayerHandler handler, bool attributesFirst)
        {
            Store.currentClient.messageQueue.QueueWorldSetup(() =>
            {
                // The LA and initial handshake send the world command before the friend and ignore lists.
                if (attributesFirst) handler.processAttributes();
                handler.processPlayerSetup();
                if (!attributesFirst) handler.processAttributes();
            });
        }
		
		
	}
}

