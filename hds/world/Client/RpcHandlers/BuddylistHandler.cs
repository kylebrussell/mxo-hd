using System;
using System.Collections;
using System.Collections.Generic;
using System.Data.Common;
using hds.shared;

namespace hds
{
    public class BuddylistHandler
    {
        private static string Prefix => ChatAddress.Prefix;

        /// <summary>
        /// True while a player has an active world session for buddy presence: logged into a district,
        /// in the Loading Area (where getOnWorld() stays false), or mid-hardline world change, excluding
        /// pre-login shells and quitting/dead sessions.
        /// </summary>
        internal static bool IsOnlineForBuddy(WorldClient client)
        {
            if (client == null || !client.Alive || client.playerData == null || client.playerInstance == null)
                return false;
            if (client.playerData.getCharID() == 0 || client.playerData.waitForRPCShutDown)
                return false;
            if (client.IsBot) return client.playerData.getOnWorld();
            return client.playerData.getOnWorld() || client.playerData.buddyPresenceAnnounced ||
                   (client.playerData.getUDPSEssionEstablished() && client.playerData.DistrictIsLA());
        }

        /// <summary>
        /// True when a connected player session can receive live buddy presence RPCs (80 de / 80 df),
        /// including while sitting in the Loading Area (retail captures 022/025_loading_area delivered
        /// live 80 de and 80 df in LA), excluding mid-reset worldChangePending windows.
        /// </summary>
        internal static bool CanReceiveBuddyPresence(WorldClient client)
        {
            if (client == null || client.IsBot || !client.Alive || client.playerData == null || client.playerInstance == null)
                return false;
            if (client.playerData.getCharID() == 0 || client.playerData.waitForRPCShutDown || client.playerData.worldChangePending)
                return false;
            return client.playerData.getOnWorld() ||
                   (client.playerData.getUDPSEssionEstablished() && (client.playerData.buddyListSent || client.playerData.DistrictIsLA()));
        }

        internal static bool ShouldDeferBuddyPresence(WorldClient client)
        {
            if (client == null || client.IsBot || !client.Alive || client.playerData == null || client.playerInstance == null)
                return false;
            return client.playerData.getCharID() != 0 &&
                   !client.playerData.waitForRPCShutDown &&
                   client.playerData.buddyListSent &&
                   client.playerData.worldChangePending;
        }

        internal static WorldClient FindOnlineBuddy(Func<WorldClient, bool> match)
        {
            List<WorldClient> snapshot = WorldServer.RentClientSnapshot();
            try
            {
                for (int i = 0; i < snapshot.Count; i++)
                {
                    WorldClient c = snapshot[i];
                    if (IsOnlineForBuddy(c) && match(c))
                    {
                        return c;
                    }
                }
                return null;
            }
            finally
            {
                WorldServer.ReturnClientSnapshot(snapshot);
            }
        }

        internal static WorldClient FindOnlineBuddyByHandle(string handle) =>
            FindOnlineBuddy(c => string.Equals(SocialHandler.HandleOf(c), handle, StringComparison.OrdinalIgnoreCase));

        internal static WorldClient FindOnlineBuddyByCharId(UInt32 charId) =>
            FindOnlineBuddy(c => c.playerData.getCharID() == charId);

        internal static void DeliverOrDeferPresence(WorldClient client, byte[] data)
        {
            if (client?.playerData == null || data == null) return;
            bool deliverNow;
            lock (client.playerData.buddyPresenceSync)
            {
                if (ShouldDeferBuddyPresence(client))
                {
                    if (client.playerData.deferredBuddyPresence == null)
                        client.playerData.deferredBuddyPresence = new List<byte[]>();
                    client.playerData.deferredBuddyPresence.Add(data);
                    return;
                }
                deliverNow = CanReceiveBuddyPresence(client);
            }
            if (deliverNow)
            {
                client.messageQueue.addRpcMessage(data);
                client.FlushQueue();
            }
        }

        internal static void FlushDeferredPresence(WorldClient client)
        {
            if (client?.playerData == null) return;
            List<byte[]> pending;
            lock (client.playerData.buddyPresenceSync)
            {
                pending = client.playerData.deferredBuddyPresence;
                client.playerData.deferredBuddyPresence = null;
            }
            if (pending == null || pending.Count == 0 || !CanReceiveBuddyPresence(client)) return;
            for (int i = 0; i < pending.Count; i++)
            {
                client.messageQueue.addRpcMessage(pending[i]);
            }
            client.FlushQueue();
        }

        internal static void AnnounceOnlineOnce(WorldClient client)
        {
            if (client?.playerData == null || client.playerInstance == null || client.playerData.buddyPresenceAnnounced)
                return;
            uint charId = client.playerData.getCharID();
            string handle = StringUtils.charBytesToString_NZ(client.playerInstance.CharacterName.getValue());
            if (charId == 0 || string.IsNullOrEmpty(handle)) return;
            client.playerData.buddyPresenceAnnounced = true;
            new BuddylistHandler().ProcessAnnounceFriendOnline(charId, handle);
        }

