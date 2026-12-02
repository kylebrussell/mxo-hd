using System;
using System.Collections.Generic;
using System.Data.Common;
using System.Linq;
using hds.shared;
using hds.world.Structures;

namespace hds
{
    /// <summary>
    /// Mission teams, crews and factions: invites (client 6e / 80 8c), answers (6f), leaving (71), disbanding (77),
    /// team loot mode (80 90) and group chat. The order of packets each player gets follows the retail captures
    /// named in SocialPackets.
    /// </summary>
    public class SocialHandler
    {
        private static SocialGroups Groups => SocialGroups.Instance;

        // ---- helpers ------------------------------------------------------------------------------------------

        internal static string HandleOf(WorldClient client) =>
            StringUtils.charBytesToString_NZ(client.playerInstance.CharacterName.getValue());

        private static UInt32 CrewIdOf(WorldClient client) =>
            NumericalUtils.ByteArrayToUint32(client.playerInstance.CrewID.getValue(), 1);

        private static UInt32 FactionIdOf(WorldClient client) =>
            NumericalUtils.ByteArrayToUint32(client.playerInstance.FactionID.getValue(), 1);

        internal static bool ShareGroup(WorldClient a, WorldClient b)
        {
            uint crew = CrewIdOf(a), faction = FactionIdOf(a);
            var team = Groups.FindTeamOf(a.playerData.getCharID());
            return crew != 0 && crew == CrewIdOf(b) || faction != 0 && faction == FactionIdOf(b) ||
                team?.HasMember(b.playerData.getCharID()) == true;
        }

