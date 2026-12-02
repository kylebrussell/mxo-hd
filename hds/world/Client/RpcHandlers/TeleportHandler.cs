using System;
using System.Collections.Generic;
using hds.shared;

namespace hds
{
    class TeleportHandler
    {
        /// <summary>
        /// 6c &lt;district u32&gt; &lt;u32&gt;: the client asks which hardlines of a district it can use, for the
        /// hardline map. Retail answered with the hardlines the character had uploaded (lists of 1 to 52 for
        /// Richland across the captures; a fresh tutorial character had 1). With HardlineUploadRequired off (the
        /// default) every hardline of the district is listed.
        /// </summary>
        public void processHardlineStatusRequest(ref byte[] packet)
        {
            if (packet.Length < 8 || !HardlineRegistration.TryMap(BitConverter.ToUInt32(packet,0),out UInt16 district)) return;
            List<UInt16> hardlines = HardlineRegistration.Known(Store.currentClient.playerData.getCharID(),district);
            Output.WriteDebugLog("[HARDLINE] Status for district " + district + ": " + hardlines.Count + " hardlines");
            new ServerPackets().SendHardlineStatus(Store.currentClient, (ushort)BitConverter.ToUInt32(packet,0), hardlines);
        }

        /// <summary>
        /// Puts the player at a hardline: the client's own network (HardlineNetwork) for the three cities, data_hardlines
        /// for the rest (the constructs).
        /// </summary>
        public static void MoveToHardline(WorldClient client, UInt16 district, UInt16 hardline)
        {
            if (!HardlineNetwork.MoveTo(client, district, hardline))
            {
                Store.dbManager.WorldDbHandler.updateLocationByHL(district, hardline);
            }
        }

        /// <summary>The hardline whose booth is nearest to (x, z): from the network in the cities, else data_hardlines.</summary>
        public static UInt16 NearestHardline(UInt16 district, double x, double z)
        {
            return HardlineNetwork.Covers(district)
                ? HardlineNetwork.Nearest(district, x, z)
                : Store.dbManager.WorldDbHandler.GetNearestHardline(district, x, z);
        }

