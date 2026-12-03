using System;
using hds.shared;

namespace hds{

	public class RpcManager{

        public RpcManager (){

		}
		
        /** 
         * This handles all RPC requests for the client
         */

		public void HandleRpc(int header,ref byte[] rpcData){
            ServerPackets pak = new ServerPackets();
            string handleNote = "Handle RPC Client Request Header " + StringUtils.bytesToString_NS(NumericalUtils.int32ToByteArray(header, 0));
            if (Output.ChatDebugEnabled)
            {
                pak.sendSystemChatMessage(Store.currentClient, handleNote, "BROADCAST");
            }
            else
            {
                Output.WriteDebugLog(handleNote);
            }
            // Chat and the RPCs that cost a database round trip, per connection (MXO_RATE_LIMITS; on in production).
            if (!RpcRateLimits.Admit(Store.currentClient, header)) return;
            var player = Store.currentClient?.playerData;
            if (player?.PendingBackground != null &&
                header != (int)RPCRequestHeader.CLIENT_LONG_STRING_CHUNK &&
                header != (int)RPCRequestHeader.CLIENT_PLAYER_SET_BACKGROUND)
                player.PendingBackground = null;

		    switch (header)
		    {
                case 0x60: ClientActionsHandler.StoredCompile(Store.currentClient, rpcData); break;
                case 0x110: ClientActionsHandler.CloseVendor(Store.currentClient, rpcData); break;
                case 0x11a: ClientActionsHandler.CloseContainer(Store.currentClient, rpcData); break;
                case 0x2a: ClientActionsHandler.Afk(Store.currentClient, rpcData); break;
                case 0x14d: ClientActionsHandler.Echo(Store.currentClient, rpcData); break;
                case 0xc6: ClientActionsHandler.Pill(Store.currentClient, rpcData); break;
                case 0xf6: UtilityAbilities.RequestHackConstruct(Store.currentClient, rpcData); break;
                case 0x117: ClientActionsHandler.CloseCollector(Store.currentClient, rpcData); break;
                case 0x11b: // 81 1b loot one item (ListID, ObjectID, InstanceData); the stock client never sends it
                    if (rpcData.Length >= 12)
                        NpcLoot.TryTakeOne(Store.currentClient, BitConverter.ToUInt32(rpcData, 4), BitConverter.ToUInt32(rpcData, 8));
                    break;
                case 0x141: ClientActionsHandler.CloseElevator(Store.currentClient, rpcData); break;
                case 0x155: ClientActionsHandler.Stuck(Store.currentClient, rpcData, TimeUtils.GetSimTimeSeconds()); break;
                case 0x157: case 0x159: case 0x15b:
                    ClientActionsHandler.Snoop(Store.currentClient, header, rpcData); break;
                case 0x1ae: case 0x1b0: case 0x1b7: case 0x1b2: case 0x1b4: case 0x1b9: case 0x1bb: case 0x1bd:
                    ClientActionsHandler.Support(Store.currentClient, header, rpcData); break;


		        case (int) RPCRequestHeader.CLIENT_SPAWN_READY:
                    if (Store.currentClient.playerData.worldChangePending) break;
		            var spawnHandler = new PlayerHandler();
		            spawnHandler.processSpawn();
		            spawnHandler.processAttributes();
		            spawnHandler.processSocialLists();
		            break;
                case (int)RPCRequestHeader.CLIENT_ENTER_TUTORIAL:
                    TeleportHandler.EnterTutorial(Store.currentClient, rpcData);
                    break;
                case (int)RPCRequestHeader.CLIENT_TUTORIAL_JACK_IN:
                    if (rpcData.Length == 0)
                        TutorialMission.JackIntoRichland(Store.currentClient);
                    break;
			        
		        case (int) RPCRequestHeader.CLIENT_CLOSE_COMBAT:
					#if DEBUG
		            Output.WriteRpcLog("CLOSE COMBAT REQUEST");
					#endif
		            CombatManager.GetHandler(Store.currentClient).ProcessRequestCloseCombat(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_LEAVE_COMBAT:
			        CombatManager.GetHandler(Store.currentClient).ProcessLeaveCloseCombat(ref rpcData,ordinaryRpc:true);
		            break;

		        case (int) RPCRequestHeader.CLIENT_COMBAT_STANCE:
		            CombatManager.GetHandler(Store.currentClient).ProcessCombatStance(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_FREE_FIRE_CHOICE:
		            CombatManager.GetHandler(Store.currentClient).ProcessFreeFireChoice(ref rpcData);
		            break;

                case (int)RPCRequestHeader.CLIENT_COMBAT_SELECTION:
                    CombatSelection.Process(Store.currentClient, rpcData);
                    FreeAttackBootstrap.StyleSelection(Store.currentClient, rpcData);
                    break;
                case (int)RPCRequestHeader.CLIENT_MARTIAL_ART:
                    CombatSelection.ProcessMartialArt(Store.currentClient, rpcData);
                    break;
                case (int)RPCRequestHeader.CLIENT_DISABLE_BUFF:
                    AbilityCancellation.Process(Store.currentClient, rpcData);
                    break;
                case (int)RPCRequestHeader.CLIENT_COMPILE_CODE:
                    new CraftingHandler().HandleCompileRequest(rpcData);
                    break;
                case 0x5c:
                    DataMining.Drop(Store.currentClient, rpcData);
                    break;
                case (int)RPCRequestHeader.CLIENT_INVENTORY_ABILITY:
                    CraftingHandler.ProcessInventoryAbility(Store.currentClient, rpcData);
                    break;

		        case (int) RPCRequestHeader.CLIENT_RANGE_COMBAT:
			        #if DEBUG
		            Output.WriteRpcLog("RANGE COMBAT REQUEST");
					#endif
		            CombatManager.GetHandler(Store.currentClient).ProcessRangeCombatRequest(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_CHAT:
		            new ChatHandler().processChat(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_WHISPER:
			        new ChatHandler().ProcessWhisperPlayer(ref rpcData);
			        break;
		        case (int) RPCRequestHeader.CLIENT_OBJECTINTERACTION_DYNAMIC:
		            new ObjectInteractionHandler().processObjectDynamic(ref rpcData);
		            break;
                case (int)RPCRequestHeader.CLIENT_USE_MISSION_TICKET:
                    MissionTickets.Use(Store.currentClient, rpcData);
                    break;
		        case (int) RPCRequestHeader.CLIENT_OBJECTINTERACTION_STATIC:
		            new ObjectInteractionHandler().processObjectStatic(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_JUMP_START:
		            //ToDo: Split Jump and Hyperjump
			        new AbilityHandler().ProcessJump(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_JUMP_CANCEL:
					// ToDo: 
					new AbilityHandler().processHyperJumpCancel(ref rpcData);
			        break;
		        case (int) RPCRequestHeader.CLIENT_TARGET:
		            new PlayerHandler().ProcessTargetChange(ref rpcData, Store.currentClient);
		            break;
			    case (int) RPCRequestHeader.CLIENT_MISSION_INVITE_PLAYER:
				    new SocialHandler().ProcessMissionTeamInvite(ref rpcData);
				    break;
		        case (int) RPCRequestHeader.CLIENT_MISSION_REQUEST:
		            new MissionHandler().processMissionList(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_MISSION_INFO:
		            new MissionHandler().processLoadMissionInfo(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_MISSION_ACCEPT:
		            new MissionHandler().ProcessMissionaccept(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_ELEVATOR_FLOOR:
		            if (rpcData != null && rpcData.Length >= 2) Elevators.OnFloorChosen(Store.currentClient, (UInt16)(rpcData[0] | (rpcData[1] << 8)));
		            break;
		        case (int) RPCRequestHeader.CLIENT_VIEW_TOGGLED:
		            if (rpcData != null && rpcData.Length >= 2) TutorialMission.Of(Store.currentClient)?.OnViewToggled((UInt16)(rpcData[0] | (rpcData[1] << 8)));
		            break;
		        case (int) RPCRequestHeader.CLIENT_SHORTCUT_ADDED:
		            if (rpcData != null && rpcData.Length >= 12) TutorialMission.Of(Store.currentClient)?.OnShortcutAdded(BitConverter.ToUInt32(rpcData, 0), BitConverter.ToUInt32(rpcData, 8));
		            break;
		        case (int) RPCRequestHeader.CLIENT_MODAL_ANSWER:
		            ClientCallbacks.DispatchModalAnswer(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_MISSION_EVENT:
		            ClientCallbacks.DispatchFxEnded(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_MISSION_ABORT:
		            new MissionHandler().processAbortMission(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_LEAVE_GROUP:
			        new SocialHandler().ProcessLeaveGroup(ref rpcData);
		            break;

		        // Team
		        case (int) RPCRequestHeader.CLIENT_HANDLE_MISSION_INVITE:
		            new SocialHandler().ProcessInviteAnswer(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_TEAM_LOOT_MODE:
			        new SocialHandler().ProcessLootMode(ref rpcData);
			        break;

		        // Faction and Crews
		        case (int) RPCRequestHeader.CLIENT_FACTION_CREW_INVITE_PLAYER:
		            new SocialHandler().ProcessGroupInvite(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_FACTION_INVITE:
			        new FCHandler().ProcessInvitePlayerToNewFaction(ref rpcData);
			        break;
		        case (int) RPCRequestHeader.CLIENT_FACTION_INFO:
		            new FCHandler().ProcessLoadFactionName(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_DEPOSIT_MONEY_FACTION_CREW:
			        new FCHandler().ProcessDepositMoney(ref rpcData);
			        break;
		        case (int) RPCRequestHeader.CLIENT_FACTION_DISBAND_FACTION:
					new SocialHandler().ProcessDisbandGroup(ref rpcData);
					break;
		        case (int) RPCRequestHeader.CLIENT_GROUP_REMOVE_MEMBER:
		            SocialHandler.ProcessRemoveMember(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_GROUP_MAKE_LEADER:
		            SocialHandler.ProcessMakeLeader(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_CREW_FIRST_MATE:
		            SocialHandler.ProcessSetFirstMate(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_FACTION_CHANGE_RANK:
		            SocialHandler.ProcessFactionRank(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_FACTION_REMOVE_CREW:
		            SocialHandler.ProcessFactionRemoveCrew(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_CREW_CREATE:
		            SocialHandler.ProcessCreateCrew(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_TEAM_SEEK:
		            SocialHandler.ProcessSeekTeam(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_TEAM_FIND_SEEKERS:
		            SocialHandler.ProcessFindSeekers(Store.currentClient, rpcData);
		            break;
		        // Abilitys
		        case (int) RPCRequestHeader.CLIENT_UPGRADE_ABILITY_LEVEL:
			        new AbilityHandler().ProcessUpgradeAbility(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_UPGRADE_ATTRIBUTE:
			        new PlayerHandler().ProcessRaiseAttributes(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_ABILITY_APPROVAL:
                    AbilityResurrection.Reply(Store.currentClient, rpcData);
                    break;
                case (int) RPCRequestHeader.CLIENT_ABILITY_HANDLER:
		            new AbilityHandler().ProcessAbility(ref rpcData);
		            break;
		        // 81 7a / 81 7b / 81 7c: simulacrum orders (/ordersimulacra and the Simulacra window)
		        case 0x17a:
		        case 0x17b:
		        case 0x17c:
		            CoderPets.HandleOrderRpc(Store.currentClient, header, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_CHANGE_CT:
			        // ToDo: Implement Change of CT
			        CombatManager.GetHandler(Store.currentClient).ProcessChangeTactic(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_ABILITY_LOADER:
		            new PlayerHandler().ProcessLoadAbility(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_HARDLINE_EXIT_LA_CONFIRM:
		            new TeleportHandler().processHardlineExitConfirm(ref rpcData);
		            break;
			    case (int)RPCRequestHeader.CLIENT_EXIT_GAME_FINISH:
				    new TeleportHandler().processGameFinish(ref rpcData);
				    break;

		        case (int) RPCRequestHeader.CLIENT_DUEL_REQUEST:
		            DuelHandler.ProcessChallenge(Store.currentClient, rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_DUEL_RESPONSE:
		            DuelHandler.ProcessResponse(Store.currentClient, rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_PVP_FLAG:
		            PvpFlag.ProcessToggle(Store.currentClient);
		            break;

		        case (int) RPCRequestHeader.CLIENT_RESPAWN_REQUEST:
		            new TeleportHandler().ProcessRespawnRequest();
		            break;

		        case (int) RPCRequestHeader.CLIENT_LA_SELECT_HARDLINE:
		            new TeleportHandler().ProcessLoadingAreaHardline(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_READY_WORLDCHANGE:
		            new TeleportHandler().processTeleportReset(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_TELEPORT_HL:
		            new TeleportHandler().processHardlineTeleport(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_HARDLINE_STATUS_REQUEST:
		            new TeleportHandler().processHardlineStatusRequest(ref rpcData);
		            break;


		        // Inventory
		        case (int) RPCRequestHeader.CLIENT_ITEM_MOUNT_RSI:
		            new InventoryHandler().processMountItem(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_ITEM_UNMOUNT_RSI:
		            new InventoryHandler().processUnmountItem(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_ITEM_MOVE_SLOT:
		            new InventoryHandler().processItemMove(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_ITEM_GIVE_TO_NPC:
		            ObjectInteractionHandler.ProcessGiveToNpc(Store.currentClient, rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_ITEM_RECYCLE:
		            new InventoryHandler().processItemDelete(ref rpcData);
		            break;

		        // Vendor
		        case (int) RPCRequestHeader.CLIENT_VENDOR_BUY:
		            new VendorHandler().processBuyItem(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_VENDOR_SELL:
		            new VendorHandler().processSellItem(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_COLLECTOR_EXCHANGE:
		            CollectorHandler.Exchange(Store.currentClient, rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_TRADE_REQUEST:
		            new TradeHandler().ProcessRequest(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_TRADE_ACTION:
		            new TradeHandler().ProcessAction(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_ADD_FRIEND:
			        new BuddylistHandler().ProcessAddFriend(ref rpcData);
			        break;
		        case (int) RPCRequestHeader.CLIENT_REMOVE_FRIEND:
			        new BuddylistHandler().ProcessRemoveFriend(ref rpcData);
			        break;
		        case (int) RPCRequestHeader.CLIENT_ADD_IGNORE:
			        IgnoreListHandler.ProcessAdd(Store.currentClient, rpcData);
			        break;
		        case (int) RPCRequestHeader.CLIENT_REMOVE_IGNORE:
			        IgnoreListHandler.ProcessRemove(Store.currentClient, rpcData);
			        break;
		        // MarketPlace
		        case (int) RPCRequestHeader.CLIENT_CONTAINER_PUT:
                    ContainerActions.Process(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_MP_OPEN_WINDOW:
		            new MarketPlaceHandler().ProcessOpen(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_MP_BUY:
		            new MarketPlaceHandler().ProcessBuyItem(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_MP_PLACE_ITEM:
		            new MarketPlaceHandler().ProcessPlaceItem(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_MP_LIST_ITEMS:
		            new MarketPlaceHandler().processMarketplaceList(ref rpcData);
		            break;

		        // Player
				case (int) RPCRequestHeader.CLIENT_PLAYER_GET_DETAILS:
					new PlayerHandler().ProcessPlayerGetDetails(ref rpcData);
					break;
		        case (int) RPCRequestHeader.CLIENT_PLAYER_GET_BACKGROUND:
		            new PlayerHandler().processGetBackgroundRequest(ref rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_PLAYER_SET_BACKGROUND:
		            new PlayerHandler().ProcessSetBackgroundRequest(ref rpcData);
		            break;
		        // Command Helper
		        case (int) RPCRequestHeader.CLIENT_CMD_WHEREAMI:
		            new CommandHandler().processWhereamiCommand(ref rpcData);
		            break;
                case (int)RPCRequestHeader.CLIENT_CMD_WHO:
                    new CommandHandler().processWhoCommand(ref rpcData);
                    break;

                // Emote and Mood Helpers
                case (int) RPCRequestHeader.CLIENT_CHANGE_MOOD:
		            new PlayerHandler().processMood(ref rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_EMOTE:
		            EmoteHandler.ProcessEmote(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_EMOTE_ANSWER:
		            EmoteHandler.ProcessEmoteAnswer(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_STANCE_ENTER:
		            EmoteHandler.ProcessStanceStart(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_STANCE_LEAVE:
		            EmoteHandler.ProcessStanceStop(Store.currentClient, rpcData);
		            break;

		        case (int) RPCRequestHeader.CLIENT_REGION_LOADED:
		            new RegionHandler().ProcessRegionLoaded(ref rpcData);
		            //new PlayerInitHelper().processRegionSettings();
		            break;

		         case (int)RPCRequestHeader.CLIENT_LOOT_ACCEPT:
		             new PlayerHandler().ProcessLootAccepted();
		             break;

		        // Stacks in the bag
		        case (int) RPCRequestHeader.CLIENT_ITEM_SPLIT_STACK:
		            StackHandler.ProcessSplit(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_ITEM_MERGE_STACKS:
		            StackHandler.ProcessMerge(Store.currentClient, rpcData);
		            break;
		        case (int) RPCRequestHeader.CLIENT_ITEM_CENTRAL_STORAGE_MOVE:
		            CentralStorageHandler.ProcessMove(Store.currentClient, rpcData);
		            break;

		        // Subway map
		        case (int) RPCRequestHeader.CLIENT_SUBWAY_MAP_OPEN:
		            SubwayHandler.OnMapOpen(Store.currentClient);
		            break;
		        case (int) RPCRequestHeader.CLIENT_SUBWAY_CANCEL:
		            SubwayHandler.OnCancel(Store.currentClient);
		            break;
		        case (int) RPCRequestHeader.CLIENT_SUBWAY_PICK:
		            SubwayHandler.OnPick(Store.currentClient, rpcData);
		            break;

		        // Login handshake
		        case (int) RPCRequestHeader.CLIENT_LOADING_COMPLETE:
                    AbilityPassives.LoadingComplete(Store.currentClient, rpcData);
                    AbilityGrantRegistration.LoadingComplete(Store.currentClient, rpcData);
                    MissionObjectiveReplay.LoadingComplete(Store.currentClient, rpcData);
                    FreeAttackBootstrap.LoadingComplete(Store.currentClient, rpcData);
                    MailHandler.LoadingComplete(Store.currentClient, rpcData);
		            break; // no standalone reply; refresh registered grants and pending restored objectives
		        case (int) RPCRequestHeader.CLIENT_FEATURES_REQUEST:
                    if (Store.currentClient?.playerData == null) break;
                    Store.currentClient.messageQueue.addRpcMessage(ServerPackets.BuildFeatureList());
                    Store.currentClient.FlushQueue();
                    break;

		        // Stock narrow single-string transfers precede the background envelope.
		        case (int) RPCRequestHeader.CLIENT_LONG_STRING_HEADER:
                    player.PendingBackground = BackgroundChunkUpload.Start(rpcData, player.worldGeneration);
                    if (player.PendingBackground == null)
                        MailHandler.Handle(Store.currentClient, header, rpcData);
                    break;
		        case (int) RPCRequestHeader.CLIENT_LONG_STRING_CHUNK:
                    if (player.PendingBackground is { } upload)
                        upload.Append(rpcData, player.worldGeneration);
                    else
                        MailHandler.Handle(Store.currentClient, header, rpcData);
                    break;

		        // Email
		        case (int) RPCRequestHeader.CLIENT_MAIL_SEND:
		        case (int) RPCRequestHeader.CLIENT_MAIL_GET_HEADERS:
		        case (int) RPCRequestHeader.CLIENT_MAIL_READ:
		        case (int) RPCRequestHeader.CLIENT_MAIL_SET_STATUS:
		        case (int) RPCRequestHeader.CLIENT_MAIL_CHANGE_ALL_STATUS:
		        case (int) RPCRequestHeader.CLIENT_MAIL_CLASSIFY:
		        case (int) RPCRequestHeader.CLIENT_MAIL_DELETE_OLDER:
		        case (int) RPCRequestHeader.CLIENT_MAIL_TAKE_ATTACHMENTS:
		        case (int) RPCRequestHeader.CLIENT_MAIL_DELETE:
		            MailHandler.Handle(Store.currentClient, header, rpcData);
		            break;

		        // Chat rooms (/roomcreate .. /roomfind)
		        case ChatRoomHandler.Create:
		        case ChatRoomHandler.Enter:
		        case ChatRoomHandler.Allow:
		        case ChatRoomHandler.Leave:
		        case ChatRoomHandler.Destroy:
		        case ChatRoomHandler.Invite:
		        case ChatRoomHandler.Uninvite:
		        case ChatRoomHandler.Kick:
		        case ChatRoomHandler.Ban:
		        case ChatRoomHandler.Unban:
		        case ChatRoomHandler.AddModerator:
		        case ChatRoomHandler.RemoveModerator:
		        case ChatRoomHandler.SetOwner:
		        case ChatRoomHandler.GiveVoice:
		        case ChatRoomHandler.RemoveVoice:
		        case ChatRoomHandler.Find:
		            ChatRoomHandler.Handle(Store.currentClient, header, rpcData);
		            break;


		        default:
		            //PASS :D
		            byte[] headers = NumericalUtils.int32ToByteArray(header, 1);

			        #if DEBUG
		            string message = "RPCMAIN : Unknown Header " + 
		                             StringUtils.bytesToString_NS(new byte[] {headers[0], headers[1]}) + " \n Content:\n " +
		                             StringUtils.bytesToString_NS(rpcData);
		            Output.WriteRpcLog(message);
					#endif

		            break;

		    }
		}
	}
}

