using System;
using System.Linq;
using hds.shared;
using hds.world.Structures;

namespace hds
{
    /// <summary>
    /// Stock 7.6005 mission list refusal statuses (RPC 80 95, client.dll 0x62211e30..0x62212154) and accept failure
    /// reply (RPC 80 9c status &gt;= 1, client.dll 0x6220fa70..0x6220fe96). Verified by
    /// <c>research/missions/inspect_mission_list_status.py</c>.
    /// </summary>
    public static class MissionListRefusals
    {
        /// <summary>0x2600000b: "You seem busy. Come back when you're not on another mission."</summary>
        public const UInt32 Busy = 0x0d000034;
        /// <summary>0x580015a1: "Sorry, I don't have any missions for you in this district.  "</summary>
        public const UInt32 NoMissionsInDistrict = 0x0d000035;
        /// <summary>0x2600000e: "I only talk to the leader."</summary>
        public const UInt32 NotTeamLeader = 0x0d000039;
        /// <summary>0x020000a8: "You need to respond to existing team invites before searching for other missions."</summary>
        public const UInt32 PendingTeamInvite = 0x0d00003b;
        /// <summary>0x3a0000b2: "You cannot be part of a mission while dueling."</summary>
        public const UInt32 Dueling = 0x0d00003c;
        /// <summary>0x2600001b: "Sorry, I don't have any work for you right now."</summary>
        public const UInt32 NoWorkRightNow = 0x0d00003e;

        /// <summary>80 9c non-zero status (&gt;= 1) triggers client string 0x7c000021 ("Mission could not start.").</summary>
        public const UInt32 AcceptFailedStatus = 0x00000001;

        /// <summary>
        /// Checks player and team preconditions before sending a mission list. Returns 0 when allowed, or one of the
        /// stock <c>0x0d00003x</c> refusal codes. Busy MUST precede other refusals because client.dll (0x62211e79)
        /// only bypasses its idle-state gate ([esi+0xa8]==5 at 0x62211ee0) for status 0x0d000034.
        /// </summary>
        public static UInt32 CheckBeforeList(WorldClient client, DateTime? nowUtc = null)
        {
            ClientData data = client?.playerData;
            if (data == null)
            {
                return 0;
            }

            UInt32 charId = data.getCharID();
            if (HasActiveMission(client, charId))
            {
                return Busy;
            }

            LiveTeam team = SocialGroups.Instance.FindTeamOf(charId);
            if (IsDueling(client, team))
            {
                return Dueling;
            }

            if (team != null && team.LeaderCharId != charId)
            {
                return NotTeamLeader;
            }

            string handle = client.playerInstance?.CharacterName?.getValue() == null
                ? ""
                : StringUtils.charBytesToString_NZ(client.playerInstance.CharacterName.getValue());
            if (!string.IsNullOrEmpty(handle) &&
                SocialGroups.Instance.HasPendingInvite(handle, SocialPackets.GroupTeam, nowUtc ?? DateTime.UtcNow))
            {
                return PendingTeamInvite;
            }

            return 0;
        }

        /// <summary>Checks preconditions before accepting a selected mission via 80 9b (0 when allowed).</summary>
        public static UInt32 CheckBeforeAccept(WorldClient client, Mission mission, DateTime? nowUtc = null)
        {
            UInt32 refusal = CheckBeforeList(client, nowUtc);
            if (refusal != 0)
            {
                return refusal;
            }

            if (mission != null && client?.playerData != null && client.playerData.getDistrictId() != mission.district)
            {
                return NoMissionsInDistrict;
            }

            return 0;
        }

        private static bool HasActiveMission(WorldClient client, UInt32 charId)
        {
            ClientData data = client.playerData;
            return data.activeMission != null || data.missionProgress != null ||
                   TutorialMission.Of(client) != null || MissionTeamHud.For(charId) != null;
        }

        private static bool IsDueling(WorldClient client, LiveTeam team)
        {
            if (client.playerData.duelId != 0 || client.playerData.duelDeath)
            {
                return true;
            }

            if (team == null)
            {
                return false;
            }

            foreach (UInt32 memberId in team.MemberIds())
            {
                WorldClient member = SocialHandler.FindOnlineByCharId(memberId);
                if (member?.playerData != null && (member.playerData.duelId != 0 || member.playerData.duelDeath))
                {
                    return true;
                }
            }

            return false;
        }

        /// <summary>
        /// 24-byte stock 80 95 refusal header (client.dll 0x62138e70: push 0x18). On non-zero status, 0x62211e30 shows
        /// the mapped string and returns immediately without expecting 80 96 or 80 97.
        /// </summary>
        public static byte[] BuildListRefusal(UInt32 status, UInt16 txn, MissionContact contact)
        {
            byte previewType = (byte)(contact.IsNeighbourhood ? 1 : 0);
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_MISSION_RESPONSE_LIST, 0);
            pak.AddUint32(status, 1);
            pak.AddUint16(txn, 1);
            pak.AddUint16(0, 1); // count = 0
            pak.AddByte(previewType);
            pak.AddByte(contact.org);
            pak.AddUint32(contact.id, 1);
            pak.AddUint32(contact.nameId, 1);
            pak.AddUint32(contact.face, 1);
            return pak.ReturnFinalPacket();
        }

        /// <summary>
        /// Stock 80 9c reply with non-zero status (client.dll 0x6220fae0: status &gt;= 1 -&gt; 0x7c000021 "Mission could not
        /// start." and resets mission-search state).
        /// </summary>
        public static byte[] BuildAcceptFailed(UInt32 status, UInt16 txn)
        {
            const UInt16 titleOffset = 0x2b;
            const UInt16 emptyOffset = titleOffset + 3;
            const UInt16 listOffset = emptyOffset + 3;

            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_MISSION_SET_NAME, 0);
            pak.AddUint32(status, 1);
            pak.AddUint16(txn, 1);
            pak.AddUint16(titleOffset, 1);
            pak.AddUint16(0, 1); // org
            pak.AddUint16(0, 1); // instance
            pak.AddHexBytes("0000000000000000000000000014000026700A0028000000");
            pak.AddUint16(listOffset, 1);
            pak.AddUint16(emptyOffset, 1);
            pak.AddByte(0x00);
            pak.AddSizedTerminatedString("");
            pak.AddSizedTerminatedString("");
            pak.AddUint16(0, 1);
            return pak.ReturnFinalPacket();
        }

        public static string Describe(UInt32 status) => status switch
        {
            Busy => "already on a mission",
            NoMissionsInDistrict => "no missions in this district",
            NotTeamLeader => "not the team leader",
            PendingTeamInvite => "pending team invite",
            Dueling => "dueling",
            NoWorkRightNow => "no work right now",
            _ => "refused"
        };
    }
}
