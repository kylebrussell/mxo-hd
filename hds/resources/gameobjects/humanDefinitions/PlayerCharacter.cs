using System;
using System.Collections.Generic;
using System.Linq;
using hds.shared;

namespace hds
{
    public class PlayerCharacter : Object12
	{
	    private int parseAttributesPack(ref Attribute[] attList,int maxGroups,ref byte[] data,int offset){
			
			for(int i = 0;i<maxGroups;i++){
				byte groupIndicator = BufferHandler.readByte(ref data,ref offset);
				int basePos = i*7;
				//Output.WriteLine("Parsing group:"+i);
				
				//Output.WriteLine("Group indicator:"+(int)groupIndicator);
				
				for (int j = 0;j<7;j++){
					if ((groupIndicator & (1<<j))==1){ // Attribute is being updated
						//Output.WriteLine("Updating: "+attList[basePos+j].getName());
					}else{
						//Output.WriteLine("Not Updating: "+attList[basePos+j].getName());
					}
				}
				
				if (groupIndicator<0x80){ // More groups flag is OFF
					break;
				}
				if (groupIndicator==0x00){
					break;
				}
			}
			
			return offset;
		}
		
		/// <summary>
		/// The player's own view (2) in a client protocol 03 section; <paramref name="_offset"/> is at the
		/// sub-view byte. Stores the action, yaw, position and names it carries, forwards the state part to
		/// the other players, and returns the offset after the entry. When the entry can't be walked it
		/// returns the packet length, so nothing after it is misread.
		/// </summary>
		public int parseAutoView(ref byte[] buffer, int _offset) =>
			parseAutoView(buffer, _offset, buffer?.Length ?? 0);

		internal int parseAutoView(byte[] buffer, int _offset, int endOffset)
		{
			if (!SelfViewEntry.TryParseValue(buffer, _offset, endOffset, out SelfViewEntryValue entry, out string failure))
			{
				int rem = Math.Max(0, endOffset - _offset);
				byte[] rest = new byte[rem];
				if (rem > 0) ArrayUtils.copy(buffer, _offset, rest, 0, rem);
				// Not forwarded: without knowing where the update ends, the other players would get the rest of
				// this packet (including the client's RPCs) as view data.
				Output.WriteClientViewRequestLog("[03] Self view not parsed (" + failure + "): " + StringUtils.bytesToString_NS(rest));
				return endOffset;
			}

			if (entry.HasState)
			{
				SelfViewUpdateValue state = entry.State;
				// MovementChecks (MXO_MOVE_CHECKS, on in production): impossible jumps, speed and out-of-district positions
				// are put back like a stunned player's moves.
				if (state.HasPosition && (!state.PositionInWorldUnits || !ControlActions.CanMove(Store.currentClient) ||
				                          !MovementChecks.Admit(Store.currentClient, state.X, state.Y, state.Z)))
				{
					if (!state.PositionInWorldUnits)
						Output.WriteDebugLog($"[03] Corrected invalid self-view position ({state.X:R}, {state.Y:R}, {state.Z:R}) flags={state.Flags:x2}");
					ControlActions.CorrectPosition(Store.currentClient);
					return entry.End;
				}
				#if DEBUG
				Output.WriteLine("[MPM] Parsing selfview Attributes");
				#endif
				if (state.HasAction)
				{
					Action.setValue(state.Action);
				}
				if (state.HasYaw)
				{
					YawInterval.setValue(state.Yaw);
				}
				if (state.HasPosition)
				{
					WorldClient client = Store.currentClient;
					bool moved = !Position.EqualsVector3d(state.X, state.Y, state.Z);
					// Retail closes the Writer on an accepted position change, before the client sends 81 1a.
					if (client.playerData.craftingSession != null && moved)
						CraftingSession.End(client);
					if (client.playerData.isJackoutInProgress && moved)
						TeleportHandler.CancelEmergencyJackout(client, notify: true);
					Position.SetVector3d(state.X, state.Y, state.Z);
					if (moved)
						TradeHandler.OnPositionChanged(client);
                    MovementSampleQa.Record(client, state.X, state.Y, state.Z);
                    MissionProxyIntroduction.AcceptedPosition(Store.currentClient,state.X,state.Y,state.Z);
				}

				// Other players see this player through a view of their own; the update goes there unchanged
				// (less the echoed 0x20 counter). Forward directly from SelfViewUpdateValue without allocating.
				if ((state.Flags & ~SelfViewUpdate.Flag20) != 0)
				{
					ForwardStateToOthers(in state);
				}
			}

			if (entry.LastName != null)
			{
				Output.WriteLine("[MPM] Parsing 02 View");
				RealLastName.setValue(entry.LastName);
				RealFirstName.setValue(entry.FirstName);
			}

			return entry.End;
		}

		private static void ForwardStateToOthers(in SelfViewUpdateValue state)
		{
			Store.world.SendMovementUpdateToAllPlayers(in state, Store.currentClient.playerData.getCharID(), Store.currentClient.playerData.getEntityId());
		}
		
        internal byte[] GetFullSelfViewAttributeGroups()
        {
            var attributes = attributesSelfView.Select((attribute, index) => (index, ValueOf(attribute))).ToArray();
            return PlayerViewAttributes.Build(attributes)[1..];

            byte[] ValueOf(Attribute attribute)
            {
                if (attribute == RealFirstName || attribute == RealLastName)
                    return EncodeSelfViewName(attribute.getValue());
                // Object12's ordinary RSI selector defaults to 1. Zero is meaningful while disguised.
                if (attribute == UseRSIDescription && !attribute.isActive())
                    return new byte[] { 1 };
                return attribute.getValue();
            }
        }

        private static byte[] EncodeSelfViewName(byte[] value)
        {
            int terminator = Array.IndexOf(value, (byte)0);
            int length = terminator < 0 ? value.Length : terminator;
            byte[] encoded = new byte[length + 1];
            encoded[0] = (byte)length;
            Array.Copy(value, 0, encoded, 1, length);
            return encoded;
        }

		public byte[] GetSelfUpdateAttributes(List<Attribute> attributesNeedsUpdate, bool addAttributeLen){
			return EncodeSelectedAttributes(attributesSelfView, selfViewGroups, attributesNeedsUpdate, addAttributeLen);
		}
		
	}
}
