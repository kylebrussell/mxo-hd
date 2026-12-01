using System;
using System.Data.Common;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using hds.shared;
using hds.world.Structures;

namespace hds
{
    class FCHandler
    {
        public void ProcessLoadFactionName(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (packet == null || packet.Length < 4 || client?.playerData == null || client.playerData.worldChangePending)
            {
                return;
            }

            UInt32 factionId = BitConverter.ToUInt32(packet, 0);
            string factionName = string.Empty;
            try
            {
                factionName = Store.dbManager.WorldDbHandler.GetFactionNameById(factionId) ?? string.Empty;
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[FACTION] Name lookup failed factionId={factionId}: {error.Message}");
            }

            ServerPackets pak = new ServerPackets();
            pak.SendFactionName(client, factionId, factionName);
        }


        /// <summary>
        /// Client 7a: found a faction and invite another crew captain to it:
        /// 7a &lt;invitee offset u16&gt; &lt;faction name offset u16&gt; &lt;sized faction name&gt; &lt;sized handle&gt;.
        /// No retail capture of this RPC; the faction is created with the founder's crew in it, and the other
        /// captain gets the retail faction invite (6e 01), so the faction exists even if they decline.
        /// </summary>
        internal static string GetFactionFoundingRefusal(WorldClient client, out bool ignoreSilently)
        {
            ignoreSilently = false;
            if (client?.playerData == null || client.playerInstance == null || !client.Alive ||
                !client.playerData.getOnWorld() || client.playerData.DistrictIsLA() ||
                client.playerData.worldChangePending || client.playerData.waitForRPCShutDown)
            {
                ignoreSilently = true;
                return null;
            }

            if (TradeHandler.HasActiveSession(client))
            {
                return "You cannot create a faction while trading.";
            }

            if (client.playerData.isDead || client.playerData.duelDeath || client.playerData.isJackoutInProgress)
            {
                return "You cannot create a faction right now.";
            }

            return null;
        }

        public void ProcessInvitePlayerToNewFaction(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (packet == null || packet.Length < 4)
            {
                return;
            }

            string lifecycleRefusal = GetFactionFoundingRefusal(client, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return;
            }
            string handle = SocialHandler.HandleOf(client);

            string factionName;
            string inviteeHandle;
            if (!SocialRequests.TryReadSized(packet, (packet[2] | (packet[3] << 8)) - 1, out factionName) ||
                !SocialRequests.TryReadSized(packet, (packet[0] | (packet[1] << 8)) - 1, out inviteeHandle))
            {
                return;
            }

            factionName = factionName.Trim();
            if (lifecycleRefusal != null)
            {
                RefuseFounding(client, factionName, lifecycleRefusal);
                return;
            }

            uint crewId = GroupId(client, SocialPackets.GroupCrew);
            (uint FactionId, uint Refusal) result;
            try
            {
                result = Store.dbManager.WorldDbHandler.FoundFaction(client.playerData.getCharID(), crewId, factionName);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[SOCIAL] Faction founding rolled back for {handle} crew={crewId}: {error.Message}");
                RefuseFounding(client, factionName, "The faction could not be created. Your crew was kept.");
                return;
            }
            if (result.Refusal != SocialPackets.ResultOk)
            {
                RefuseFounding(client, factionName, result.Refusal == SocialPackets.FactionInvalidTeamName
                    ? "That faction name is invalid or already in use."
                    : "Only the captain of an unaffiliated crew can found a faction.");
                return;
            }

            uint factionId = result.FactionId;
            Output.WriteDebugLog("[SOCIAL] " + handle + " founded faction '" + factionName + "' (" + factionId + ")");
            foreach (WorldClient member in SocialHandler.OnlineWhere(c =>
                         NumericalUtils.ByteArrayToUint32(c.playerInstance.CrewID.getValue(), 1) == crewId))
            {
                SocialHandler.SetOwnGroupIds(member, factionId, null, null);
                SocialHandler.SendFactionInfo(member, factionId);
            }

            if (inviteeHandle.Trim().Length > 0)
            {
                byte[] invite = SocialRequests.BuildGroupInvite(SocialPackets.GroupFaction, inviteeHandle, factionName);
                new SocialHandler().ProcessGroupInvite(ref invite);
            }
        }

        private static void RefuseFounding(WorldClient client, string name, string text)
        {
            SocialHandler.Send(client, ServerPackets.BuildFactionCreateError(name.Length <= 41 ? name : string.Empty));
            SocialHandler.Send(client, ServerPackets.BuildSystemChatMessage(text, "BROADCAST"));
        }