        internal static WorldClient FindOnline(Func<WorldClient, bool> match)
        {
            List<WorldClient> snapshot = WorldServer.RentClientSnapshot();
            try
            {
                for (int i = 0; i < snapshot.Count; i++)
                {
                    WorldClient c = snapshot[i];
                    if (c != null && c.playerData != null && c.playerData.getOnWorld() && match(c))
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

        internal static WorldClient FindOnlineByHandle(string handle) =>
            FindOnline(c => string.Equals(HandleOf(c), handle, StringComparison.OrdinalIgnoreCase));

        internal static WorldClient FindOnlineByCharId(UInt32 charId) =>
            FindOnline(c => c.playerData.getCharID() == charId);

        internal static List<WorldClient> OnlineWhere(Func<WorldClient, bool> match)
        {
            List<WorldClient> matches = new List<WorldClient>();
            List<WorldClient> snapshot = WorldServer.RentClientSnapshot();
            try
            {
                for (int i = 0; i < snapshot.Count; i++)
                {
                    WorldClient c = snapshot[i];
                    if (c != null && c.playerData != null && c.playerData.getOnWorld() && match(c))
                    {
                        matches.Add(c);
                    }
                }
                return matches;
            }
            finally
            {
                WorldServer.ReturnClientSnapshot(snapshot);
            }
        }

        internal static void Send(WorldClient client, byte[] rpc)
        {
            if (client == null)
            {
                return;
            }

            client.messageQueue.addRpcMessage(rpc);
            client.FlushQueue();
        }

        private static void SendToAll(IEnumerable<WorldClient> clients, byte[] rpc)
        {
            foreach (WorldClient client in clients)
            {
                Send(client, rpc);
            }
        }

        /// <summary>Sets group ids on the player and sends them to the player's own view (02 00 02 ...).
        /// Pass null to leave an id unchanged.</summary>
        internal static void SetOwnGroupIds(WorldClient client, UInt32? factionId, UInt32? crewId, UInt32? teamId)
        {
            List<Attribute> changed = new List<Attribute>();
            if (factionId.HasValue)
            {
                client.playerInstance.FactionID.setValue(factionId.Value);
                changed.Add(client.playerInstance.FactionID);
            }

            if (crewId.HasValue)
            {
                client.playerInstance.CrewID.setValue(crewId.Value);
                changed.Add(client.playerInstance.CrewID);
            }

            if (teamId.HasValue)
            {
                client.playerInstance.MissionTeamID.setValue(teamId.Value);
                changed.Add(client.playerInstance.MissionTeamID);
            }

            if (changed.Count == 0)
            {
                return;
            }

            byte[] block = client.playerInstance.GetSelfUpdateAttributes(changed, false);
            client.messageQueue.addObjectMessage(SocialPackets.SelfViewUpdate(block), false);
            client.FlushQueue();

            // Players who can see me get the change on their view of me (crew/faction name tags).
            byte[] others = SocialPackets.OtherViewUpdate(client.playerInstance.GetUpdateAttributes(changed));
            Store.world?.SendViewPacketToAllPlayers(others, client.playerData.getCharID(),
                NumericalUtils.ByteArrayToUint16(client.playerInstance.GetGoid(), 1), client.playerData.getEntityId());
        }

        private static void Notice(WorldClient client, string text)
        {
            new ServerPackets().sendSystemChatMessage(client, text, "SYSTEM");
        }

        // ---- mission teams ------------------------------------------------------------------------------------

        /// <summary>The player's team, created (80 8d + MissionTeamID) if they have none. Retail sent 80 8d in answer
        /// to the mission list request (two-person capture 09:34:12).</summary>
        public static LiveTeam EnsureTeam(WorldClient client)
        {
            LiveTeam team = Groups.FindTeamOf(client.playerData.getCharID());
            if (team != null)
            {
                return team;
            }

            team = Groups.CreateTeam(client.playerData.getCharID(), HandleOf(client));
            Send(client, SocialPackets.TeamCreated(team.Id, team.Name));
            SetOwnGroupIds(client, null, null, team.Id);
            Output.WriteDebugLog("[SOCIAL] Created " + team.Name + " (0x" + team.Id.ToString("x8") + ")");
            return team;
        }

        /// <summary>Restore the native team state before a saved mission HUD is replayed.
        /// client.dll requires a populated leader and joined state to send Abort/Leave Team.
        /// Existing teams keep their leader and members; a disconnected solo player uses normal team creation.</summary>
        internal static void RestoreMissionTeam(WorldClient client)
        {
            if (client.playerData.activeMission == null) return;
            LiveTeam team = EnsureTeam(client);
            Send(client, SocialPackets.TeamInfo(client.playerData.getCharID(), team.Id, team.LeaderCharId,
                team.Name, team.Members.ToList()));
            SetOwnGroupIds(client, null, null, team.Id);
        }

        internal static void LeaveTeam(WorldClient client, bool tellLeaver)
        {
            UInt32 charId = client.playerData.getCharID();
            LiveTeam team = Groups.FindTeamOf(charId);
            if (team == null)
            {
                return;
            }

            UInt32 previousLeader = team.LeaderCharId;
            List<UInt32> before = team.MemberIds();
            LiveTeam after = Groups.RemoveTeamMember(team.Id, charId);
            // Stock client.dll 0x621c0540 (MTLC / MILc Leave sender) sets state=4 and calls vtable[+0x28]
            // (0x622146c0) immediately before waiting for a reply, resetting state=0, closing the Team Window,
            // and printing 0xb2000055 ("Your mission team has been disbanded!") once. Answering 71 03 with
            // 72 03 <self> hits 0x621c2500 -> prints 0x74000001 ("You are no longer in a Mission Team."),
            // forces state=4 (0x621c254c), and invokes 0x622146c0 a second time (duplicate disband line).
            // Answering 71 03 with 77 03 hits 0x621bf8f0 -> 0x622146c0 without setting state=4, which is a
            // clean no-op when state==0 (1 stock line total) and still disbands if a client's state is 3.
            byte[] departedRpc = tellLeaver ? SocialPackets.GroupDisbanded(SocialPackets.GroupTeam) : null;
            FinalizeTeamDeparture(Groups, before, previousLeader, charId, after, client,
                departedRpc: departedRpc, clearDepartedGroupId: tellLeaver, FindOnlineByCharId);
            MissionTeamHud.RefreshMembers(before, client);
        }

        /// <summary>
        /// Completes a Mission Team departure (self-leave, disconnect, team switch, or leader boot) after
        /// <see cref="SocialGroups.RemoveTeamMember"/> has removed <paramref name="departedCharId"/>:
        /// sends 72 03 to remaining members (and <paramref name="departedRpc"/> to the departed member when non-null:
        /// 77 03 on self-leave, 72 03 &lt;target&gt; on boot), auto-disbands (77 03 + MissionTeamID 0) when a
        /// multi-member team drops to a sole survivor without an active mission, and broadcasts 75 03 whenever
        /// leadership changes on a surviving team so client.dll (0x621c00b0 -> 0x62216750) updates leader controls
        /// and prints the leader-change line.
        /// </summary>
        internal static void FinalizeTeamDeparture(
            SocialGroups groups,
            List<UInt32> beforeMemberIds,
            UInt32 previousLeaderCharId,
            UInt32 departedCharId,
            LiveTeam after,
            WorldClient departedClient,
            byte[] departedRpc,
            bool clearDepartedGroupId,
            Func<UInt32, WorldClient> findOnline)
        {
            byte[] left = SocialPackets.LeftGroup(SocialPackets.GroupTeam, departedCharId);
            foreach (UInt32 memberId in beforeMemberIds)
            {
                if (memberId == departedCharId) continue;
                Send(findOnline(memberId), left);
            }

            if (departedRpc != null && departedClient != null)
            {
                Send(departedClient, departedRpc);
            }

            if (clearDepartedGroupId && departedClient != null)
            {
                SetOwnGroupIds(departedClient, null, null, 0);
            }

            if (after == null)
            {
                return;
            }

            // Drop a multi-member team that falls to one survivor unless that survivor holds an active
            // mission (solo missions rely on a 1-member team so client.dll's Mission Window Abort works).
            if (beforeMemberIds.Count >= 2 && after.Members.Count == 1)
            {
                UInt32 survivorId = after.Members[0].Key;
                WorldClient survivor = findOnline(survivorId);
                bool keepSoloMissionTeam = survivor?.playerData?.activeMission != null;
                if (!keepSoloMissionTeam)
                {
                    groups.DisbandTeam(after.Id);
                    if (survivor != null)
                    {
                        Send(survivor, SocialPackets.GroupDisbanded(SocialPackets.GroupTeam));
                        SetOwnGroupIds(survivor, null, null, 0);
                    }
                    return;
                }
            }

            if (after.LeaderCharId != previousLeaderCharId)
            {
                byte[] promoted = SocialPackets.NewLeader(SocialPackets.GroupTeam, after.LeaderCharId);
                foreach (UInt32 memberId in after.MemberIds())
                {
                    Send(findOnline(memberId), promoted);
                }
            }
        }

        // ---- invites ------------------------------------------------------------------------------------------

        /// <summary>Client 6e: invite a player to my mission team (03), crew (02) or faction (01).</summary>
        public void ProcessGroupInvite(ref byte[] rpcData)
        {
            SocialRequests.GroupInvite invite;
            if (!SocialRequests.TryParseGroupInvite(rpcData, out invite))
            {
                Output.WriteDebugLog("[SOCIAL] Unreadable group invite " + StringUtils.bytesToString(rpcData));
                return;
            }

            Invite(Store.currentClient, invite.GroupType, invite.InviteeHandle, invite.GroupName);
        }

        /// <summary>Client 80 8c: "/invite handle" (mission team). Retail answered a bad handle with 80 8d carrying
        /// 0x0d000031 and a good one by creating the inviter's team (80 8d) and inviting.</summary>
        public void ProcessMissionTeamInvite(ref byte[] rpcData)
        {
            // 80 8c 07 00 00 00 04 08 00 "Warboy": a two-byte header, so offset 7 is rpcData[5].
            string handle;
            if (rpcData.Length < 3 || !SocialRequests.TryReadSized(rpcData, (rpcData[0] | (rpcData[1] << 8)) - 2, out handle))
            {
                return;
            }

            WorldClient inviter = Store.currentClient;
            string inviterRefusal = GetGroupInviteRefusal(inviter, null, SocialPackets.GroupTeam, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return;
            }
            if (inviterRefusal != null)
            {
                Send(inviter, SocialPackets.InviteAnswer(SocialPackets.GroupTeam, LifecycleRefusalCode(SocialPackets.GroupTeam), handle ?? ""));
                Send(inviter, ServerPackets.BuildSystemChatMessage(inviterRefusal, "BROADCAST"));
                return;
            }

            WorldClient invitee = FindOnlineByHandle(handle);
            if (invitee == null || invitee == inviter)
            {
                Send(inviter, SocialPackets.TeamRequestFailed(SocialPackets.TeamInvalidCharacterName));
                return;
            }

            Invite(inviter, SocialPackets.GroupTeam, handle, null);
        }

        internal static bool CanInviteToCrew(uint inviterCharId, string inviterHandle, Crew crew, IEnumerable<CrewMember> members)
        {
            if (crew == null)
            {
                return false;
            }
            if (!string.IsNullOrEmpty(inviterHandle) &&
                string.Equals(crew.characterMasterName, inviterHandle, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            if (members != null)
            {
                foreach (CrewMember member in members)
                {
                    if (member.charId == inviterCharId && (member.isCaptain || member.isFirstMate))
                    {
                        return true;
                    }
                }
            }
            return false;
        }

        internal static byte NormalizeCrewOrg(byte requestedOrg, byte fallbackOrg)
        {
            if (requestedOrg >= 1 && requestedOrg <= 3) return requestedOrg;
            if (fallbackOrg >= 1 && fallbackOrg <= 3) return fallbackOrg;
            return 1;
        }

        internal static string GetGroupInviteRefusal(WorldClient inviter, WorldClient invitee, byte groupType, out bool ignoreSilently)
        {
            ignoreSilently = false;
            if (groupType != SocialPackets.GroupTeam && groupType != SocialPackets.GroupCrew && groupType != SocialPackets.GroupFaction)
            {
                return null;
            }

            if (inviter?.playerData == null || !inviter.playerData.getOnWorld() || inviter.playerData.DistrictIsLA() ||
                inviter.playerData.worldChangePending || inviter.playerData.waitForRPCShutDown)
            {
                ignoreSilently = true;
                return null;
            }

            string kind = groupType == SocialPackets.GroupFaction ? "faction"
                : groupType == SocialPackets.GroupCrew ? "crew"
                : "mission team";
            if (TradeHandler.HasActiveSession(inviter))
            {
                return $"You cannot invite players to a {kind} while trading.";
            }

            if (inviter.playerData.isDead || inviter.playerData.duelDeath || inviter.playerData.isJackoutInProgress)
            {
                return $"You cannot send a {kind} invitation right now.";
            }

            if (invitee != null)
            {
                if (invitee.playerData == null || !invitee.playerData.getOnWorld() || invitee.playerData.DistrictIsLA() ||
                    invitee.playerData.worldChangePending || invitee.playerData.waitForRPCShutDown ||
                    invitee.playerData.isDead || invitee.playerData.duelDeath || invitee.playerData.isJackoutInProgress)
                {
                    return $"That player cannot accept a {kind} invitation right now.";
                }

                if (TradeHandler.HasActiveSession(invitee))
                {
                    return $"That player is busy trading and cannot accept a {kind} invitation right now.";
                }
            }

            return null;
        }

        internal static string GetGroupAcceptRefusal(WorldClient inviter, WorldClient invitee, byte groupType, out bool ignoreSilently)
        {
            ignoreSilently = false;
            if (groupType != SocialPackets.GroupTeam && groupType != SocialPackets.GroupCrew && groupType != SocialPackets.GroupFaction)
            {
                return null;
            }

            if (invitee?.playerData == null || !invitee.playerData.getOnWorld() || invitee.playerData.DistrictIsLA() ||
                invitee.playerData.worldChangePending || invitee.playerData.waitForRPCShutDown)
            {
                ignoreSilently = true;
                return null;
            }

            string kind = groupType == SocialPackets.GroupFaction ? "faction"
                : groupType == SocialPackets.GroupCrew ? "crew"
                : "mission team";
            if (TradeHandler.HasActiveSession(invitee))
            {
                return $"You cannot join a {kind} while trading.";
            }

            if (invitee.playerData.isDead || invitee.playerData.duelDeath || invitee.playerData.isJackoutInProgress)
            {
                return $"You cannot join a {kind} right now.";
            }

            if (inviter != null && (inviter.playerData == null || !inviter.playerData.getOnWorld() || inviter.playerData.DistrictIsLA() ||
                inviter.playerData.worldChangePending || inviter.playerData.waitForRPCShutDown ||
                inviter.playerData.isDead || inviter.playerData.duelDeath || inviter.playerData.isJackoutInProgress ||
                TradeHandler.HasActiveSession(inviter)))
            {
                return $"The {kind} invitation cannot be accepted right now.";
            }

            return null;
        }

        private static void Invite(WorldClient inviter, byte groupType, string inviteeHandle, string groupName)
        {
            if (groupType == SocialPackets.GroupTeam || groupType == SocialPackets.GroupCrew || groupType == SocialPackets.GroupFaction)
            {
                string inviterRefusal = GetGroupInviteRefusal(inviter, null, groupType, out bool ignoreSilently);
                if (ignoreSilently)
                {
                    return;
                }

                if (inviterRefusal != null)
                {
                    Send(inviter, SocialPackets.InviteAnswer(groupType, LifecycleRefusalCode(groupType), inviteeHandle ?? ""));
                    Send(inviter, ServerPackets.BuildSystemChatMessage(inviterRefusal, "BROADCAST"));
                    return;
                }
            }

            string inviterHandle = HandleOf(inviter);
            string lookupHandle = inviteeHandle;
            if (groupType == SocialPackets.GroupCrew || groupType == SocialPackets.GroupFaction)
            {
                if (!MailPackets.TryLocalRecipient(inviteeHandle, ChatAddress.WorldName, out lookupHandle))
                {
                    Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.InvalidCharacterNameCode(groupType), inviteeHandle));
                    return;
                }
            }
            WorldClient invitee = FindOnlineByHandle(lookupHandle);
            Output.WriteDebugLog("[SOCIAL] " + inviterHandle + " invites " + inviteeHandle + " to group type " + groupType +
                                 (groupName != null ? " '" + groupName + "'" : "") + (invitee == null ? " (not online)" : ""));
            if (invitee == null || invitee == inviter)
            {
                // Nobody by that handle is in the world (offline or no such character).
                Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.InvalidCharacterNameCode(groupType), inviteeHandle));
                return;
            }

            inviteeHandle = HandleOf(invitee);
            if (groupType == SocialPackets.GroupTeam || groupType == SocialPackets.GroupCrew || groupType == SocialPackets.GroupFaction)
            {
                string targetRefusal = GetGroupInviteRefusal(inviter, invitee, groupType, out bool ignoreSilently);
                if (ignoreSilently)
                {
                    return;
                }

                if (targetRefusal != null)
                {
                    Send(inviter, SocialPackets.InviteAnswer(groupType, LifecycleRefusalCode(groupType), inviteeHandle));
                    Send(inviter, ServerPackets.BuildSystemChatMessage(targetRefusal, "BROADCAST"));
                    return;
                }
            }
            PendingInvite pending = new PendingInvite
            {
                GroupType = groupType,
                InviterCharId = inviter.playerData.getCharID(),
                InviterHandle = inviterHandle,
                InviteeHandle = inviteeHandle
            };

            byte[] invitePacket = null;
            switch (groupType)
            {
                case SocialPackets.GroupTeam:
                {
                    if (IgnoreFilter.Ignores(invitee, inviter))
                    {
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.TeamInviteDeclined, inviteeHandle));
                        return;
                    }

                    UInt32 inviterCharId = inviter.playerData.getCharID();
                    LiveTeam existingTeam = Groups.FindTeamOf(inviterCharId);
                    if (existingTeam != null)
                    {
                        if (existingTeam.LeaderCharId != inviterCharId)
                        {
                            Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.TeamNotTeamLeader, inviteeHandle));
                            return;
                        }

                        if (existingTeam.Members.Count >= SocialGroups.MaxTeamMembers)
                        {
                            Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.TeamNotAllowed, inviteeHandle));
                            Notice(inviter, "Your mission team is full.");
                            return;
                        }
                    }

                    UInt32 inviteeCharId = invitee.playerData.getCharID();
                    LiveTeam inviteeTeam = Groups.FindTeamOf(inviteeCharId);
                    // client.dll 0x62212350 maps 0x0d000030 -> 0x80000002 ("%s is already a member of another mission team.").
                    // Solo 1-member placeholder teams (e.g. mission list) may still accept an invite to join a real team.
                    if (inviteeTeam != null && ((existingTeam != null && inviteeTeam.Id == existingTeam.Id) || inviteeTeam.Members.Count >= 2))
                    {
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.TeamCurrentMember, inviteeHandle));
                        return;
                    }

                    break;
                }

                case SocialPackets.GroupCrew:
                {
                    if (IgnoreFilter.Ignores(invitee, inviter))
                    {
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.CrewInviteDeclined, inviteeHandle));
                        return;
                    }

                    if (CrewIdOf(invitee) != 0)
                    {
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.CrewCurrentMember, inviteeHandle));
                        return;
                    }

                    UInt32 crewId = CrewIdOf(inviter);
                    pending.InvitingCrewId = crewId;
                    byte org;
                    if (crewId != 0)
                    {
                        Crew crew = Store.dbManager.WorldDbHandler.GetCrewData(crewId);
                        List<CrewMember> members = CrewMembersOf(crewId);
                        if (!CanInviteToCrew(inviter.playerData.getCharID(), inviterHandle, crew, members))
                        {
                            Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.CrewRequestError, inviteeHandle));
                            Send(inviter, ServerPackets.BuildSystemChatMessage(
                                "Only the crew captain or first mate can invite new members.", "BROADCAST"));
                            return;
                        }
                        if (members.Count >= SocialGroups.MaxCrewMembers)
                        {
                            Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.CrewFull, inviteeHandle));
                            Notice(inviter, "Your crew is full.");
                            return;
                        }
                        pending.GroupName = crew.crewName;
                        org = NormalizeCrewOrg((byte) crew.org, inviter.playerInstance.OrganizationID.getValue()[0]);
                        if (!HasCrewOrgReputation(invitee, org))
                        {
                            // client.dll 0x621a3aee -> 0xc60027a4: "%s does not have enough reputation in your organization to join your crew."
                            Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.CrewTargetInsufficientReputation, inviteeHandle));
                            return;
                        }
                    }
                    else
                    {
                        // A player without a crew founds one by inviting someone; the client sends the new name.
                        string name = (groupName ?? "").Trim();
                        if (name.Length == 0 || name.Length > 31 || Store.dbManager.WorldDbHandler.CrewNameExists(name))
                        {
                            Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.CrewInvalidTeamName, inviteeHandle));
                            return;
                        }

                        pending.GroupName = name;
                        org = NormalizeCrewOrg(inviter.playerInstance.OrganizationID.getValue()[0], 1);
                        if (!HasCrewOrgReputation(invitee, org))
                        {
                            Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.CrewTargetInsufficientReputation, inviteeHandle));
                            return;
                        }
                    }

                    pending.Org = org;
                    invitePacket = SocialPackets.CrewInvite(inviterHandle, pending.GroupName, org);
                    break;
                }

                case SocialPackets.GroupFaction:
                {
                    if (IgnoreFilter.Ignores(invitee, inviter))
                    {
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.FactionInviteDeclined, inviteeHandle));
                        return;
                    }

                    UInt32 factionId = FactionIdOf(inviter);
                    Faction faction = factionId != 0 ? Store.dbManager.WorldDbHandler.FetchFaction(factionId) : null;
                    if (faction == null || !string.Equals(faction.masterPlayerHandle, inviterHandle, StringComparison.OrdinalIgnoreCase))
                    {
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.FactionNotAuthorized, inviteeHandle));
                        Send(inviter, ServerPackets.BuildSystemChatMessage(
                            "Only the faction leader can invite crews to the faction.", "BROADCAST"));
                        return;
                    }

                    UInt32 inviteeCrew = CrewIdOf(invitee);
                    Crew crew = inviteeCrew != 0 ? Store.dbManager.WorldDbHandler.GetCrewData(inviteeCrew) : null;
                    if (crew == null || !string.Equals(crew.characterMasterName, inviteeHandle, StringComparison.OrdinalIgnoreCase))
                    {
                        // client.dll 0x621b63f2 -> 0x5a00001c:
                        // "You cannot invite %s to your faction. You may only invite captains of crews with the same alignment as your faction."
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.FactionInvalidMemberCode, inviteeHandle));
                        return;
                    }

                    if (crew.factionId != 0)
                    {
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.FactionCurrentMember, inviteeHandle));
                        return;
                    }

                    byte factionOrg = FactionAlignmentOf(faction);
                    byte crewOrg = NormalizeCrewOrg((byte) crew.org, invitee.playerInstance.OrganizationID.getValue()[0]);
                    if (crewOrg != factionOrg)
                    {
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.FactionInvalidMemberCode, inviteeHandle));
                        return;
                    }

                    if (IsInCombat(invitee))
                    {
                        // client.dll 0x621b63e9 -> 0x5a000019: "%s is in combat and can not be invited now."
                        Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.FactionInCombat, inviteeHandle));
                        return;
                    }

                    pending.GroupName = faction.name;
                    pending.InvitingFactionId = factionId;
                    pending.InvitedCrewId = inviteeCrew;
                    invitePacket = SocialPackets.FactionInvite(inviterHandle, faction.name);
                    break;
                }

                default:
                    return;
            }

            if (!Groups.AddInvite(pending, DateTime.UtcNow))
            {
                Send(inviter, SocialPackets.InviteAnswer(groupType, PreviousRequestCode(groupType), inviteeHandle));
                return;
            }

            if (groupType == SocialPackets.GroupTeam)
            {
                // Defer EnsureTeam until after all refusals and AddInvite succeed so refused invites
                // never strand the inviter in a phantom 1-member team (80 8d).
                LiveTeam team = EnsureTeam(inviter);
                pending.GroupName = team.Name;
                invitePacket = SocialPackets.TeamInvite(inviterHandle, team.Name);
            }

            Send(invitee, invitePacket);
            SocialBot.OnInvited(invitee, pending);
        }

        /// <summary>
        /// Neutral client-mapped status for Team/Crew/Faction lifecycle refusals.
        /// In stock client.dll, unmapped codes (including LT_ERROR = 1) fall through to "%s has declined to join..."
        /// in TeamManager::GetInviteError (0x62212350), CrewManager::GetInviteError (0x621a3ad0) and
        /// FactionManager::GetInviteError (0x621b63c0). 0x0d000038 maps to "%s is not allowed to join mission teams.",
        /// while 0x0d00001f and 0x0d00000c are the neutral mapped entries for Crew and Faction.
        /// </summary>
        internal static UInt32 LifecycleRefusalCode(byte groupType) =>
            groupType == SocialPackets.GroupTeam ? SocialPackets.TeamNotAllowed : PreviousRequestCode(groupType);

        private static UInt32 PreviousRequestCode(byte groupType)
        {
            switch (groupType)
            {
                case SocialPackets.GroupCrew: return SocialPackets.CrewPreviousRequestInProgress;
                case SocialPackets.GroupFaction: return SocialPackets.FactionPreviousRequestInProgress;
                default: return SocialPackets.TeamPreviousRequestInProgress;
            }
        }

        /// <summary>Client 6f: the invitee's answer. Declines go back to the inviter as 6f with the invitee's code.</summary>
        public void ProcessInviteAnswer(ref byte[] rpcData)
        {
            SocialRequests.InviteAnswer answer;
            if (!SocialRequests.TryParseInviteAnswer(rpcData, out answer))
            {
                return;
            }

            AnswerInvite(Store.currentClient, answer);
        }

        /// <summary>The invitee's answer, from client 6f or from SocialBot.</summary>
        internal static void AnswerInvite(WorldClient invitee, SocialRequests.InviteAnswer answer)
        {
            PendingInvite invite = Groups.TakeInvite(HandleOf(invitee), answer.GroupType, answer.InviterHandle, DateTime.UtcNow);
            if (invite == null)
            {
                Output.WriteDebugLog("[SOCIAL] Answer from " + HandleOf(invitee) + " to no pending invite from " + answer.InviterHandle);
                return;
            }

            WorldClient inviter = FindOnlineByCharId(invite.InviterCharId);
            if (!answer.Accepted && invite.FromCrewCreation)
            {
                // The crew creation window waits for 80 85: "Crew could not be created.  Invitation was declined."
                Send(inviter, SocialPackets.CrewCreated(0, invite.GroupName, invite.Org, SocialPackets.CrewCreateDeclined));
                return;
            }

            if (!answer.Accepted)
            {
                UInt32 code = answer.Result != 0 ? answer.Result : SocialPackets.InviteDeclinedCode(answer.GroupType);
                Send(inviter, SocialPackets.InviteAnswer(answer.GroupType, code, HandleOf(invitee)));
                return;
            }

            switch (answer.GroupType)
            {
                case SocialPackets.GroupTeam:
                    JoinTeam(invitee, invite);
                    break;
                case SocialPackets.GroupCrew:
                    JoinCrew(invitee, inviter, invite);
                    break;
                case SocialPackets.GroupFaction:
                    JoinFaction(invitee, inviter, invite);
                    break;
            }
        }

        /// <summary>Declines any pending Mission Team, Crew, or Faction invitations to <paramref name="ignorer"/> from <paramref name="ignoredHandle"/>.</summary>
        internal static void DeclinePendingInvitesFrom(WorldClient ignorer, string ignoredHandle)
        {
            if (ignorer == null || string.IsNullOrEmpty(ignoredHandle)) return;
            string myHandle = HandleOf(ignorer);
            if (string.IsNullOrEmpty(myHandle)) return;
            DateTime now = DateTime.UtcNow;
            foreach (byte groupType in new[] { SocialPackets.GroupTeam, SocialPackets.GroupCrew, SocialPackets.GroupFaction })
            {
                PendingInvite invite = Groups.TakeInvite(myHandle, groupType, ignoredHandle, now);
                if (invite == null) continue;
                WorldClient inviter = FindOnlineByCharId(invite.InviterCharId);
                if (inviter == null) continue;
                if (invite.FromCrewCreation)
                {
                    Send(inviter, SocialPackets.CrewCreated(0, invite.GroupName, invite.Org, SocialPackets.CrewCreateDeclined));
                }
                else
                {
                    Send(inviter, SocialPackets.InviteAnswer(groupType, SocialPackets.InviteDeclinedCode(groupType), myHandle));
                }
            }
        }

        private static void JoinTeam(WorldClient invitee, PendingInvite invite)
        {
            WorldClient inviter = FindOnlineByCharId(invite.InviterCharId);
            string lifecycleRefusal = GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupTeam, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return;
            }
            if (lifecycleRefusal != null)
            {
                if (inviter != null)
                {
                    Send(inviter, SocialPackets.InviteAnswer(SocialPackets.GroupTeam, LifecycleRefusalCode(SocialPackets.GroupTeam), HandleOf(invitee)));
                }
                byte[] notice = ServerPackets.BuildSystemChatMessage(lifecycleRefusal, "BROADCAST");
                Send(invitee, notice);
                if (inviter != null) Send(inviter, notice);
                return;
            }

            LiveTeam team = Groups.FindTeamOf(invite.InviterCharId);
            if (team == null)
            {
                Notice(invitee, "That mission team no longer exists.");
                return;
            }

            if (team.Members.Count >= SocialGroups.MaxTeamMembers)
            {
                Notice(invitee, "That mission team is full.");
                if (inviter != null)
                    Send(inviter, SocialPackets.InviteAnswer(SocialPackets.GroupTeam, SocialPackets.TeamNotAllowed, HandleOf(invitee)));
                return;
            }

            UInt32 charId = invitee.playerData.getCharID();
            // Refuse silently stealing a player who already joined another multi-member team while the invite was open.
            LiveTeam old = Groups.FindTeamOf(charId);
            if (old != null && old.Id != team.Id)
            {
                if (old.Members.Count >= 2)
                {
                    Notice(invitee, "You are already on another mission team.");
                    if (inviter != null)
                        Send(inviter, SocialPackets.InviteAnswer(SocialPackets.GroupTeam, SocialPackets.TeamCurrentMember, HandleOf(invitee)));
                    return;
                }
                LeaveTeam(invitee, false);
            }

            int place = Groups.AddTeamMember(team.Id, charId, HandleOf(invitee));
            if (place >= 0)
            {
                Groups.RemoveSeeker(charId);
                Groups.RemoveSeeker(invite.InviterCharId);
                Output.WriteDebugLog("[SOCIAL] " + HandleOf(invitee) + " accepted " + invite.InviterHandle +
                    "'s invite and joined mission team " + team.Id);
            }
            // Two-person capture 09:40:44-45: the newcomer gets 80 8e and MissionTeamID, the others 70 03.
            Send(invitee, SocialPackets.TeamInfo(charId, team.Id, team.LeaderCharId, team.Name, team.Members.ToList()));
            SetOwnGroupIds(invitee, null, null, team.Id);
            byte[] joined = SocialPackets.JoinedGroup(SocialPackets.GroupTeam, charId, (byte) place, HandleOf(invitee));
            foreach (UInt32 memberId in team.MemberIds().Where(id => id != charId))
            {
                Send(FindOnlineByCharId(memberId), joined);
            }
            MissionTeamHud.Refresh(invitee);
        }

        private static void JoinCrew(WorldClient invitee, WorldClient inviter, PendingInvite invite)
        {
            var db = Store.dbManager.WorldDbHandler;
            UInt32 crewId = invite.InvitingCrewId;
            if (crewId == 0 && !invite.FromCrewCreation)
                crewId = inviter != null ? CrewIdOf(inviter) : db.GetCrewIdByInviterHandle(invite.InviterHandle);
            bool founded = invite.FromCrewCreation || crewId == 0;
            bool inviteeIsBot = SocialBot.IsBot(invitee);
            UInt32 charId = invitee.playerData.getCharID();
            UInt32 factionId = 0;
            if (founded)
            {
                const string refused = "The crew could not be created. Both memberships were kept.";
                if (inviter == null || CrewIdOf(inviter) != 0 || CrewIdOf(invitee) != 0)
                {
                    RefuseCrewInvitation(invitee, inviter, invite, SocialPackets.CrewCreateAlreadyMember, refused);
                    return;
                }

                string inviterRefusal = GetCrewFoundingRefusal(inviter, out bool inviterIgnore);
                string inviteeRefusal = GetCrewFoundingRefusal(invitee, out bool inviteeIgnore);
                if (inviterIgnore || inviteeIgnore || inviterRefusal != null || inviteeRefusal != null)
                {
                    RefuseCrewInvitation(invitee, inviter, invite, SocialPackets.CrewCreateInProgress, refused);
                    return;
                }

                byte org = invite.FromCrewCreation ? invite.Org : NormalizeCrewOrg(inviter.playerInstance.OrganizationID.getValue()[0], 1);
                uint repStatus = invite.FromCrewCreation
                    ? ValidateCrewCreateOrgAndReputation(org, inviter, invitee)
                    : (HasCrewOrgReputation(invitee, org) ? SocialPackets.ResultOk : SocialPackets.CrewTargetInsufficientReputation);
                if (repStatus != SocialPackets.ResultOk)
                {
                    RefuseCrewInvitation(invitee, inviter, invite, repStatus, refused);
                    return;
                }
                try
                {
                    var result = db.FoundCrew(invite.InviterCharId, charId, inviteeIsBot, invite.GroupName, org);
                    if (result.CrewId == 0)
                    {
                        RefuseCrewInvitation(invitee, inviter, invite, result.Refusal, refused);
                        return;
                    }
                    crewId = result.CrewId;
                }
                catch (DbException error)
                {
                    Output.WriteDebugLog($"[SOCIAL] Crew founding rolled back founder={invite.InviterCharId} invitee={charId}: {error.Message}");
                    RefuseCrewInvitation(invitee, inviter, invite, SocialPackets.CrewRequestError, refused);
                    return;
                }
                Output.WriteDebugLog("[SOCIAL] " + invite.InviterHandle + " founded crew '" + invite.GroupName + "' (" + crewId + ")");
            }

            else
            {
                var admittedFaction = AdmitInvitedCrewMember(invitee, inviter, invite, crewId, inviteeIsBot);
                if (!admittedFaction.HasValue) return;
                factionId = admittedFaction.Value;
            }

            if (inviteeIsBot) SocialBot.SetCrew(invitee, crewId);
            // Two-person capture 09:41:13: the newcomer gets FactionID + CrewID on its own view, the member list
            // (80 86) and, when the crew is in a faction, the faction (7c mode 1 and 2); the others get 70 02.
            SetOwnGroupIds(invitee, factionId, crewId, null);
            SendCrewInfo(invitee, crewId);
            if (factionId != 0)
            {
                SendFactionInfo(invitee, factionId);
            }

            if (founded)
            {
                NotifyCrewFoundingToFounder(inviter, invitee, invite, crewId, factionId);
                return;
            }

            byte[] joined = SocialPackets.JoinedGroup(SocialPackets.GroupCrew, charId, 0, HandleOf(invitee));
            SendToAll(OnlineWhere(c => CrewIdOf(c) == crewId && c != invitee), joined);
        }

        internal static void NotifyCrewFoundingToFounder(WorldClient inviter, WorldClient invitee, PendingInvite invite,
            UInt32 crewId, UInt32 factionId)
        {
            SetOwnGroupIds(inviter, factionId, crewId, null);
            if (invite.FromCrewCreation)
            {
                // Stock 80 85 (0x621a9520) transitions CrewManager state (0x621a39c0), adds the creator as captain
                // (calling CrewManager::AddMember at 0x621a9622 -> 0x621a9820, which prints retail's local
                // "%s has joined the crew." line 0x02000119), closes ViewCrewCreation and opens ViewCrew. Sending
                // 80 86 (0x621a6fb0) afterwards skips the state transition and calls CrewManager::AddMember again
                // for the creator while ViewCrew is open, duplicating the founder row. Send 70 02 for the joining
                // invitee instead so ViewCrew displays one row per member.
                Send(inviter, SocialPackets.CrewCreated(crewId, invite.GroupName, invite.Org, SocialPackets.ResultOk));
                Send(inviter, SocialPackets.JoinedGroup(SocialPackets.GroupCrew, invitee.playerData.getCharID(), 0, HandleOf(invitee)));
                return;
            }

            SendCrewInfo(inviter, crewId);
        }

        private static uint? AdmitInvitedCrewMember(WorldClient invitee, WorldClient inviter, PendingInvite invite,
            uint crew, bool inviteeIsBot)
        {
            const string refused = "The crew invitation could not be accepted. Your affiliations were kept.";
            string lifecycleRefusal = GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupCrew, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return null;
            }
            if (lifecycleRefusal != null)
            {
                RefuseCrewInvitation(invitee, inviter, invite, SocialPackets.CrewPreviousRequestInProgress, lifecycleRefusal);
                return null;
            }

            uint charId = invitee.playerData.getCharID();
            bool inviterIsBot = SocialBot.IsBot(inviter);
            if (CrewIdOf(invitee) != 0 || (inviterIsBot && CrewIdOf(inviter) != crew))
            {
                RefuseCrewInvitation(invitee, inviter, invite, SocialPackets.CrewRequestError, refused);
                return null;
            }

            if (invite.Org != 0 && !HasCrewOrgReputation(invitee, invite.Org))
            {
                RefuseCrewInvitation(invitee, inviter, invite, SocialPackets.CrewTargetInsufficientReputation, refused);
                return null;
            }

            try
            {
                // An implicit founding invite can still join the offered crew after another invite founded it.
                string foundingName = invite.InvitingCrewId == 0 ? invite.GroupName : null;
                var result = Store.dbManager.WorldDbHandler.AdmitCrewMember(crew, invite.InviterCharId, charId,
                    inviterIsBot, inviteeIsBot, foundingName);
                if (result.Refusal == SocialPackets.ResultOk) return result.FactionId;
                RefuseCrewInvitation(invitee, inviter, invite, result.Refusal, refused);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[SOCIAL] Crew admission rolled back crew={crew} invitee={charId}: {error.Message}");
                RefuseCrewInvitation(invitee, inviter, invite, SocialPackets.CrewRequestError, refused);
            }
            return null;
        }

        private static void RefuseCrewInvitation(WorldClient invitee, WorldClient inviter, PendingInvite invite, uint status, string message)
        {
            if (invite.FromCrewCreation)
                Send(inviter, SocialPackets.CrewCreated(0, invite.GroupName, invite.Org, status));
            else
                Send(inviter, SocialPackets.InviteAnswer(SocialPackets.GroupCrew,
                    status == SocialPackets.CrewCreateInvalidName ? SocialPackets.CrewInvalidTeamName : status, HandleOf(invitee)));
            byte[] notice = ServerPackets.BuildSystemChatMessage(message, "BROADCAST");
            Send(inviter, notice);
            Send(invitee, notice);
        }

        internal static byte FactionAlignmentOf(Faction faction)
        {
            if (faction != null && faction.alignment >= 1 && faction.alignment <= 3)
            {
                return (byte) faction.alignment;
            }
            ushort resolved = Faction.ResolveAlignment(faction?.crews);
            return NormalizeCrewOrg((byte) resolved, 1);
        }

        internal static bool IsInCombat(WorldClient client)
        {
            if (client?.playerData == null)
            {
                return false;
            }
            if (client.playerData.duelId != 0)
            {
                return true;
            }
            CombatHandler fight = CombatManager.GetHandler(client);
            return fight != null && (fight.isCombatRunning || fight.HasActiveInterlock);
        }

        private static void JoinFaction(WorldClient captain, WorldClient inviter, PendingInvite invite)
        {
            string lifecycleRefusal = GetGroupAcceptRefusal(inviter, captain, SocialPackets.GroupFaction, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return;
            }
            if (lifecycleRefusal != null)
            {
                if (inviter != null)
                {
                    Send(inviter, SocialPackets.InviteAnswer(SocialPackets.GroupFaction, SocialPackets.FactionPreviousRequestInProgress, HandleOf(captain)));
                }
                RefuseFactionAdmission(captain, inviter, lifecycleRefusal);
                return;
            }

            if (IsInCombat(captain))
            {
                if (inviter != null)
                {
                    Send(inviter, SocialPackets.InviteAnswer(SocialPackets.GroupFaction, SocialPackets.FactionInCombat, HandleOf(captain)));
                }
                RefuseFactionAdmission(captain, inviter, "You cannot join a faction while in combat.");
                return;
            }

            uint factionId = invite.InvitingFactionId;
            uint crewId = invite.InvitedCrewId;
            try
            {
                if (!Store.dbManager.WorldDbHandler.AdmitCrewToFaction(
                    captain.playerData.getCharID(), crewId, invite.InviterCharId, factionId))
                {
                    RefuseFactionAdmission(captain, inviter, "That faction invitation is no longer valid. Ask for a new invitation.");
                    return;
                }
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[SOCIAL] Faction admission rolled back crew={crewId} faction={factionId}: {error.Message}");
                RefuseFactionAdmission(captain, inviter, "The faction join could not be saved. Your crew was kept. Ask for a new invitation.");
                return;
            }

            Output.WriteDebugLog($"[SOCIAL] Crew {crewId} joined faction {factionId} at rank {SocialPackets.BottomFactionRank}");
            Crew joinedCrew = Store.dbManager.WorldDbHandler.GetCrewData(crewId);
            NotifyFactionCrewJoined(
                captain,
                factionId,
                crewId,
                joinedCrew,
                OnlineWhere(c => CrewIdOf(c) == crewId),
                OnlineWhere(c => FactionIdOf(c) == factionId && CrewIdOf(c) != crewId));
        }

        /// <summary>
        /// Publishes a committed faction join without re-sending 7c mode 2 to existing faction members.
        /// Newcomer crew members get FactionID + full 7c mode 1/2 (ProxyM2_m2_packets 18:55:42). Existing faction
        /// members get incremental RPC 7d (client.dll 0x621b9480 -> 0x621bdc20) for the joining crew only; re-sending
        /// 7c mode 2 to existing members causes client.dll (0x621bf569 -> 0x621bdc20) to re-print
        /// "&lt;crew&gt; has joined the faction." for every crew already in the faction and duplicates rows in ViewFaction.
        /// </summary>
        internal static void NotifyFactionCrewJoined(
            WorldClient captain,
            uint factionId,
            uint joinedCrewId,
            Crew joinedCrew,
            IEnumerable<WorldClient> joiningCrewMembers,
            IEnumerable<WorldClient> existingFactionMembers,
            Action<WorldClient, uint> sendFullFactionInfo = null)
        {
            Action<WorldClient, uint> sendFull = sendFullFactionInfo ?? SendFactionInfo;
            foreach (WorldClient member in joiningCrewMembers)
            {
                SetOwnGroupIds(member, factionId, null, null);
                sendFull(member, factionId);
            }

            if (joinedCrew == null)
            {
                foreach (WorldClient member in existingFactionMembers)
                {
                    sendFull(member, factionId);
                }
                return;
            }

            uint captainCharId = captain != null ? captain.playerData.getCharID() : joinedCrew.masterPlayerCharId;
            string captainHandle = captain != null ? HandleOf(captain) : joinedCrew.characterMasterName;
            byte rank = joinedCrew.factionRank > 0 ? (byte)joinedCrew.factionRank : (byte)SocialPackets.BottomFactionRank;
            byte[] crewAdded = SocialPackets.FactionCrewAdded(
                joinedCrewId, joinedCrew.crewName, captainCharId, captainHandle,
                online: captain != null || FindOnlineByCharId(captainCharId) != null, rank: rank);
            SendToAll(existingFactionMembers, crewAdded);
        }

        private static void RefuseFactionAdmission(WorldClient captain, WorldClient inviter, string text)
        {
            byte[] notice = ServerPackets.BuildSystemChatMessage(text, "BROADCAST");
            Send(captain, notice);
            Send(inviter, notice);
        }

        internal static void SendCrewInfo(WorldClient client, UInt32 crewId)
        {
            if (crewId == 0)
            {
                Send(client, SocialPackets.NoCrewInfo(client.playerData.getCharID()));
                return;
            }

            Crew crew = Store.dbManager.WorldDbHandler.GetCrewData(crewId);
            if (crew == null || crew.crewName == null)
            {
                // A crew id with no crew behind it (deleted, or never made): say "no crew" rather than fail
                Send(client, SocialPackets.NoCrewInfo(client.playerData.getCharID()));
                return;
            }

            List<CrewMember> members = CrewMembersOf(crewId);
            UInt32 captain = members.Where(m => m.isCaptain).Select(m => m.charId).FirstOrDefault();
            UInt32 firstMate = members.Where(m => m.isFirstMate).Select(m => m.charId).FirstOrDefault();
            foreach (CrewMember member in members)
            {
                // The DB flag goes stale after a crash; the live client list is the truth.
                member.isOnline = (ushort) (member.charId == client.playerData.getCharID() ||
                                            FindOnlineByCharId(member.charId) != null ? 1 : 0);
            }

            Send(client, ServerPackets.BuildCrewInfoPacket(client.playerData.getCharID(), crew, members, captain, firstMate));
        }

        internal static void SendFactionInfo(WorldClient client, UInt32 factionId)
        {
            uint selfCharId = client.playerData.getCharID();
            Faction faction = Store.dbManager.WorldDbHandler.FetchFaction(factionId);
            if (faction == null || faction.factionId == 0)
            {
                Send(client, ServerPackets.BuildEmptyFactionInfoPacket(selfCharId));
                return;
            }
            faction.masterPlayerCharId = Store.dbManager.WorldDbHandler.GetCharIdByHandle(faction.masterPlayerHandle);
            foreach (Crew crew in faction.crews)
            {
                // The DB is_online flag goes stale after disconnects/crashes; live sessions are authoritative.
                crew.masterIsOnline = (ushort)(crew.masterPlayerCharId != 0 &&
                    (crew.masterPlayerCharId == selfCharId || FindOnlineByCharId(crew.masterPlayerCharId) != null) ? 1 : 0);
            }
            ushort alignment = faction.alignment >= 1 && faction.alignment <= 3
                ? faction.alignment
                : Faction.ResolveAlignment(faction.crews);
            Send(client, ServerPackets.BuildFactionInfoPacket(selfCharId, faction.factionId,
                alignment, faction.name, faction.masterPlayerCharId, faction.money));
            Send(client, ServerPackets.BuildFactionCrewsPacket(selfCharId, faction));
        }

        // ---- leaving and disbanding ---------------------------------------------------------------------------

        /// <summary>Client 71 &lt;type&gt;: leave my faction / crew / team.</summary>
        public void ProcessLeaveGroup(ref byte[] rpcData)
        {
            if (rpcData.Length < 1)
            {
                return;
            }

            WorldClient client = Store.currentClient;
            switch (rpcData[0])
            {
                case SocialPackets.GroupTeam:
                    LeaveTeam(client, true);
                    break;

                case SocialPackets.GroupCrew:
                    LeaveCrew(client);
                    break;

                case SocialPackets.GroupFaction:
                    LeaveFaction(client);
                    break;
            }
        }

        private static void LeaveFaction(WorldClient client)
        {
            uint factionId = FactionIdOf(client), crewId = CrewIdOf(client);
            string refusal;
            try
            {
                refusal = Store.dbManager.WorldDbHandler.LeaveFaction(client.playerData.getCharID(), crewId, factionId);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[SOCIAL] Faction leave rolled back crew={crewId} faction={factionId}: {error.Message}");
                refusal = "The faction could not be left. Your crew and faction were kept.";
            }
            if (refusal != null)
            {
                Send(client, ServerPackets.BuildSystemChatMessage(refusal, "BROADCAST"));
                try
                {
                    // The stock Leave sender clears the faction view locally before the server can answer.
                    if (factionId != 0) SendFactionInfo(client, factionId);
                }
                catch (DbException error)
                {
                    Output.WriteDebugLog($"[SOCIAL] Faction roster restore failed faction={factionId}: {error.Message}");
                }
                return;
            }

            foreach (WorldClient member in OnlineWhere(c => CrewIdOf(c) == crewId))
            {
                SetOwnGroupIds(member, 0, null, null);
                Send(member, SocialPackets.GroupDisbanded(SocialPackets.GroupFaction));
            }
            SendToAll(OnlineWhere(c => FactionIdOf(c) == factionId), SocialPackets.FactionCrewRemoved(crewId));
            Output.WriteDebugLog($"[SOCIAL] {HandleOf(client)} withdrew crew {crewId} from faction {factionId}");
        }

        private static void LeaveCrew(WorldClient client)
        {
            uint crewId = CrewIdOf(client);
            if (crewId == 0) return;

            uint charId = client.playerData.getCharID();
            (uint FactionId, CrewMember Successor, bool FactionLeaderChanged, bool Archived, bool ClearedFirstMate, string Refusal) result;
            try
            {
                result = Store.dbManager.WorldDbHandler.LeaveCrew(crewId, charId);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[SOCIAL] Crew leave rolled back crew={crewId} member={charId}: {error.Message}");
                RefuseCrewLeave(client, crewId, "The crew could not be left. Membership and leadership were kept.");
                return;
            }
            if (result.Refusal != null)
            {
                RefuseCrewLeave(client, crewId, result.Refusal);
                return;
            }

            // Two-person capture 09:43:53-54: the leaver gets zero IDs and the remaining crew gets 72 02.
            SetOwnGroupIds(client, 0, 0, null);
            List<WorldClient> remaining = OnlineWhere(c => CrewIdOf(c) == crewId);
            SendToAll(remaining, SocialPackets.LeftGroup(SocialPackets.GroupCrew, charId));
            if (result.ClearedFirstMate)
            {
                SocialBot.SetFirstMate(crewId, 0);
                NotifyCrewFirstMateCleared(remaining);
            }
            if (result.Successor is CrewMember next)
            {
                SendToAll(remaining, SocialPackets.NewLeader(SocialPackets.GroupCrew, next.charId));
            }

            if (result.FactionId != 0)
            {
                List<WorldClient> faction = OnlineWhere(c => FactionIdOf(c) == result.FactionId);
                if (result.Archived)
                    SendToAll(faction, SocialPackets.FactionCrewRemoved(crewId));
                else if (result.Successor is CrewMember successor)
                    NotifyFactionCrewCaptainChanged(crewId, successor.charId, successor.handle,
                        FindOnlineByCharId(successor.charId) != null, faction);
                else if (result.FactionLeaderChanged)
                    foreach (WorldClient member in faction) SendFactionInfo(member, result.FactionId);
            }
            Output.WriteDebugLog($"[SOCIAL] {HandleOf(client)} left crew {crewId}");
        }

        /// <summary>
        /// Broadcasts incremental RPC 7e (FactionCrewCaptain, client.dll 0x621ba500 -> 0x621ba470) to every online
        /// faction member, including the affected crew itself. Stock 75 02 (CrewManager::SetLeader, 0x621a9a40) never
        /// touches FactionManager or ViewFaction, while 7e updates the crew's captain handle/id/online flag, replaces
        /// its single row in ViewFaction -> More (0x620b2a00 + 0x620b2bd0) without re-printing "&lt;crew&gt; has joined
        /// the faction." or duplicating rows (unlike re-sending 7c mode 2), and calls ViewFaction::Refresh (0x620b0b30)
        /// to update the "Leader:" label and bank/leader controls live.
        /// </summary>
        internal static void NotifyFactionCrewCaptainChanged(
            uint crewId, uint captainCharId, string captainHandle, bool captainOnline, IEnumerable<WorldClient> factionMembers)
        {
            byte[] inFaction = SocialPackets.FactionCrewCaptain(crewId, captainCharId, captainHandle, captainOnline);
            SendToAll(factionMembers, inFaction);
        }

        /// <summary>
        /// Broadcasts RPC 80 87 00 00 00 00 (FirstMate(0), client.dll 0x621a9bb0 -> 0x6208edd0) to clear
        /// CrewManager.firstMateCharId (0x629e9cd4) without printing chat (FindMember(0) == NULL skips 0x6214c930).
        /// Stock 75 02 (CrewManager::SetLeader, 0x621a9a40 -> 0x621c0aa0) and 72 02 (CrewManager::OnMemberRemoved,
        /// 0x621c2500 -> 0x621a9930) never clear firstMateCharId, leaving stale " - FM" / " - FM - C" labels,
        /// context-menu "Remove First Mate", and Withdraw button state until relog.
        /// When promoting the First Mate to Captain, this must precede 75 02 because ViewCrew::OnFirstMateChanged(oldFM, 0)
        /// (0x6208ee32) resets oldFM's row text to bare handle before 75 02 stamps " - C".
        /// </summary>
        internal static void NotifyCrewFirstMateCleared(IEnumerable<WorldClient> crewMembers)
        {
            SendToAll(crewMembers, SocialPackets.FirstMate(0));
        }

        private static void RefuseCrewLeave(WorldClient client, uint crewId, string message)
        {
            Send(client, ServerPackets.BuildSystemChatMessage(message, "BROADCAST"));
            try
            {
                // The stock 71 sender clears its crew manager locally. Rebuild it with the committed roster.
                SendCrewInfo(client, crewId);
                uint faction = FactionIdOf(client);
                if (faction != 0) SendFactionInfo(client, faction);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[SOCIAL] Crew roster restore deferred crew={crewId}: {error.Message}");
            }
        }

        /// <summary>Client 77 &lt;type&gt;: disband my team / crew / faction. Retail answered a leader's 77 03 by sending
        /// 77 03 and MissionTeamID 0 to every member, the leader included.</summary>
        public void ProcessDisbandGroup(ref byte[] rpcData)
        {
            if (rpcData.Length < 1)
            {
                return;
            }

            WorldClient client = Store.currentClient;
            string handle = HandleOf(client);
            var db = Store.dbManager.WorldDbHandler;
            byte type = rpcData[0];
            switch (type)
            {
                case SocialPackets.GroupTeam:
                {
                    LiveTeam team = Groups.FindTeamOf(client.playerData.getCharID());
                    if (team == null)
                    {
                        Send(client, SocialPackets.ReleaseTeamRosterInput());
                        return;
                    }

                    if (team.LeaderCharId != client.playerData.getCharID())
                    {
                        Send(client, SocialPackets.ReleaseTeamRosterInput());
                        Send(client, SocialPackets.InviteAnswer(type, SocialPackets.TeamNotTeamLeader, handle));
                        return;
                    }

                    Groups.DisbandTeam(team.Id);
                    foreach (UInt32 memberId in team.MemberIds())
                    {
                        WorldClient member = FindOnlineByCharId(memberId);
                        if (member != null)
                        {
                            Send(member, SocialPackets.GroupDisbanded(type));
                            SetOwnGroupIds(member, null, null, 0);
                        }
                    }
                    MissionTeamHud.RefreshMembers(team.MemberIds());

                    break;
                }

                case SocialPackets.GroupCrew:
                {
                    UInt32 crewId = CrewIdOf(client);
                    UInt32 factionId;
                    try
                    {
                        var result = db.DisbandCrew(crewId, client.playerData.getCharID());
                        if (result.Refusal != null)
                        {
                            // client.dll GroupManager::DisbandGroup (0x621C04C0) locks group-roster input via
                            // 0x62019FC0 before sending 77 02; release it with 72 02 00 00 00 00 on refusal.
                            RefuseCrewRosterAction(client, result.Refusal);
                            return;
                        }
                        factionId = result.FactionId;
                    }
                    catch (DbException error)
                    {
                        Output.WriteDebugLog($"[SOCIAL] Crew disband rolled back crew={crewId}: {error.Message}");
                        RefuseCrewRosterAction(client,
                            "The crew could not be disbanded. The roster and bank were kept.");
                        return;
                    }

                    List<WorldClient> members = OnlineWhere(c => CrewIdOf(c) == crewId);
                    PublishCrewDisbanded(
                        crewId,
                        factionId,
                        members,
                        factionId != 0 ? OnlineWhere(c => FactionIdOf(c) == factionId && CrewIdOf(c) != crewId) : Enumerable.Empty<WorldClient>());
                    Output.WriteDebugLog($"[SOCIAL] {handle} disbanded crew {crewId}");

                    break;
                }

                case SocialPackets.GroupFaction:
                {
                    UInt32 factionId = FactionIdOf(client);
                    try
                    {
                        if (!db.DisbandFaction(client.playerData.getCharID(), factionId))
                        {
                            Send(client, ServerPackets.BuildSystemChatMessage("Only the leader of an active faction can disband it.", "BROADCAST"));
                            return;
                        }
                    }
                    catch (DbException error)
                    {
                        Output.WriteDebugLog($"[SOCIAL] Faction disband rolled back faction={factionId}: {error.Message}");
                        Send(client, ServerPackets.BuildSystemChatMessage(
                            "The faction could not be disbanded. The roster and bank were kept.", "BROADCAST"));
                        return;
                    }

                    List<WorldClient> members = OnlineWhere(c => FactionIdOf(c) == factionId);
                    foreach (WorldClient member in members)
                    {
                        SetOwnGroupIds(member, 0, null, null);
                        Send(member, SocialPackets.GroupDisbanded(type));
                    }
                    Output.WriteDebugLog($"[SOCIAL] {handle} disbanded faction {factionId}");

                    break;
                }
            }
        }

        /// <summary>Client 80 90 &lt;mode&gt;: the leader changed the loot mode; retail echoed it to every member.</summary>
        public void ProcessLootMode(ref byte[] rpcData)
        {
            if (rpcData.Length < 1)
            {
                return;
            }

            LiveTeam team = Groups.FindTeamOf(Store.currentClient.playerData.getCharID());
            if (team == null || team.LeaderCharId != Store.currentClient.playerData.getCharID())
            {
                return;
            }

            team.LootMode = rpcData[0];
            foreach (UInt32 memberId in team.MemberIds())
            {
                Send(FindOnlineByCharId(memberId), SocialPackets.LootMode(rpcData[0]));
            }
        }

        /// <summary>
        /// Broadcasts RPC 76 online/offline presence to online crewmates (type 2, charId) and, when the player
        /// is their crew's captain, to online faction members (type 1, crewId). Teams (type 3) are intentionally untouched.
        /// </summary>
        internal static void AnnounceGroupPresence(WorldClient client, bool online)
        {
            if (client?.playerData == null || client.playerInstance == null) return;
            uint charId = client.playerData.getCharID();
            if (charId == 0) return;

            uint crewId = CrewIdOf(client);
            if (crewId != 0)
            {
                byte[] crewNotice = SocialPackets.GroupMemberOnline(SocialPackets.GroupCrew, charId, online);
                SendToAll(OnlineWhere(c => !ReferenceEquals(c, client) && CrewIdOf(c) == crewId), crewNotice);
            }

            uint factionId = FactionIdOf(client);
            if (factionId != 0 && crewId != 0)
            {
                bool isCaptain = false;
                try
                {
                    Crew crew = Store.dbManager.WorldDbHandler.GetCrewData(crewId);
                    isCaptain = crew != null && crew.crewId == crewId &&
                                string.Equals(crew.characterMasterName, HandleOf(client), StringComparison.OrdinalIgnoreCase);
                }
                catch (DbException error)
                {
                    Output.WriteDebugLog($"[SOCIAL] Faction presence lookup skipped char={charId} crew={crewId}: {error.Message}");
                }

                if (isCaptain)
                {
                    byte[] factionNotice = SocialPackets.GroupMemberOnline(SocialPackets.GroupFaction, crewId, online);
                    SendToAll(OnlineWhere(c => !ReferenceEquals(c, client) && FactionIdOf(c) == factionId), factionNotice);
                }
            }
        }

        /// <summary>A player left the world: take them off their team.</summary>
        public static void PlayerLeftWorld(WorldClient client)
        {
            try
            {
                if (client?.playerData != null && client.playerData.groupPresenceAnnounced)
                {
                    client.playerData.groupPresenceAnnounced = false;
                    AnnounceGroupPresence(client, online: false);
                }
            }
            catch (Exception e)
            {
                Output.WriteDebugLog("[SOCIAL] Group presence offline announce failed: " + e.Message);
            }

            try
            {
                LeaveTeam(client, false);
            }
            catch (Exception e)
            {
                Output.WriteDebugLog("[SOCIAL] Team cleanup failed: " + e.Message);
            }

            UInt32 leftCharId = client.playerData.getCharID();
            Groups.ClearInvitesFor(client.playerInstance != null ? HandleOf(client) : null, leftCharId);
            Groups.RemoveSeeker(leftCharId);
            IgnoreFilter.RemovePlayer(client);
            CoderPets.ClearSimulacraCounter(leftCharId);
            EmoteHandler.PlayerLeftWorld(client);
            try
            {
                ChatRoomHandler.PlayerLeftWorld(client);
            }
            catch (Exception e)
            {
                Output.WriteDebugLog("[SOCIAL] Chat room cleanup failed: " + e.Message);
            }
        }

        // ---- removing members and handing over (72, 75, 80 87) ----------------------------------------------------

        private static void RefuseCrewRosterAction(WorldClient client, string message)
        {
            Send(client, SocialPackets.ReleaseCrewRosterInput());
            Send(client, ServerPackets.BuildSystemChatMessage(message, "BROADCAST"));
        }

        private static void RefuseCrewRemoval(WorldClient client,
            string message = "Only the crew captain can remove a current crew member.") =>
            RefuseCrewRosterAction(client, message);

        /// <summary>
        /// Publishes a committed crew disband: clears FactionID and CrewID on each member's self view and all
        /// nearby observers' views FIRST (02 80 80 c0 00 00 00 00 80 02 00 00 00 00), then sends 77 02 to each
        /// disbanded member, and finally notifies remaining faction members via 73 &lt;crewId&gt;.
        /// </summary>
        internal static void PublishCrewDisbanded(
            UInt32 crewId,
            UInt32 factionId,
            IEnumerable<WorldClient> disbandedMembers,
            IEnumerable<WorldClient> remainingFactionMembers)
        {
            List<WorldClient> members = disbandedMembers.Where(m => m != null).ToList();
            foreach (WorldClient member in members)
            {
                SetOwnGroupIds(member, 0, 0, null);
                SocialBot.SetCrew(member, 0);
            }

            byte[] disbanded = SocialPackets.GroupDisbanded(SocialPackets.GroupCrew);
            foreach (WorldClient member in members)
            {
                Send(member, disbanded);
            }

            if (factionId != 0)
            {
                SendToAll(remainingFactionMembers, SocialPackets.FactionCrewRemoved(crewId));
            }
        }

        /// <summary>
        /// Publishes a committed crew member removal (72 02):
        /// 1. Clears FactionID and CrewID on the removed member's self view and all nearby observers' views FIRST
        ///    so remote nameplates and right-click "Recruit to Crew" (client.dll 0x625A84E9 / 0x62633BC6) update live.
        /// 2. Sends 72 02 &lt;target&gt; ONLY to remaining crewmates (client.dll 0x621C255F -> 0x621A9930 prints
        ///    "%s has left the crew." and removes their ViewCrew row).
        /// 3. Sends 77 02 (GroupDisbanded(GroupCrew)) to the removed member instead of 72 02 &lt;self&gt;, because
        ///    client.dll GroupManager::OnMemberRemoved (0x621C2527) hardcodes Mission Team string 0x80000077
        ///    ("You have been booted from your team.") when targetCharId == myCharId, whereas 77 02 (0x621BF8F0)
        ///    calls CrewManager::Clear (0x621A74D0) cleanly ("You are no longer a member of the crew!").
        /// 4. Clears First Mate on remaining crewmates (80 87 00 00 00 00) when the removed member was First Mate.
        /// </summary>
        internal static void PublishCrewMemberRemoved(
            UInt32 crewId,
            UInt32 targetCharId,
            bool clearedFirstMate,
            IEnumerable<WorldClient> remainingCrewMembers,
            WorldClient removedMember)
        {
            if (removedMember != null)
            {
                SetOwnGroupIds(removedMember, 0, 0, null);
            }

            List<WorldClient> remaining = remainingCrewMembers.Where(m => m != null).ToList();
            byte[] removed = SocialPackets.LeftGroup(SocialPackets.GroupCrew, targetCharId);
            SendToAll(remaining, removed);

            if (removedMember != null)
            {
                Send(removedMember, SocialPackets.GroupDisbanded(SocialPackets.GroupCrew));
            }

            if (clearedFirstMate)
            {
                SocialBot.SetFirstMate(crewId, 0);
                NotifyCrewFirstMateCleared(remaining);
            }
        }

        /// <summary>
        /// Client 72 &lt;type&gt; &lt;charId&gt;: the team leader boots a member (team window Boot, 0x621c0c40), or the crew
        /// captain removes one (crew window "Remove"). For Mission Teams, the booted player gets 72 03 &lt;self&gt;
        /// ("You have been booted from your team."). For Crews, remaining crewmates get 72 02 &lt;target&gt; while the
        /// removed player gets 77 02 (clean CrewManager::Clear without the hardcoded Mission Team boot string).
        /// </summary>
        public static void ProcessRemoveMember(WorldClient client, byte[] rpcData)
        {
            if (rpcData.Length < 5)
            {
                if (rpcData.Length > 0 && rpcData[0] == SocialPackets.GroupCrew)
                    RefuseCrewRemoval(client);
                else if (rpcData.Length > 0 && rpcData[0] == SocialPackets.GroupTeam)
                    Send(client, SocialPackets.ReleaseTeamRosterInput());
                return;
            }

            byte type = rpcData[0];
            UInt32 target = BitConverter.ToUInt32(rpcData, 1);
            UInt32 me = client.playerData.getCharID();
            if (target == me)
            {
                if (type == SocialPackets.GroupCrew)
                    RefuseCrewRemoval(client, "Use Leave Crew to remove yourself.");
                else if (type == SocialPackets.GroupTeam)
                    Send(client, SocialPackets.ReleaseTeamRosterInput());
                return; // the client sends 71 to leave
            }

            switch (type)
            {
                case SocialPackets.GroupTeam:
                {
                    LiveTeam team = Groups.FindTeamOf(me);
                    if (team == null || team.LeaderCharId != me)
                    {
                        Send(client, SocialPackets.ReleaseTeamRosterInput());
                        Send(client, SocialPackets.InviteAnswer(type, SocialPackets.TeamNotTeamLeader, HandleOf(client)));
                        return;
                    }

                    if (!team.HasMember(target))
                    {
                        Send(client, SocialPackets.ReleaseTeamRosterInput());
                        return;
                    }

                    UInt32 previousLeader = team.LeaderCharId;
                    List<UInt32> before = team.MemberIds();
                    LiveTeam after = Groups.RemoveTeamMember(team.Id, target);
                    WorldClient booted = FindOnlineByCharId(target);
                    FinalizeTeamDeparture(Groups, before, previousLeader, target, after, booted,
                        departedRpc: SocialPackets.LeftGroup(SocialPackets.GroupTeam, target),
                        clearDepartedGroupId: true, FindOnlineByCharId);
                    MissionTeamHud.RefreshMembers(before);

                    Output.WriteDebugLog("[SOCIAL] " + HandleOf(client) + " boots " + target + " from " + team.Name);
                    break;
                }

                case SocialPackets.GroupCrew:
                {
                    var db = Store.dbManager.WorldDbHandler;
                    UInt32 crewId = CrewIdOf(client);
                    if (crewId == 0)
                    {
                        RefuseCrewRemoval(client);
                        return;
                    }

                    List<CrewMember> members;
                    WorldClient gone = FindOnlineByCharId(target);
                    bool clearedFirstMate;
                    try
                    {
                        members = CrewMembersOf(crewId);
                        if (SocialBot.IsBot(gone))
                        {
                            CrewMember botMember = members.FirstOrDefault(m => m.charId == target);
                            if (!IsCaptain(client, crewId) || botMember == null)
                            {
                                RefuseCrewRemoval(client);
                                return;
                            }
                            clearedFirstMate = botMember.isFirstMate;
                            SocialBot.SetCrew(gone, 0);
                        }
                        else
                        {
                            var ejection = db.EjectCrewMember(me, crewId, target);
                            if (!ejection.Removed)
                            {
                                RefuseCrewRemoval(client);
                                return;
                            }
                            clearedFirstMate = ejection.ClearedFirstMate;
                        }
                    }
                    catch (DbException error)
                    {
                        Output.WriteDebugLog($"[SOCIAL] Crew member removal rolled back crew={crewId} member={target}: {error.Message}");
                        RefuseCrewRemoval(client, "The crew member could not be removed. The roster was kept.");
                        return;
                    }

                    PublishCrewMemberRemoved(
                        crewId,
                        target,
                        clearedFirstMate,
                        members.Where(m => m.charId != target).Select(m => FindOnlineByCharId(m.charId)),
                        gone);

                    Output.WriteDebugLog("[SOCIAL] " + HandleOf(client) + " removes " + target + " from crew " + crewId);
                    break;
                }
            }
        }

        /// <summary>
        /// Client 75 &lt;type&gt; &lt;charId&gt;: the team leader makes a member leader (team window Promote, 0x621c0700), or
        /// the crew captain makes a member captain (crew window "Make Captain"). Every member gets 75 with the new id. A
        /// crew in a faction also tells the faction (7e: the crew's captain in the faction's crew list).
        /// </summary>
        public static void ProcessMakeLeader(WorldClient client, byte[] rpcData)
        {
            const string crewRefusal = "Only the crew captain can transfer leadership to another current crew member.";
            if (rpcData.Length < 5)
            {
                if (rpcData.Length > 0 && rpcData[0] == SocialPackets.GroupCrew)
                    RefuseCrewRosterAction(client, crewRefusal);
                else if (rpcData.Length > 0 && rpcData[0] == SocialPackets.GroupTeam)
                    Send(client, SocialPackets.ReleaseTeamRosterInput());
                return;
            }

            byte type = rpcData[0];
            UInt32 target = BitConverter.ToUInt32(rpcData, 1);
            UInt32 me = client.playerData.getCharID();
            switch (type)
            {
                case SocialPackets.GroupTeam:
                {
                    LiveTeam team = Groups.FindTeamOf(me);
                    if (team == null || team.LeaderCharId != me)
                    {
                        Send(client, SocialPackets.ReleaseTeamRosterInput());
                        Send(client, SocialPackets.InviteAnswer(type, SocialPackets.TeamNotTeamLeader, HandleOf(client)));
                        return;
                    }

                    if (target == me || !Groups.SetLeader(team.Id, target))
                    {
                        Send(client, SocialPackets.ReleaseTeamRosterInput());
                        return;
                    }

                    byte[] leader = SocialPackets.NewLeader(type, target);
                    foreach (UInt32 memberId in team.MemberIds())
                    {
                        Send(FindOnlineByCharId(memberId), leader);
                    }
                    MissionTeamHud.RefreshMembers(team.MemberIds());

                    Output.WriteDebugLog("[SOCIAL] " + team.Name + " is now led by " + target);
                    break;
                }

                case SocialPackets.GroupCrew:
                {
                    var db = Store.dbManager.WorldDbHandler;
                    UInt32 crewId = CrewIdOf(client);
                    if (crewId == 0 || target == me)
                    {
                        RefuseCrewRosterAction(client, crewRefusal);
                        return;
                    }

                    List<CrewMember> members;
                    CrewMember next;
                    uint factionId;
                    bool clearedFirstMate;
                    try
                    {
                        members = CrewMembersOf(crewId);
                        next = members.FirstOrDefault(m => m.charId == target);
                        var transfer = next == null ? null : db.TransferCrewCaptain(crewId, me, target,
                            SocialBot.IsBot(client), SocialBot.IsBot(FindOnlineByCharId(target)) ? next : null);
                        if (!transfer.HasValue)
                        {
                            RefuseCrewRosterAction(client, crewRefusal);
                            return;
                        }

                        factionId = transfer.Value.FactionId;
                        clearedFirstMate = transfer.Value.ClearedFirstMate;
                        if (clearedFirstMate)
                            SocialBot.SetFirstMate(crewId, 0);
                    }
                    catch (DbException error)
                    {
                        Output.WriteDebugLog($"[SOCIAL] Crew captain transfer rolled back crew={crewId} member={target}: {error.Message}");
                        RefuseCrewRosterAction(client, "The captain could not be changed. Crew and faction leadership were kept.");
                        return;
                    }

                    List<WorldClient> crewClients = members
                        .Select(m => FindOnlineByCharId(m.charId))
                        .Where(c => c != null)
                        .ToList();
                    if (clearedFirstMate)
                    {
                        NotifyCrewFirstMateCleared(crewClients);
                    }
                    SendToAll(crewClients, SocialPackets.NewLeader(type, target));

                    if (factionId != 0)
                    {
                        NotifyFactionCrewCaptainChanged(crewId, target, next.handle,
                            FindOnlineByCharId(target) != null, OnlineWhere(c => FactionIdOf(c) == factionId));
                    }

                    Output.WriteDebugLog("[SOCIAL] Crew " + crewId + " is now led by " + next.handle);
                    break;
                }
            }
        }

        /// <summary>Client 80 87 &lt;charId&gt;: the captain makes a member first mate ("Make First Mate"), or 0 to demote
        /// the first mate. Every online member gets 80 87 with the id.</summary>
        public static void ProcessSetFirstMate(WorldClient client, byte[] rpcData)
        {
            if (rpcData.Length < 4)
            {
                return;
            }

            const string refused = "Only the crew captain can appoint another current crew member as first mate or clear the role.";
            uint target = BitConverter.ToUInt32(rpcData, 0);
            uint crewId = CrewIdOf(client);
            var selected = FindOnlineByCharId(target);
            bool targetIsBot = SocialBot.IsBot(selected);
            try
            {
                if ((targetIsBot && CrewIdOf(selected) != crewId) ||
                    !Store.dbManager.WorldDbHandler.ChangeCrewFirstMate(crewId, client.playerData.getCharID(),
                        target, SocialBot.IsBot(client), targetIsBot))
                {
                    Send(client, ServerPackets.BuildSystemChatMessage(refused, "BROADCAST"));
                    return;
                }
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[SOCIAL] Crew first mate change rolled back crew={crewId} member={target}: {error.Message}");
                Send(client, ServerPackets.BuildSystemChatMessage("The first mate could not be changed. The roster was kept.", "BROADCAST"));
                return;
            }

            SocialBot.SetFirstMate(crewId, target);
            SendToAll(OnlineWhere(c => CrewIdOf(c) == crewId), SocialPackets.FirstMate(target));
            Output.WriteDebugLog($"[SOCIAL] Crew {crewId} first mate: {target}");
        }

        /// <summary>The crew's members: the database's, and SocialBot when it is in the crew.</summary>
        internal static List<CrewMember> CrewMembersOf(UInt32 crewId)
        {
            List<CrewMember> members = Store.dbManager.WorldDbHandler.GetCrewMembersForCrewId(crewId);
            members.AddRange(SocialBot.CrewMembers(crewId));
            return members;
        }

        private static bool IsCaptain(WorldClient client, UInt32 crewId)
        {
            if (crewId == 0)
            {
                return false;
            }

            Crew crew = Store.dbManager.WorldDbHandler.GetCrewData(crewId);
            return crew != null && string.Equals(crew.characterMasterName, HandleOf(client), StringComparison.OrdinalIgnoreCase);
        }

        // ---- faction ranks and removing a crew (80 80, 73) --------------------------------------------------------

        /// <summary>
        /// Client 80 80 &lt;crewId&gt; &lt;bPromote&gt;: a captain promotes or demotes another crew of the faction (faction
        /// members window, 0x620b2720 / 0x620b26a0). Success goes to every online member of the faction as 7f; a refusal
        /// to the captain as 80 81, the only thing that record is ever used for.
        /// </summary>
        public static void ProcessFactionRank(WorldClient client, byte[] rpcData)
        {
            if (rpcData.Length < 5)
            {
                return;
            }

            UInt32 targetCrewId = BitConverter.ToUInt32(rpcData, 0);
            bool promote = rpcData[4] != 0;
            uint factionId = FactionIdOf(client);
            uint myCrewId = CrewIdOf(client);
            uint status;
            ushort newRank;
            try
            {
                (status, newRank) = Store.dbManager.WorldDbHandler.ChangeFactionRank(
                    client.playerData.getCharID(), myCrewId, factionId, targetCrewId, promote);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[SOCIAL] Faction rank change rolled back crew={targetCrewId} faction={factionId}: {error.Message}");
                // The stock 80 81 handler uses its generic rank error for an unmapped status.
                Send(client, SocialPackets.FactionRankFailed(targetCrewId, promote, 0));
                Send(client, ServerPackets.BuildSystemChatMessage("The faction rank change could not be saved. The roster was kept.", "BROADCAST"));
                return;
            }

            if (status != SocialPackets.ResultOk)
            {
                Send(client, SocialPackets.FactionRankFailed(targetCrewId, promote, status));
                return;
            }

            SendToAll(OnlineWhere(c => FactionIdOf(c) == factionId), SocialPackets.FactionRank(targetCrewId, (byte) newRank));
            Output.WriteDebugLog("[SOCIAL] Crew " + targetCrewId + " is now rank " + newRank + " in faction " + factionId);
        }

        /// <summary>
        /// Client 73 &lt;crewId&gt;: the captain of a leading crew (rank 1) removes a crew from the faction (faction members
        /// window "Remove"). Every online member of the faction gets 73 with the crew; the removed crew's clients clear
        /// their faction. A refusal is 74, "Failed to eject faction."
        /// </summary>
        public static void ProcessFactionRemoveCrew(WorldClient client, byte[] rpcData)
        {
            if (rpcData.Length < 4)
            {
                return;
            }

            UInt32 targetCrewId = BitConverter.ToUInt32(rpcData, 0);
            UInt32 factionId = FactionIdOf(client);
            UInt32 myCrewId = CrewIdOf(client);
            try
            {
                if (!Store.dbManager.WorldDbHandler.EjectCrewFromFaction(client.playerData.getCharID(), myCrewId, factionId, targetCrewId))
                {
                    Send(client, SocialPackets.FactionRemoveFailed(targetCrewId, SocialPackets.FactionNotAuthorized));
                    return;
                }
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[SOCIAL] Faction ejection rolled back crew={targetCrewId} faction={factionId}: {error.Message}");
                // The stock 74 consumer displays its generic failure regardless of Status.
                Send(client, SocialPackets.FactionRemoveFailed(targetCrewId, 0));
                Send(client, ServerPackets.BuildSystemChatMessage("The faction removal could not be saved. The roster was kept.", "BROADCAST"));
                return;
            }

            List<WorldClient> everyone = OnlineWhere(c => FactionIdOf(c) == factionId || CrewIdOf(c) == targetCrewId);
            foreach (WorldClient member in everyone.Where(c => CrewIdOf(c) == targetCrewId))
            {
                SetOwnGroupIds(member, 0, null, null);
            }
            SendToAll(everyone, SocialPackets.FactionCrewRemoved(targetCrewId));

            Output.WriteDebugLog("[SOCIAL] " + HandleOf(client) + " removed crew " + targetCrewId + " from faction " + factionId);
        }

        // ---- creating a crew from its window (80 84) -------------------------------------------------------------

        /// <summary>
        /// Client 80 84 &lt;invitee offset&gt; &lt;crew name offset&gt; &lt;org u8&gt;, the crew creation window
        /// (viewcrewcreation.cpp): found a crew by inviting someone. The invitee gets the usual crew invite (80 88); the
        /// crew exists once they accept, and the creator hears the outcome as 80 85 (0: "Crew created.").
        /// </summary>
        internal static string GetCrewFoundingRefusal(WorldClient client, out bool ignoreSilently)
        {
            ignoreSilently = false;
            if (client?.playerData == null || !client.Alive || !client.playerData.getOnWorld() ||
                client.playerData.DistrictIsLA() || client.playerData.worldChangePending ||
                client.playerData.waitForRPCShutDown)
            {
                ignoreSilently = true;
                return null;
            }

            if (TradeHandler.HasActiveSession(client))
            {
                return "You cannot create a crew while trading.";
            }

            if (client.playerData.isDead || client.playerData.duelDeath || client.playerData.isJackoutInProgress)
            {
                return "You cannot create a crew right now.";
            }

            return null;
        }

        internal static bool HasCrewOrgReputation(WorldClient client, byte org)
        {
            if (client == null || SocialBot.IsBot(client))
            {
                return true;
            }

            return MissionContacts.Reputation(client, org) >= SocialGroups.MinCrewOrgReputation;
        }

        internal static uint ValidateCrewCreateOrgAndReputation(byte rawOrg, WorldClient founder, WorldClient invitee)
        {
            if (!SocialGroups.IsValidCrewOrg(rawOrg))
            {
                return SocialPackets.CrewCreateInvalidOrg;
            }

            if (!HasCrewOrgReputation(founder, rawOrg))
            {
                return SocialPackets.CrewCreateInsufficientReputation;
            }

            if (!HasCrewOrgReputation(invitee, rawOrg))
            {
                return SocialPackets.CrewTargetInsufficientReputation;
            }

            return SocialPackets.ResultOk;
        }

        public static void ProcessCreateCrew(WorldClient client, byte[] rpcData)
        {
            if (rpcData == null || rpcData.Length < 5)
            {
                return;
            }

            string invitee, crewName;
            if (!SocialRequests.TryReadSized(rpcData, (rpcData[0] | (rpcData[1] << 8)) - 2, out invitee) ||
                !SocialRequests.TryReadSized(rpcData, (rpcData[2] | (rpcData[3] << 8)) - 2, out crewName))
            {
                return;
            }

            string lifecycleRefusal = GetCrewFoundingRefusal(client, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return;
            }

            byte rawOrg = rpcData[4];
            byte org = SocialGroups.IsValidCrewOrg(rawOrg)
                ? rawOrg
                : NormalizeCrewOrg(rawOrg, client.playerInstance.OrganizationID.getValue()[0]);
            crewName = crewName.Trim();
            if (lifecycleRefusal != null)
            {
                Send(client, SocialPackets.CrewCreated(0, crewName, org, SocialPackets.CrewCreateInProgress));
                Send(client, ServerPackets.BuildSystemChatMessage(lifecycleRefusal, "BROADCAST"));
                return;
            }

            var db = Store.dbManager.WorldDbHandler;
            WorldClient other = MailPackets.TryLocalRecipient(invitee, ChatAddress.WorldName, out string localInvitee)
                ? FindOnlineByHandle(localInvitee)
                : null;
            uint status = SocialPackets.ResultOk;
            if (CrewIdOf(client) != 0)
            {
                status = SocialPackets.CrewCreateAlreadyMember;
            }
            else if (!SocialGroups.IsValidCrewOrg(rawOrg))
            {
                status = SocialPackets.CrewCreateInvalidOrg;
            }
            else if (crewName.Length == 0 || crewName.Length > 31 || db.CrewNameExists(crewName))
            {
                status = SocialPackets.CrewCreateInvalidName;
            }
            else if (other == null || other == client || !other.Alive || other.playerData == null ||
                     !other.playerData.getOnWorld() || other.playerData.DistrictIsLA() ||
                     other.playerData.worldChangePending || other.playerData.waitForRPCShutDown)
            {
                status = SocialPackets.CrewInvalidCharacterName;
            }
            else if (IgnoreFilter.Ignores(other, client))
            {
                status = SocialPackets.CrewInviteDeclined;
            }
            else if (other.playerData.isDead || other.playerData.duelDeath ||
                     other.playerData.isJackoutInProgress || TradeHandler.HasActiveSession(other))
            {
                status = SocialPackets.CrewCreateInProgress;
            }
            else if (CrewIdOf(other) != 0)
            {
                status = SocialPackets.CrewCreateAlreadyMember;
            }
            else
            {
                status = ValidateCrewCreateOrgAndReputation(rawOrg, client, other);
            }

            if (status != SocialPackets.ResultOk)
            {
                Send(client, SocialPackets.CrewCreated(0, crewName, org, status));
                return;
            }

            PendingInvite pending = new PendingInvite
            {
                GroupType = SocialPackets.GroupCrew,
                InviterCharId = client.playerData.getCharID(),
                InviterHandle = HandleOf(client),
                InviteeHandle = HandleOf(other),
                GroupName = crewName,
                FromCrewCreation = true,
                Org = org
            };
            if (!Groups.AddInvite(pending, DateTime.UtcNow))
            {
                Send(client, SocialPackets.CrewCreated(0, crewName, org, SocialPackets.CrewCreateInProgress));
                return;
            }

            Output.WriteDebugLog("[SOCIAL] " + pending.InviterHandle + " creates crew '" + crewName + "' with " + pending.InviteeHandle);
            Send(other, SocialPackets.CrewInvite(pending.InviterHandle, crewName, org));
            SocialBot.OnInvited(other, pending);
        }

        // ---- looking for team (80 91, 80 92) ---------------------------------------------------------------------

        /// <summary>
        /// Client 80 91 &lt;RemoveFromSeekerList&gt; &lt;ExtraDisciplines offset&gt; &lt;OrgsToWorkWith offset&gt;: the team
        /// window's Seek button puts the player on the list, or takes them off. The client says so itself; nothing goes
        /// back. Players already on a multi-member mission team or in the Loading Area are not kept on the seeker list.
        /// </summary>
        public static void ProcessSeekTeam(WorldClient client, byte[] rpcData)
        {
            if (client?.playerData == null || client.playerInstance == null || rpcData.Length < 1)
            {
                return;
            }

            UInt32 charId = client.playerData.getCharID();
            if (rpcData[0] != 0)
            {
                Groups.RemoveSeeker(charId);
                Output.WriteDebugLog("[SOCIAL] " + HandleOf(client) + " stops looking for a team");
                return;
            }

            if (client.playerData.DistrictIsLA() || Groups.IsOnMultiMemberTeam(charId))
            {
                Groups.RemoveSeeker(charId);
                Output.WriteDebugLog("[SOCIAL] " + HandleOf(client) + " cannot flag seeking while already teamed or in Loading Area");
                return;
            }

            TeamSeeker seeker = SeekerOf(client);
            if (rpcData.Length >= 5)
            {
                int extraOffset = (rpcData[1] | (rpcData[2] << 8)) - 2;
                int orgsOffset = (rpcData[3] | (rpcData[4] << 8)) - 2;
                if (extraOffset >= 0 && extraOffset + 2 <= rpcData.Length)
                {
                    int count = rpcData[extraOffset] | (rpcData[extraOffset + 1] << 8);
                    for (int i = 0; i < count && extraOffset + 2 + i * 4 + 4 <= rpcData.Length && seeker.ExtraDisciplines.Count < SocialPackets.MaxSeekerExtraDisciplines; i++)
                    {
                        UInt32 abilityId = BitConverter.ToUInt32(rpcData, extraOffset + 2 + i * 4);
                        if (abilityId != 0 && abilityId != SocialGroups.AnyDisciplineSentinel && !seeker.ExtraDisciplines.Contains(abilityId))
                        {
                            seeker.ExtraDisciplines.Add(abilityId);
                        }
                    }
                }

                if (orgsOffset >= 0 && orgsOffset + 2 <= rpcData.Length)
                {
                    int count = rpcData[orgsOffset] | (rpcData[orgsOffset + 1] << 8);
                    for (int i = 0; i < count && orgsOffset + 2 + i < rpcData.Length; i++)
                    {
                        byte orgId = rpcData[orgsOffset + 2 + i];
                        if (orgId != SocialGroups.AnyOrgSentinel && !seeker.OrgsToWorkWith.Contains(orgId))
                        {
                            seeker.OrgsToWorkWith.Add(orgId);
                        }
                    }
                }
            }

            Groups.AddSeeker(seeker);
            Output.WriteDebugLog("[SOCIAL] " + HandleOf(client) + " is looking for a team");
        }

        internal static TeamSeeker SeekerOf(WorldClient client, List<UInt32> extraDisciplines = null, List<byte> orgsToWorkWith = null) => new TeamSeeker
        {
            CharId = client.playerData.getCharID(),
            Handle = HandleOf(client),
            Level = client.playerInstance.Level.getValue()[0],
            Org = client.playerInstance.OrganizationID.getValue()[0],
            FactionId = FactionIdOf(client),
            BestDiscipline = NumericalUtils.ByteArrayToUint32(client.playerInstance.TitleAbility.getValue(), 1),
            ExtraDisciplines = extraDisciplines != null ? new List<UInt32>(extraDisciplines) : new List<UInt32>(),
            OrgsToWorkWith = orgsToWorkWith != null ? new List<byte>(orgsToWorkWith) : new List<byte>()
        };

        /// <summary>
        /// Client 80 92 &lt;MinLevel&gt; &lt;MaxLevel&gt; &lt;MyFactionOnly&gt; &lt;DesiredDisciplines offset&gt;
        /// &lt;OrgsToWorkWith offset&gt; (the Find Team Members window): answered with 80 93, the seekers that pass. Each
        /// array is a u16 count then its elements, u32 ability ids and u8 organisations.
        /// Refreshes live level/org/faction/discipline, filters out offline/LA/teamed/ignored seekers, and populates
        /// InYourFaction (+0x26, Image_Faction visibility) and ExtraDisciplines (+0x2b..+0x3e).
        /// </summary>
        public static void ProcessFindSeekers(WorldClient client, byte[] rpcData)
        {
            if (client?.playerData == null || client.playerInstance == null || rpcData.Length < 7)
            {
                return;
            }

            SeekerSearch search = new SeekerSearch
            {
                MinLevel = rpcData[0],
                MaxLevel = rpcData[1],
                MyFactionOnly = rpcData[2] != 0,
                FactionId = FactionIdOf(client)
            };
            int disciplines = (rpcData[3] | (rpcData[4] << 8)) - 2;
            int orgs = (rpcData[5] | (rpcData[6] << 8)) - 2;
            if (disciplines >= 0 && disciplines + 2 <= rpcData.Length)
            {
                int count = rpcData[disciplines] | (rpcData[disciplines + 1] << 8);
                for (int i = 0; i < count && disciplines + 2 + i * 4 + 4 <= rpcData.Length; i++)
                {
                    search.Disciplines.Add(BitConverter.ToUInt32(rpcData, disciplines + 2 + i * 4));
                }
            }

            if (orgs >= 0 && orgs + 2 <= rpcData.Length)
            {
                int count = rpcData[orgs] | (rpcData[orgs + 1] << 8);
                for (int i = 0; i < count && orgs + 2 + i < rpcData.Length; i++)
                {
                    search.Orgs.Add(rpcData[orgs + 2 + i]);
                }
            }

            UInt32 searcherCharId = client.playerData.getCharID();
            List<TeamSeeker> liveCandidates = new List<TeamSeeker>();
            foreach (TeamSeeker candidate in Groups.SnapshotSeekers())
            {
                if (candidate == null || candidate.CharId == searcherCharId)
                {
                    continue;
                }

                if (Groups.IsOnMultiMemberTeam(candidate.CharId))
                {
                    Groups.RemoveSeeker(candidate.CharId);
                    continue;
                }

                WorldClient live = FindOnlineByCharId(candidate.CharId);
                if (live == null || live.playerData == null || !live.playerData.getOnWorld() ||
                    live.playerData.DistrictIsLA() || live.playerInstance == null)
                {
                    continue;
                }

                if (IgnoreFilter.Ignores(live, client) || IgnoreFilter.Ignores(client, live))
                {
                    continue;
                }

                liveCandidates.Add(SeekerOf(live, candidate.ExtraDisciplines, candidate.OrgsToWorkWith));
            }

            List<SocialPackets.Seeker> found = SocialGroups.FilterSeekers(liveCandidates, searcherCharId, search)
                .Select(s => new SocialPackets.Seeker
                {
                    CharId = s.CharId,
                    Handle = s.Handle,
                    Level = s.Level,
                    InYourFaction = search.FactionId != 0 && s.FactionId == search.FactionId,
                    BestDiscipline = s.BestDiscipline,
                    ExtraDisciplines = s.ExtraDisciplines != null
                        ? s.ExtraDisciplines.Take(SocialPackets.MaxSeekerExtraDisciplines).ToArray()
                        : Array.Empty<UInt32>()
                })
                .ToList();
            Send(client, SocialPackets.SeekerResults(found));
            Output.WriteDebugLog("[SOCIAL] " + HandleOf(client) + " searched for team members: " + found.Count);
        }

        // ---- chat ---------------------------------------------------------------------------------------------

        /// <summary>Crew (12), faction (13) and team (15) chat go to the other online members. Retail did not echo a
        /// group line back to its sender (the client prints its own line).</summary>
        public static bool TrySendGroupChat(WorldClient sender, byte channel, string text)
        {
            UInt32 charId = sender.playerData.getCharID();
            List<WorldClient> recipients;
            switch (channel)
            {
                case SocialPackets.ChatCrew:
                {
                    UInt32 crewId = CrewIdOf(sender);
                    if (crewId == 0)
                    {
                        Notice(sender, "You are not in a crew.");
                        return true;
                    }

                    recipients = OnlineWhere(c => CrewIdOf(c) == crewId && c != sender);
                    break;
                }

                case SocialPackets.ChatFaction:
                {
                    UInt32 factionId = FactionIdOf(sender);
                    if (factionId == 0)
                    {
                        Notice(sender, "You are not in a faction.");
                        return true;
                    }

                    recipients = OnlineWhere(c => FactionIdOf(c) == factionId && c != sender);
                    break;
                }

                case SocialPackets.ChatFactionBroadcast:
                {
                    UInt32 factionId = FactionIdOf(sender);
                    if (factionId == 0)
                    {
                        Notice(sender, "You are not in a faction.");
                        return true;
                    }

                    Faction faction = Store.dbManager?.WorldDbHandler?.FetchFaction(factionId);
                    if (faction == null || !string.Equals(faction.masterPlayerHandle, HandleOf(sender), StringComparison.OrdinalIgnoreCase))
                    {
                        Notice(sender, "Only the faction leader can send a faction broadcast.");
                        return true;
                    }

                    recipients = OnlineWhere(c => FactionIdOf(c) == factionId && c != sender);
                    break;
                }

                case SocialPackets.ChatTeam:
                {
                    LiveTeam team = Groups.FindTeamOf(charId);
                    if (team == null)
                    {
                        Notice(sender, "You are not on a mission team.");
                        return true;
                    }

                    List<UInt32> ids = team.MemberIds();
                    recipients = OnlineWhere(c => c != sender && ids.Contains(c.playerData.getCharID()));
                    break;
                }

                default:
                    return false;
            }

            recipients.RemoveAll(c => IgnoreFilter.Ignores(c, sender));
            SendToAll(recipients, SocialPackets.ChatMessage(channel, charId, HandleOf(sender), text));
            Output.WriteDebugLog("[SOCIAL] Chat channel 0x" + channel.ToString("x2") + " from " + HandleOf(sender) +
                                 " to " + recipients.Count + " member(s)");
            return true;
        }
    }
}
