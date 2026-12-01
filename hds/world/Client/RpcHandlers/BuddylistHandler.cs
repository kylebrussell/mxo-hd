using System;
using System.Collections;
using System.Data.Common;
using hds.shared;

namespace hds
{
    public class BuddylistHandler
    {
        private static string Prefix => ChatAddress.Prefix;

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
            if (!remove && friendId != 0 && SocialHandler.FindOnlineByCharId(friendId) != null)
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