        /// <summary>
        /// Client 78 &lt;type 1=faction 2=crew&gt; &lt;amount u32&gt; &lt;1=deposit 0=withdraw&gt;, answered with 79 to every
        /// online member (two-person capture 09:43:35: "78 02 64 00 00 00 01" then "79 02 64 00 00 00 &lt;char&gt; 01").
        /// </summary>
        internal static string GetBankTransferRefusal(WorldClient client)
        {
            if (TradeHandler.HasActiveSession(client))
            {
                return "You cannot use the crew or faction bank while trading.";
            }

            if (client.playerData.isDead || client.playerData.duelDeath || client.playerData.isJackoutInProgress)
            {
                return "You cannot use the crew or faction bank right now.";
            }

            return null;
        }

        public void ProcessDepositMoney(ref byte[] rpcData)
        {
            WorldClient client = Store.currentClient;
            if (client?.playerData == null || client.playerInstance == null || client.playerData.worldChangePending) return;
            if (rpcData == null || rpcData.Length != 6 || rpcData[5] > 1) return;
            byte type = rpcData[0];
            if (type != SocialPackets.GroupFaction && type != SocialPackets.GroupCrew) return;
            string stateRefusal = GetBankTransferRefusal(client);
            if (stateRefusal != null)
            {
                SocialHandler.Send(client, ServerPackets.BuildSystemChatMessage(stateRefusal, "BROADCAST"));
                return;
            }
            uint amount = BitConverter.ToUInt32(rpcData, 1);
            bool deposit = rpcData[5] == 1;

            lock (client.playerData.craftingSync)
            {
                var publication = new AbilityAcquisition.Publication(client);
                uint group = GroupId(client, type);
                (uint Cash, string Refusal) result;
                try
                {
                    result = Store.dbManager.WorldDbHandler.TransferGroupMoney(publication.Character, type, group, amount, deposit);
                }
                catch (DbException error)
                {
                    Output.WriteDebugLog($"[GROUP BANK] Transfer rolled back char={publication.Character} type={type} " +
                        $"group={group} amount={amount} deposit={deposit}: {error.Message}");
                    result = (0, "The transfer could not be saved. Your information was kept.");
                }
                if (result.Refusal != null)
                {
                    if (publication.Publish(client, ServerPackets.BuildSystemChatMessage(result.Refusal, "BROADCAST")))
                        client.FlushQueue();
                    return;
                }

                byte[] ledger = ServerPackets.BuildGroupBankUpdate(publication.Character, type, amount, deposit);
                byte[] wallet = ServerPackets.BuildInfoCurrent(result.Cash, ServerPackets.InfoReasonLoad);
                bool published = GroupId(client, type) == group ? publication.PublishPurchase(client, result.Cash, ledger, wallet)
                    : publication.PublishPurchase(client, result.Cash, wallet);
                if (published) client.FlushQueue();
                foreach (WorldClient member in SocialHandler.OnlineWhere(other => !ReferenceEquals(other, client) && GroupId(other, type) == group))
                    SocialHandler.Send(member, ledger);
                Output.WriteDebugLog($"[GROUP BANK] Transfer committed char={publication.Character} type={type} " +
                    $"group={group} amount={amount} deposit={deposit} cash={result.Cash}");
            }
        }

        private static uint GroupId(WorldClient client, byte type) => NumericalUtils.ByteArrayToUint32(
            (type == SocialPackets.GroupFaction ? client.playerInstance.FactionID : client.playerInstance.CrewID).getValue(), 1);

        /// <summary>A deposit needs that much information on the player, a withdrawal that much in the bank.</summary>
        internal static bool CanMoveMoney(bool deposit, long playerInfo, long bank, UInt32 amount)
        {
            if (amount == 0)
            {
                return false;
            }

            return deposit ? playerInfo >= amount : bank >= amount;
        }

        /// <summary>
        /// Stock ViewCrew::UpdateButtons (client.dll 0x6208ea6f..0x6208eaed) enables Deposit for every crew member
        /// and enables Withdraw only for the Crew Captain or First Mate.
        /// </summary>
        internal static bool CanWithdrawFromCrewBank(string actorHandle, string crewMasterHandle, bool isCaptain, bool isFirstMate)
        {
            if (isCaptain || isFirstMate)
            {
                return true;
            }

            return !string.IsNullOrEmpty(actorHandle) &&
                string.Equals(actorHandle, crewMasterHandle, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// Stock ViewFaction::UpdateButtons (client.dll 0x620b0b30..0x620b0c1e; stringtable 0x5a000000/0x5a000006/0x5a000007)
        /// allows any faction member to deposit and enables Withdraw only for a Rank 1 crew captain.
        /// </summary>
        internal static bool CanWithdrawFromFactionBank(string actorHandle, string crewMasterHandle, ushort storedRank, string factionMasterHandle)
        {
            if (string.IsNullOrEmpty(actorHandle) ||
                !string.Equals(actorHandle, crewMasterHandle, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            bool leadsFaction = !string.IsNullOrEmpty(factionMasterHandle) &&
                string.Equals(crewMasterHandle, factionMasterHandle, StringComparison.OrdinalIgnoreCase);
            return FactionRanks.Effective(storedRank, leadsFaction) == SocialPackets.TopFactionRank;
        }

        
    }
}