        public void processTeleportReset(ref byte[] packet)
        {
            Store.currentClient.playerData.setRPCShutDown(true);

            // We want to reset
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16) RPCResponseHeaders.SERVER_LOAD_WORLD, 0);
            Store.currentClient.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
        }

        /// <summary>
        /// 81 8e &lt;source hardline u32&gt; &lt;source district u32&gt; &lt;target hardline u32&gt; &lt;target district u32&gt;.
        /// Retail answered with 81 07; after the client's 81 08 reset it loaded the target district (06) and
        /// spawned the player at the hardline, across districts too (actions_combat: Richland → Downtown →
        /// International).
        /// </summary>
        internal static bool CanStartHardlineTeleport(WorldClient client)
        {
            if (client == null || client.playerData == null)
                return false;
            var data = client.playerData;
            if (!data.getOnWorld() || data.DistrictIsLA() || data.isDead || data.duelDeath ||
                data.worldChangePending || data.waitForRPCShutDown)
                return false;
            return !CombatManager.GetHandler(client).isCombatRunning;
        }

        public void processHardlineTeleport(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (packet == null || packet.Length < 16 || !CanStartHardlineTeleport(client))
            {
                Output.WriteDebugLog("[HARDLINE] Teleport request ignored (invalid state or too short)");
                return;
            }

            uint sourceId=BitConverter.ToUInt32(packet,0), destinationId=BitConverter.ToUInt32(packet,8);
            if(sourceId==0 || sourceId>ushort.MaxValue ||
                !HardlineRegistration.TryMap(BitConverter.ToUInt32(packet,4),out ushort sourceDIS) ||
                sourceDIS!=client.playerData.getDistrictId() ||
                HardlineNetwork.Get(sourceDIS,(ushort)sourceId)==null ||
                !HardlineRegistration.Destination(client.playerData.getCharID(),BitConverter.ToUInt32(packet,12),destinationId,out ushort destDIS))return;
            ushort sourceHL=(ushort)sourceId,destHL=(ushort)destinationId;

            CancelEmergencyJackout(client, notify: false);
            TradeHandler.Abort(client, "Trade cancelled: your partner left the district.", "Trade cancelled: you left the district.", TradePackets.StatusCancelled);
            DuelHandler.OnUnavailable(client);
            SubwayHandler.OnDisconnect(client);
            VendorHandler.ClearSession(client);
            client.playerData.elevatorPanel = null;
            EmoteHandler.ClearEmoteStance(client);
            CraftingSession.End(client);
            client.playerData.setOnWorld(false);
            MissionPersistence.Save(client);
            client.playerData.worldChangePending = true;

            MoveToHardline(client, destDIS, destHL);
            Store.dbManager.WorldDbHandler.updateSourceHlForObjectTracking(sourceDIS, sourceHL,
                client.playerData.lastClickedObjectId);

            Output.WriteDebugLog("[HARDLINE] Teleport from HL " + sourceHL + " (DIS " + sourceDIS +
                ") to HL " + destHL + " (DIS " + destDIS + ")");

            // Tell client we want to unload the World
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16) RPCResponseHeaders.SERVER_LOAD_RPC_RESET, 0);
            client.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
            client.FlushQueue();
        }

        public void processHardlineExitConfirm(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (client == null || packet == null || packet.Length < 1)
                return;

            ServerPackets packets = new ServerPackets();
            switch (packet[0])
            {
                case 0x00:
                    // Jack out at a hardline (after the 80 fb ... 00 prompt): retail sent 80 fd 00 00 00 00 00 00
                    // 0-1 s later in all 13 captured hardline jack-outs, no 30 s wait; the client then quits
                    // with 80 fe 00.
                    CancelEmergencyJackout(client, notify: false);
                    TradeHandler.Abort(client, "Trade cancelled: your partner is gone.", "Trade cancelled: you left the district.", TradePackets.StatusCancelled);
                    CraftingSession.End(client);
                    VendorHandler.ClearSession(client);
                    client.playerData.activeCollector = null;
                    client.playerData.elevatorPanel = null;
                    Output.WriteDebugLog("[HARDLINE] Jack out at a hardline");
                    packets.sendExitGame(client);
                    break;

                case 0x01:
                    // "Exit to Loading Area": retail answered 80 fd ... 01 00, the client confirmed with 80 fe 01
                    // and only then was the Loading Area loaded (see processGameFinish).
                    CancelEmergencyJackout(client, notify: false);
                    TradeHandler.Abort(client, "Trade cancelled: your partner left the district.", "Trade cancelled: you left the district.", TradePackets.StatusCancelled);
                    CraftingSession.End(client);
                    VendorHandler.ClearSession(client);
                    client.playerData.activeCollector = null;
                    client.playerData.elevatorPanel = null;
                    Output.WriteDebugLog("[LA] Exit to the Loading Area requested at a hardline");
                    client.messageQueue.addRpcMessage(ServerPackets.BuildJackoutToLoadingArea());
                    client.FlushQueue();
                    break;

                case 0x02:
                    StartEmergencyJackout(client);
                    break;
            }
        }

        /// <summary>
        /// Starts a 30 s emergency jack-out after tearing down any open trade, emote stance, crafting, vendor,
        /// collector, or elevator session. Returns false when the player cannot start emergency jack-out.
        /// </summary>
        internal static bool StartEmergencyJackout(WorldClient client)
        {
            if (client?.playerData == null || !client.Alive ||
                !client.playerData.getOnWorld() || client.playerData.DistrictIsLA() ||
                client.playerData.isDead || client.playerData.duelDeath ||
                client.playerData.worldChangePending || client.playerData.waitForRPCShutDown ||
                client.playerData.isJackoutInProgress)
            {
                return false;
            }

            TradeHandler.Abort(client, "Trade cancelled: your partner is jacking out.",
                "Trade cancelled: you are jacking out.", TradePackets.StatusCancelled);
            CraftingSession.End(client);
            EmoteHandler.ClearEmoteStance(client, playAnimation: true);
            VendorHandler.ClearSession(client);
            client.playerData.activeCollector = null;
            client.playerData.elevatorPanel = null;

            client.playerData.jackoutStartTime = TimeUtils.getUnixTimeUint32();
            new ServerPackets().sendJackoutEffect(client);
            return true;
        }

        /// <summary>
        /// Cancels an in-progress 30 s emergency jack-out. When <paramref name="notify"/> is true, sends the
        /// retail own-view clear (<c>AbandonedState = 0</c>) and localized cancellation notice (<c>0x2e000025</c>).
        /// </summary>
        public static bool CancelEmergencyJackout(WorldClient client, bool notify = true)
        {
            if (client == null || client.playerData == null || !client.playerData.isJackoutInProgress)
                return false;

            client.playerData.isJackoutInProgress = false;
            client.playerData.jackoutStartTime = 0;

            if (notify && !client.IsBot && client.Alive && client.playerData.getOnWorld())
            {
                client.messageQueue.addObjectMessage(ServerPackets.BuildJackoutCancelSelf(), false);
                client.messageQueue.addRpcMessage(ServerPackets.BuildChatStringId(ServerPackets.JackoutCancelledStringId));
                client.FlushQueue();
            }
            return true;
        }

        /// <summary>Seconds between the jack-out request (80 fc 02) and the server's 80 fd finish in retail.</summary>
        public const uint JackoutSeconds = 30;

        public static bool JackoutFinished(uint startTime, uint now)
        {
            return now >= startTime && now - startTime >= JackoutSeconds;
        }

        public void processHardlineExitRequest()
        {
            StartEmergencyJackout(Store.currentClient);
        }

        /// <summary>
        /// The player used a hardline booth (80 c7 on its view, or 80 c8 on the static object): 03 jack out,
        /// 04 upload, 05 exit to the Loading Area. See HardlineBooths for the retail exchanges.
        /// </summary>
        internal static string GetBoothActionRefusal(WorldClient client, byte action, StaticWorldObject booth, out bool ignoreSilently)
        {
            ignoreSilently = false;
            if (client?.playerData == null || booth == null ||
                !client.playerData.getOnWorld() || client.playerData.DistrictIsLA() ||
                client.playerData.worldChangePending || client.playerData.waitForRPCShutDown)
            {
                ignoreSilently = true;
                return null;
            }
            if (client.playerData.isDead || client.playerData.duelDeath)
            {
                return "You cannot use a hardline while incapacitated.";
            }
            if (CombatManager.GetHandler(client).isCombatRunning)
            {
                return "You cannot use a hardline while in combat.";
            }
            if (action == HardlineBooths.ActionUpload && TradeHandler.HasActiveSession(client))
            {
                return "You cannot upload code while trading.";
            }
            return null;
        }

        public static void ProcessBoothAction(WorldClient client, byte action, StaticWorldObject booth)
        {
            string refusal = GetBoothActionRefusal(client, action, booth, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return;
            }
            if (refusal != null)
            {
                new ServerPackets().sendSystemChatMessage(client, refusal, "BROADCAST");
                if (action == HardlineBooths.ActionUpload)
                {
                    client.messageQueue.addRpcMessage(CentralStorage.BuildUploadResult(0, false, CentralStorage.InvalidTransaction));
                }
                client.FlushQueue();
                return;
            }

            CancelEmergencyJackout(client, notify: true);
            UInt16 district = (UInt16)client.playerData.getDistrictId();
            UInt16 hardline = NearestHardline(district, booth.pos_x, booth.pos_z);
            Output.WriteDebugLog("[HARDLINE] Booth " + booth.mxoStaticId + " action " + action + " -> hardline " + hardline +
                                 " in district " + district);
            if (action == HardlineBooths.ActionSynchronize)
            {
                byte[] discovered = HardlineBooths.BuildSynchronized(district, hardline);
                if (discovered == null)
                {
                    Output.WriteDebugLog("[HARDLINE] Synchronize refused: no registered source hardline");
                    return;
                }
                // serverrules.HardlineSync/10040: add discovery and break shadow. An already-known
                // row still receives the incremental reply, so retries repair stale client state.
                bool isNew = Store.dbManager.WorldDbHandler.AddUploadedHardline(client.playerData.getCharID(), district, hardline);
                Stealth.BreakForAction(client, "synchronized hardline");
                client.messageQueue.addRpcMessage(discovered);
                if (isNew)
                {
                    // Retail: a new discovery's 80 fa was followed by 80 e6/80 e5 with reason 0x1b (HardlineDiscovery)
                    UInt32 experience = HardlineDiscovery.For(district, hardline, client.playerInstance.Level.getValue()[0]);
                    Output.WriteDebugLog("[HARDLINE] Discovered " + district + "/" + hardline + ": " + experience + " experience");
                    PlayerRewards.GrantExperience(client, experience, HardlineDiscovery.ExpGainHardline);
                }
                client.FlushQueue();
                return;
            }
            MissionRuntime.OnHardline(client, action == HardlineBooths.ActionUpload);

            switch (action)
            {
                case HardlineBooths.ActionJackOut:
                    client.messageQueue.addRpcMessage(HardlineBooths.BuildExitPrompt(hardline, false));
                    break;

                case HardlineBooths.ActionExitToLoadingArea:
                    client.messageQueue.addRpcMessage(HardlineBooths.BuildExitPrompt(hardline, true));
                    break;

                case HardlineBooths.ActionUpload:
                    if (hardline != 0 &&
                        Store.dbManager.WorldDbHandler.AddUploadedHardline(client.playerData.getCharID(), district, hardline))
                    {
                        Output.WriteDebugLog("[HARDLINE] Uploaded hardline " + hardline + " in district " + district);
                    }
                    // Upload also moves the bag's Code Bits and fragments into code storage; its records go before the 81 18
                    CodeStorageHandler.QueueUpload(client, reportHardlineStatus: true);
                    break;

                case 0x07: // Hack Construct (rule 10024 HardlineHackConstruct)
                    UtilityAbilities.HackConstruct(client);
                    break;

                default:
                    Output.WriteDebugLog("[HARDLINE] Unknown booth action " + action);
                    return;
            }

            client.FlushQueue();
        }

        /// <summary>
        /// 80 fe &lt;mode&gt;: 01 goes to the Loading Area (after Reconstruct, or after "Exit to Loading Area" at a
        /// hardline), 00 quits.
        /// </summary>
        public void processGameFinish(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (packet.Length > 0 && packet[0] == 0x01)
            {
                if (client.playerData.DistrictIsLA())
                {
                    Output.WriteDebugLog("[LA] 80 fe 01 while already in the Loading Area ignored");
                    return;
                }

                GoToLoadingArea(client);
                return;
            }

            TradeHandler.Abort(client, "Trade cancelled: your partner is gone.", "Trade cancelled: you left the district.", TradePackets.StatusCancelled);
            AbilityAuras.Clear(client, announce: false);
            AbilityBuffs.CancelDrains(client); // 80fe00: quit confirmed.
            SaveOnQuit(client);
            Store.dbManager.WorldDbHandler.SetOnlineStatus(client.playerData.getCharID(), 0);
            ServerPackets packets = new ServerPackets();
            packets.sendExitGame(client);
            client.FlushQueue(force: true);
            ReleaseAfterQuit(client);
        }

        /// <summary>
        /// A confirmed quit ends the world session now instead of after 30 s of UDP silence: the client is stopped, and
        /// the view thread's next pass (about 0.5 s) runs the ordinary reap: trade/combat/mission cleanup, offline status,
        /// the margin in-use entry and the views on other players. Real disconnects still take the idle timeout.
        /// </summary>
        internal static void ReleaseAfterQuit(WorldClient client)
        {
            Output.WriteDebugLog("[SESSION] 80 fe 00 quit: releasing character " + client.playerData.getCharID() + " now");
            client.Alive = false;
        }

        internal static bool ShouldSaveOnQuit(WorldClient client) =>
            client != null && !client.IsBot && client.playerInstance != null &&
            client.playerData != null && client.playerData.getOnWorld() &&
            !client.playerData.worldChangePending && client.playerData.getCharID() != 0;

        /// <summary>
        /// Persist the player's latest position/RSI before immediate quit release (6ea9f0b05 / #1465), since
        /// ReleaseAfterQuit stops the client before the 20 s TimersThread autosave can flush recent movement.
        /// </summary>
        internal static void SaveOnQuit(WorldClient client, Action<WorldClient> save = null)
        {
            if (!ShouldSaveOnQuit(client)) return;
            try
            {
                if (save != null) save(client);
                else Store.dbManager?.WorldDbHandler?.SavePlayer(client);
                client.playerData.lastSaveTime = TimeUtils.getUnixTimeUint32();
            }
            catch (Exception ex)
            {
                Output.WriteLine("[SESSION] Quit save failed for charId " + client.playerData.getCharID() + ": " + ex.Message);
            }
        }

        /// <summary>
        /// 81 4c from a dead player. Retail (three deaths in the afterwhoruneo/morpheuzzz captures) healed the
        /// player in place and answered 80 fd 00 00 00 00 01 01; the client then confirms with 80 fe 01.
        /// </summary>
        public void ProcessRespawnRequest()
        {
            WorldClient client = Store.currentClient;
            // A duel's loser isn't dead: the same request stands them up where they are
            if (DuelHandler.StandUp(client))
            {
                return;
            }
            UInt16 maxHealth;
            lock (client.playerData.lifeSync)
            {
                if (!client.playerData.isDead)
                {
                    Output.WriteDebugLog("[DEATH] Respawn request from a living player ignored");
                    return;
                }
                maxHealth = NumericalUtils.ByteArrayToUint16(client.playerInstance.MaxHealth.getValue(), 1);
                client.playerInstance.Health.setValue(maxHealth);
                client.playerData.lifeGeneration++;
                client.playerData.respawnPending = true;
            }
            // The heal below clears every ConditionStateFlags bit, the PvP flag with it, as retail's did after a PvP
            // death; a PvP server flags the player again when they next fight (PvpFlag.OnFightStarts)
            PvpFlag.ClearForRespawn(client);

            client.messageQueue.addObjectMessage(ServerPackets.BuildSelfRespawnHeal(maxHealth), false);
            // The Character Summary reads the active hardline when the Loading Area opens.
            // Reconstruct has no booth interaction to select it, so select the known fallback first.
            ushort district = (ushort)client.playerData.getDistrictId();
            if (HardlineNetwork.Covers(district))
            {
                ushort hardline = NearestHardlineAtPlayer(client, district);
                if (HardlineRegistration.Known(client.playerData.getCharID(), district).Contains(hardline))
                {
                    var selected = HardlineBooths.BuildSynchronized(district, hardline);
                    if (selected != null) client.messageQueue.addRpcMessage(selected);
                }
            }
            client.messageQueue.addRpcMessage(ServerPackets.BuildRespawnToLoadingArea());
            client.FlushQueue();
            Output.WriteDebugLog("[DEATH] Respawn: healed to " + maxHealth + ", sending the player to the Loading Area");
        }

        /// <summary>
        /// Stores the hardline nearest to the player's current spot as their saved location. The Loading Area
        /// itself can't be saved (see SavePlayer), so this is where a player who disconnects in the LA comes back.
        /// </summary>
        private static void SaveNearestHardlineAsLocation(WorldClient client)
        {
            UInt16 district = (UInt16)client.playerData.getDistrictId();
            UInt16 hardline = NearestHardlineAtPlayer(client, district);
            Output.WriteDebugLog("[LA] Fallback location: hardline " + hardline + " in district " + district);

            if (hardline != 0)
            {
                MoveToHardline(client, district, hardline);
            }
        }

        private static ushort NearestHardlineAtPlayer(WorldClient client, ushort district)
        {
            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref x, ref y, ref z);
            return NearestHardline(district, x, z);
        }

        /// <summary>
        /// Moves the player into the Loading Area as retail did after Reconstruct or "Exit to Loading Area": 81 07,
        /// the client resets (81 08), then 81 09 + 06 la.metr (sendWorldCMD). The client then sends 05 and 6c
        /// &lt;district&gt;, gets no character spawn (PlayerHandler.processSpawn) and shows the hardline picker; the
        /// pick comes back as 80 ff (crashover2k died_in_pvp packets 1325-1384, exit_to_loadingarea 16-69).
        /// </summary>
        public static void GoToLoadingArea(WorldClient client)
        {
            CancelEmergencyJackout(client, notify: false);
            TradeHandler.Abort(client, "Trade cancelled: your partner left the district.", "Trade cancelled: you left the district.", TradePackets.StatusCancelled);
            DuelHandler.OnUnavailable(client);
            SubwayHandler.OnDisconnect(client);
            VendorHandler.ClearSession(client);
            client.playerData.elevatorPanel = null;
            SaveNearestHardlineAsLocation(client);
            EmoteHandler.ClearEmoteStance(client);
            CraftingSession.End(client);
            client.playerData.setOnWorld(false);
            MissionPersistence.Save(client);
            client.playerData.worldChangePending = true;

            client.playerData.respawnPending = false;
            client.playerData.isDead = false;
            client.playerInstance.IsDead.setValue(false);
            client.playerData.setDistrictId((uint)MxOLocations.LA);
            client.playerData.setDistrict("la");

            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_LOAD_RPC_RESET, 0);
            client.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
            client.FlushQueue();
            Output.WriteDebugLog("[LA] Loading the Loading Area");
        }

        /// <summary>81 00 selects a tutorial in the LA picker. client.dll62171620..61755 uses it for800..899;
        /// normal selections use80ff. Retail answers8107, then loads tutorial_v2 on a private construct.</summary>
        public static void EnterTutorial(WorldClient client, byte[] payload)
        {
            if (payload.Length != 0 || !client.playerData.DistrictIsLA() || client.playerData.worldChangePending) return;
            CraftingSession.End(client);
            client.playerData.setOnWorld(false);
            MissionPersistence.Save(client);
            client.playerData.worldChangePending = true;
            client.playerData.tutorialConstructId = 800; // fixed local instance; retail allocated800..899
            client.playerData.setDistrictId((uint)MxOLocations.TUTORIAL);
            client.playerData.setDistrict("tutorial");
            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(7600,3995,-16150));
            Store.dbManager.WorldDbHandler.SavePlayer(client);
            client.messageQueue.addRpcMessage(new byte[] { 0x81,0x07 });
            client.FlushQueue();
            Output.WriteDebugLog("[LA] Tutorial selection: loading tutorial_v2, construct800");
        }

        /// <summary>80 ff &lt;district u32&gt; &lt;hardline u32&gt;: the player picked a hardline in the Loading Area.</summary>
        public void ProcessLoadingAreaHardline(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (client == null || packet == null || packet.Length < 8 ||
                !client.playerData.DistrictIsLA() || client.playerData.worldChangePending ||
                client.playerData.waitForRPCShutDown)
            {
                Output.WriteDebugLog("[LA] 80 ff ignored (not in the Loading Area or too short)");
                return;
            }

            if (!HardlineRegistration.Destination(client.playerData.getCharID(),BitConverter.ToUInt32(packet,0),BitConverter.ToUInt32(packet,4),out ushort district))return;
            ushort hardline=(ushort)BitConverter.ToUInt32(packet,4);
            Output.WriteDebugLog("[LA] Leaving the Loading Area for district " + district + " hardline " + hardline);

            client.playerData.worldChangePending = true;
            MoveToHardline(client, district, hardline);
            if (client.playerData.DistrictIsLA())
            {
                // Unknown hardline: updateLocationByHL found no row. Go back to the saved location instead of
                // reloading the Loading Area forever.
                Output.WriteDebugLog("[LA] Unknown hardline " + hardline + " in district " + district + ", using the saved location");
                Store.dbManager.WorldDbHandler.SetPlayerValues();
            }

            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_LOAD_RPC_RESET, 0);
            client.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
            client.FlushQueue();
        }
    }
}