        internal static void AnnounceOfflineIfAnnounced(WorldClient client)
        {
            if (client?.playerData == null || client.playerInstance == null || !client.playerData.buddyPresenceAnnounced)
                return;
            client.playerData.buddyPresenceAnnounced = false;
            uint charId = client.playerData.getCharID();
            string handle = StringUtils.charBytesToString_NZ(client.playerInstance.CharacterName.getValue());
            new BuddylistHandler().ProcessAnnounceFriendsOffline(charId, handle);
        }

        /// <summary>Extracts the bare character handle from either <c>SOE+MXO+&lt;server&gt;+Handle</c> or a bare handle.</summary>
        internal static string ExtractHandle(string address)
        {
            if (string.IsNullOrWhiteSpace(address))
            {
                return string.Empty;
            }
            string trimmed = address.Trim().TrimEnd('\0').Trim();
            int plus = trimmed.LastIndexOf('+');
            string handle = plus >= 0 ? trimmed.Substring(plus + 1) : trimmed;
            return handle.Trim();
        }

        /// <summary>Client 80 d6 04 00 &lt;sized "SOE+MXO+&lt;server&gt;+handle"&gt;.</summary>
        public void ProcessAddFriend(ref byte[] packet)
        {
            EditFriend(Store.currentClient, packet, remove: false);
        }

        public void ProcessRemoveFriend(ref byte[] packet)
        {
            EditFriend(Store.currentClient, packet, remove: true);
        }

        private static void EditFriend(WorldClient client, byte[] packet, bool remove)
        {
            if (client?.playerData == null || client.playerData.worldChangePending || client.playerData.waitForRPCShutDown ||
                !ReadHandle(packet, out string address)) return;

            var db = Store.dbManager.WorldDbHandler;
            uint owner = client.playerData.getCharID();
            uint friendId = 0;
            string canonicalHandle = null;
            string replyAddress = address;
            try
            {
                string handle = ExtractHandle(address);
                if (handle.Length > 0)
                {
                    Hashtable info = db.GetCharInfoByHandle(handle);
                    if (info != null && info.Count > 0 && info["charId"] != null)
                    {
                        friendId = Convert.ToUInt32(info["charId"]);
                        canonicalHandle = info["handle"] as string;
                    }
                    else if (remove)
                    {
                        friendId = db.GetCharIdByHandle(handle);
                    }
                }

                if (!remove && friendId == owner)
                {
                    SocialHandler.Send(client, SocialPackets.FriendListResult(false, address, SocialPackets.FriendMissing));
                    return;
                }

                if (friendId != 0)
                {
                    if (!string.IsNullOrEmpty(canonicalHandle))
                    {
                        replyAddress = Prefix + canonicalHandle;
                    }
                    if (remove) db.RemoveFriend(owner, friendId);
                    else db.AddFriend(owner, friendId);
                }
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[BUDDY] Friend list edit could not be saved char={owner} remove={remove}: {error.Message}");
                SocialHandler.Send(client, SocialPackets.FriendListResult(remove, address, SocialPackets.FriendSaveFailed));
                return;
            }

            // An already absent entry can be removed again to clear a stale client row.
            uint status = friendId != 0 || remove
                ? SocialPackets.FriendSuccess
                : SocialPackets.FriendMissing;
            SocialHandler.Send(client, SocialPackets.FriendListResult(remove, replyAddress, status));
            if (!remove && friendId != 0 && FindOnlineBuddyByCharId(friendId) != null)
                SocialHandler.Send(client, SocialPackets.FriendOnline(replyAddress));
        }

        public void ProcessAnnounceFriendsOffline(UInt32 charId, string handle)
        {
            if (charId == 0 || string.IsNullOrEmpty(handle)) return;
            try
            {
                ArrayList friends = Store.dbManager.WorldDbHandler.FetchPlayersWhoAddedMeToBuddylist(charId);
                Store.world.SendRPCToPlayerList(friends, SocialPackets.FriendOffline(Prefix + handle));
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[BUDDY] Offline announce skipped char={charId}: {error.Message}");
            }
        }

        public void ProcessAnnounceFriendOnline(uint charId, string handle)
        {
            if (charId == 0 || string.IsNullOrEmpty(handle)) return;
            try
            {
                ArrayList friends = Store.dbManager.WorldDbHandler.FetchPlayersWhoAddedMeToBuddylist(charId);
                Store.world.SendRPCToPlayerList(friends, SocialPackets.FriendOnline(Prefix + handle));
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[BUDDY] Online announce skipped char={charId}: {error.Message}");
            }
        }

        /// <summary>The handle sits at the offset in the first u16 (counted from the two-byte header).</summary>
        private static bool ReadHandle(byte[] packet, out string handle)
        {
            handle = null;
            return packet != null && packet.Length >= 4 && SocialRequests.TryReadSized(packet, (packet[0] | (packet[1] << 8)) - 2, out handle);
        }
    }
}
