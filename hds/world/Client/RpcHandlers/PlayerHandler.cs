using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Data.Common;
using System.Linq;
using System.Drawing.Printing;
using System.Text;

using hds.shared;
using hds.world.Structures;

namespace hds
{
    class PlayerHandler
    {

        // Important: We musts load this after the setup state is set to 0x0f (so before that it wouldnt work properly)
        public void processAttributes()
        {
            ServerPackets server = new ServerPackets();
            server.sendPlayerAttributes(Store.currentClient);
            //Store.currentClient.playerData.setPss(0x7f);
        }

        // Send initial ignore and buddy lists once on first CLIENT_SPAWN_READY (not again on district/LA transitions).
        // Ignore list goes first: client.dll's On80d7 (0x62255a45) and On80de/On80df (0x622565cb) check ignoreMap to
        // keep ignored buddies out of Online/Offline rows and suppress buddy online notices.
        public void processSocialLists()
        {
            SendInitialSocialLists(Store.currentClient);
        }

        internal static void SendInitialSocialLists(WorldClient client)
        {
            if (client == null) return;
            IgnoreListHandler.SendList(client);
            new ServerPackets().SendPlayerFriendList(client);
        }

        public void processMood(ref byte[] packet)
        {
            ApplyMood(Store.currentClient, packet);
        }

        internal static bool ApplyMood(WorldClient client, byte[] packet)
        {
            if (client?.playerData == null || client.playerInstance == null ||
                packet == null || packet.Length != 1 ||
                !client.playerData.getOnWorld() || client.playerData.DistrictIsLA())
            {
                return false;
            }

            byte moodByte = packet[0];
            client.playerInstance.Demeanor.setValue(moodByte);
            ServerPackets server = new ServerPackets();
            server.sendMoodChange(client, moodByte);
            PvpFlag.ToWatchers(client, ServerPackets.BuildMoodOtherUpdate(moodByte));
            return true;
        }

        public void processEmote(ref byte[] packet)
        {
            byte[] emoteBytes = new byte[4];
            emoteBytes[0] = packet[0];
            emoteBytes[1] = packet[1];
            emoteBytes[2] = packet[2];
            emoteBytes[3] = packet[3];

            byte emoteByte = packet[0];
            UInt32 emoteKey = NumericalUtils.ByteArrayToUint32(emoteBytes, 0);
            
            ServerPackets server = new ServerPackets();
            server.sendEmotePerform(Store.currentClient, emoteKey);
        }

        public void processSpawn()
        {
            if (Store.currentClient.playerData.worldChangePending) return;

            // Always spawn. District 0 is the Tutorial (MxOLocations.TUTORIAL), a real world the client has
            // already loaded via sendWorldCMD; the old "districtId > 0" check skipped the self-spawn there and
            // left tutorial characters at "Negotiating with Servers..." for good.
            uint districtId = Store.currentClient.playerData.getDistrictId();

            // In the Loading Area the client sends the same 05 but retail never spawned a character there: after
            // 81 09 + 06 la.metr it received settings and hardline status (6d) and showed the hardline
            // picker (crashover2k exit_to_loadingarea, died_in_pvp). A self-spawn puts the client in world mode,
            // standing on the LA rooftop with no picker.
            if (Store.currentClient.playerData.DistrictIsLA())
            {
                if (TutorialMission.JackIntoRichland(Store.currentClient))
                {
                    return;
                }

                Output.WriteDebugLog("[LA] Spawn ready in the Loading Area: no self-spawn, waiting for a hardline pick");
                return;
            }

            if (!AbilityPassives.BeginWorldPresentation(Store.currentClient) && Store.currentClient.playerData.getOnWorld()) return;

            // The weapon in the weapon slot is the one in hand (EquippedItemID); nothing set it before, so a
            // player who logged out holding a weapon came back empty-handed.
            UInt32 weapon = Store.dbManager.WorldDbHandler.GetItemGOIDAtInventorySlot(InventoryHandler.WeaponSlot);
            Store.currentClient.playerInstance.EquippedItemID.setValue(weapon);

            PvpFlag.OnEnterWorld(Store.currentClient);
            Store.currentClient.playerData.deathPenaltyRecord = 0; // the new world discarded the old modifier records
            DeathPenalty.OnEnter(Store.currentClient);
            AbilityPassives.Load(Store.currentClient, newWorld: true);

            // REFACTOR!!!!
            byte[] rsiObject = new BootingHelperRsi().generateSelfSpawnPacket(Store.currentClient);
            //Store.world.sendViewPacketToAllPlayers(new BootingHelperRsi().generatePlayerSpawnPacket(Store.currentClient), Store.currentClient.playerData.getCharID(), NumericalUtils.ByteArrayToUint16(Store.currentClient.playerInstance.getGoid(), 1), Store.currentClient.playerData.getEntityId());

            int spawnWorld = Store.currentClient.playerData.worldGeneration;
            long spawnEpoch = Store.currentClient.TransportFence.Capture();
            SequencedMessage selfSpawn = Store.currentClient.messageQueue.AddReliableObject(rsiObject, spawnWorld, spawnEpoch);
            // The hardline can be in a patrol's path. Let the player regain
            // control before nearby NPCs try to start a fight.
            MobAggro.DeferRetry(Store.currentClient, TimeUtils.GetSimTimeSeconds());
            Store.currentClient.playerData.setOnWorld(true);
            MissionPersistence.WorldEntry(Store.currentClient);
            DatamineTapEffects.OnWorldEntry(Store.currentClient);
            if (DeathPresentation.IsCorpse(Store.currentClient)) DeathPresentation.Corpse(Store.currentClient);
            AbilityPassives.Refresh(Store.currentClient);
            AbilityBuffs.PresentCurrentMovementScale(Store.currentClient);
            if (DeathPenalty.Current(Store.currentClient) < 1) DeathPenalty.Send(Store.currentClient);
            if (Store.currentClient.playerData.pvpFlag)
            {
                // Retail's PvP server sent the flag on the own view right after the spawn (some_pvp capture)
                Store.currentClient.messageQueue.AddReliableObject(
                    PvpFlag.BuildSelfFlags(PvpFlag.FlagsOf(Store.currentClient)), spawnWorld, spawnEpoch, selfSpawn);
            }

            // Where the player stands on the client's nav mesh, as retail's record names it: without it the client has no
            // nav location until the first teleport (it lets the player through walls, and elevator panels close at once)
            double sx = 0, sy = 0, sz = 0;
            NumericalUtils.LtVector3dToDoubles(Store.currentClient.playerInstance.Position.getValue(), ref sx, ref sy, ref sz);
            if (PacketsUtils.PlaceNear((UInt16)districtId, sx, sy, sz, out NavLocation place))
            {
                MissionProxyIntroduction.Arrival(Store.currentClient,sx,sy,sz,selfSpawn);
                Output.WriteDebugLog("[SPAWN] On the nav mesh: sector " + place.sector + ", region " + place.region + ", polygon " + place.polygon);
            }
            if (districtId == (uint)MxOLocations.TUTORIAL)
            {
                TutorialMission.Begin(Store.currentClient);
            }

            Output.WriteLine("[SPAWN] Queued self-spawn for charId " + Store.currentClient.playerData.getCharID() +
                             " (" + rsiObject.Length + " bytes, districtId " + districtId + ")");


        }

        public void processPlayerSetup()
        {
            // REFACTOR: Move to PlayerHandler and PlayerPackets (and location header to Server Packets)	

            ServerPackets packets = new ServerPackets();

            packets.sendWorldCMD(Store.currentClient, Store.currentClient.playerData.getDistrictId(), Store.worldConfig.weather);
            //packets.sendWorldCMD(Store.currentClient, Store.currentClient.playerData.getDistrictId(),"Massive");
            //packets.sendWorldCMD(Store.currentClient, Store.currentClient.playerData.getDistrictId(),"WinterSky3"); // Winter is coming to MxO
            // packets.SendServerSettingString(Store.currentClient,"WR_RezEvents","bluesky2");

            // This is more a test
            packets.SendWorldSetup(Store.currentClient);

            packets.sendEXPCurrent(Store.currentClient, (UInt32)Store.currentClient.playerData.getExperience());
            packets.SendInfoCurrent(Store.currentClient, (UInt32)Store.currentClient.playerData.getInfo());
            SendCharacterSetup(packets, Store.currentClient);
        }

        private static void SendCharacterSetup(ServerPackets packets, WorldClient client)
        {
            /*
            long exp = client.playerData.getExperience();
            long cash = client.playerData.getInfo();
            string expStr = "80e1" + StringUtils.bytesToString_NS(NumericalUtils.uint32ToByteArray((UInt32)exp, 1)) + "00000000";
            string cashStr = "80df" + StringUtils.bytesToString_NS(NumericalUtils.uint32ToByteArray((UInt32)cash, 1)) + "00000000";
            */

            UInt32 charId = client.playerData.getCharID();
            lock (client.playerData.attributeSync)
            {
                var attributes = Store.dbManager.WorldDbHandler.GetCharacterAttributes(charId);
                System.Threading.Volatile.Write(ref client.playerData.attributeBases, attributes);
                foreach (byte attribute in CharacterAttributes.All)
                    packets.sendAttribute(client, AbilityStats.CharacterBase(client, attribute), attribute);
            }

            // Retail loaded Awakened's hidden Self Defense at its level with the attributes (80 b2 11 00 05 00 08 02).
            var abilities = Store.dbManager.MarginDbHandler.LoadAbilities((int)charId);
            UInt16 awakened = abilities.Where(row => AbilityMemory.IsAbility(unchecked((UInt32)row.getAbilityID())) &&
                    AbilityCatalog.IdOf(unchecked((UInt32)row.getAbilityID())) == AbilityProgression.AwakenedAbility)
                .Select(row => row.getLevel()).DefaultIfEmpty().Max();
            client.messageQueue.addRpcMessage(ServerPackets.BuildAbilityLoad(
                AbilityProgression.SelfDefenseAbility, awakened, AbilityProgression.HiddenSlot));
            foreach (var loaded in abilities)
                if (loaded.getLoaded())
                {
                    UInt16 id = AbilityCatalog.IdOf(unchecked((UInt32)loaded.getAbilityID()));
                    if (id == AbilityProgression.AwakenedAbility) continue;
                    foreach (UInt16 grant in AbilityProgression.GrantsOf(id))
                        if (!AbilityGrantRegistration.Handles(id, grant)) client.messageQueue.addRpcMessage(ServerPackets.BuildAbilityLoad(grant,
                            AbilityProgression.GrantLevel(id, loaded.getLevel()), AbilityProgression.HiddenSlot));
                }


            /*
            string focusRPC = "80ad4e" + StringUtils.bytesToString_NS(NumericalUtils.uint16ToByteArray(focus, 0)) + "000802";
            string beliefRPC = "80ad52" + StringUtils.bytesToString_NS(NumericalUtils.uint16ToByteArray(belief, 0)) + "000802";
            string vitalityRPC = "80ad54" + StringUtils.bytesToString_NS(NumericalUtils.uint16ToByteArray(vitality, 0)) + "000802";
            string perceptionRPC = "80ad4f" + StringUtils.bytesToString_NS(NumericalUtils.uint16ToByteArray(perception, 0)) + "000802";
            string reasonRPC = "80ad51" + StringUtils.bytesToString_NS(NumericalUtils.uint16ToByteArray(reason, 0)) + "000802";

            
            Store.currentClient.messageQueue.addRpcMessage(StringUtils.hexStringToBytes(focusRPC)); // Focus 
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes(beliefRPC)); // Belief
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes(vitalityRPC)); // Vitality
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes(perceptionRPC)); // Perception
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes(reasonRPC)); // Reason
            */
            //client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("808615A0070000000000000000000000000000000000000000210000000000230000000000")); // Cew and Faction Window ena
            // Disable later

            //8167170020001C2200C60111000000000000002900000807006D786F656D750007006D786F656D750002000200000000000000
            //client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80b2110011000802")); // What is this ? Check it later
            /*
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc4503110000020000001100110000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc450002000002000000cc00040000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000300000b0000003702330000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000400002d0000002304030000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000500002d0000002004030000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000600002d0000001904010000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000700002d0000004204010000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc4500080000340000008302440000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000900004c0000001504040000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000a00004c0000000604040000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000b00004c0000001904020000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000c0000530000001504010000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000d0000530000001904010000000000000000"));
            */
            //client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80b23a0400000802"));
            /*
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45033a0400530000003a04000000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000e0000530000000604010000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45000f00005f0000007c04050000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc45001000005f0000000704050000000000000000"));
            client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80bc4500110000620000000604010000000000000000"));
            */
            //client.messageQueue.addRpcMessage(StringUtils.hexStringToBytes("80b2350400000802"));

            // Buddylist: announce online once per session (not again on hardline / Loading Area transitions).
            BuddylistHandler.AnnounceOnlineOnce(client);

            ServerPackets pak = new ServerPackets();

            UInt32 factionId =
                NumericalUtils.ByteArrayToUint32(client.playerInstance.FactionID.getValue(), 1);
            if (factionId > 0)
            {
                SocialHandler.SendFactionInfo(client, factionId);
            }
            else if (!client.playerData.DistrictIsLA())
            {
                client.messageQueue.addRpcMessage(ServerPackets.BuildEmptyFactionInfoPacket(charId));
            }
            
            // Retail's login carried the Speed tactic's records (this used to send only one of them, as a test)
            if (MartialConfuseQa.StartsOnGrab(client))
                client.playerData.combatTactic = CombatTactic.Grab;
            CombatTactics.SendCurrent(client);
            
            // Retail sent one 80 86 at login: the crew for a crew member (AfterWhoruNeo) or the empty form for
            // a player without one (mxoemu3). This used to send the crew and then the empty form, with a fixed
            // char id, which emptied the crew window again.
            UInt32 crewId = NumericalUtils.ByteArrayToUint32(client.playerInstance.CrewID.getValue(), 1);
            SocialHandler.SendCrewInfo(client, crewId);
            if (!client.playerData.groupPresenceAnnounced)
            {
                client.playerData.groupPresenceAnnounced = true;
                SocialHandler.AnnounceGroupPresence(client, online: true);
            }
        }

        public bool processInitUDPSession(ref byte[] packetData)
        {
            PacketReader reader = new PacketReader(packetData);
            reader.SetOffsetOverrideValue(11);

            // The init names only a character id, so it's honoured only for a character that a margin connection with
            // a verified auth ticket has loaded (its owner); otherwise any UDP sender could take over any character.
            UInt32 requestedCharId = reader.ReadUInt32(1);
            byte[] sessionKey = Store.margin.SessionKeyForVerifiedCharacter(requestedCharId);
            if (sessionKey == null)
            {
                Output.WriteLine("World: refused a UDP session for character " + requestedCharId + " (no verified margin session holds it)");
                return false;
            }
            // From here on this session is encrypted with the key margin sent this login, not a key everyone knows.
            Store.currentClient.UseSessionKey(sessionKey);
            Store.currentClient.playerData.setCharID(requestedCharId);

            Store.dbManager.WorldDbHandler.SetPlayerValues();
            Store.dbManager.WorldDbHandler.SetRsiValues();
            Store.dbManager.WorldDbHandler.SetOnlineStatus(Store.currentClient.playerData.getCharID(), 1);

            // send the init UDP packet * 5
            byte[] response = { 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05 };
            for (int i = 0; i < 5; i++)
            {
                Store.currentClient.messageQueue.addRawMessage(response);
            }

            Store.currentClient.FlushQueue();
            Store.margin.SendUDPSessionReply(Store.currentClient.playerData.getCharID());
            return true;
        }

        public void processGetBackgroundRequest(ref byte[] packetData)
        {
            WorldClient client = Store.currentClient;
            if (client?.playerData == null || client.playerData.worldChangePending)
            {
                return;
            }
            ServerPackets packet = new ServerPackets();
            packet.sendGetBackgroundMessage(client);
        }

        public void IncrementPlayerExp(UInt32 expToIncrement)
        {
            PlayerRewards.GrantExperience(Store.currentClient, expToIncrement);
        }

        /// <summary>
        /// Client 80 b5 from the attribute level-up panel: the points to add per attribute; 80 b6 answers with the new
        /// value, or with LTRS_INADEQUATEATTRIBUTEPOINTS when the raise does not fit.
        /// </summary>
        public void ProcessRaiseAttributes(ref byte[] rpcData)
        {
            AttributeAllocation.Handle(Store.currentClient,rpcData);
        }

        public void ProcessSetBackgroundRequest(ref byte[] packetData)
        {
            var client = Store.currentClient;
            if (client?.playerData == null || client.playerData.worldChangePending || packetData == null)
            {
                return;
            }
            uint charId = client.playerData.getCharID();
            var upload = client.playerData.PendingBackground;
            client.playerData.PendingBackground = null;
            bool chunked = packetData.Length == 3 && packetData[0] == 0 && packetData[1] == 0 && packetData[2] == 1;
            string background = chunked
                ? upload?.ReadIfComplete(client.playerData.worldGeneration)
                : ReadInlineBackground(packetData);
            bool saved = false;
            if (background != null)
            {
                try
                {
                    saved = Store.dbManager.WorldDbHandler.TrySetBackground(charId, background);
                }
                catch (DbException error)
                {
                    Output.WriteDebugLog($"[BACKGROUND] Save refused char={charId}: {error.Message}");
                }
            }
            new ServerPackets().SendBackgroundSaveResult(client, saved);
        }

        private static string ReadInlineBackground(byte[] body)
        {
            // 81 96: offset 5 (relative to the opcode), IsChunked=0, then the sized narrow string.
            if (body.Length < 6 || body[0] != 5 || body[1] != 0 || body[2] != 0)
                return null;
            int length = (body[3] | (body[4] << 8)) - 1;
            if (length < 0 || length > BackgroundChunkUpload.MaxLength || body.Length != length + 6 || body[^1] != 0)
                return null;
            ReadOnlySpan<byte> text = body.AsSpan(5, length);
            return text.Contains((byte)0) ? null : Encoding.Latin1.GetString(text);
        }

        public void ProcessLootAccepted()
        {
            if (NpcLoot.TryTakeAll(Store.currentClient))
            {
                return;
            }
            if (TutorialMission.Of(Store.currentClient)?.OnTakeAll() == true || MissionRuntime.OnTakeAll(Store.currentClient))
            {
                return;
            }

            new ServerPackets().SendLootAccepted(Store.currentClient);
        }

        internal static bool TryParsePlayerDetailsRequest(byte[] rpcData, out UInt32 charId, out string handle)
        {
            charId = 0;
            handle = "";
            if (rpcData == null || rpcData.Length < 6)
            {
                return false;
            }
            charId = BitConverter.ToUInt32(rpcData, 0);
            UInt16 nameOffset = BitConverter.ToUInt16(rpcData, 4);
            if (nameOffset == 0)
            {
                return rpcData.Length == 6;
            }
            if (nameOffset != 8 || rpcData.Length < 8)
            {
                return false;
            }
            int size = BitConverter.ToUInt16(rpcData, 6);
            if (size < 1 || rpcData.Length != 8 + size || rpcData[8 + size - 1] != 0)
            {
                return false;
            }
            ReadOnlySpan<byte> text = rpcData.AsSpan(8, size - 1);
            if (text.Contains((byte)0))
            {
                return false;
            }
            handle = Encoding.Latin1.GetString(text);
            return true;
        }

        public void ProcessPlayerGetDetails(ref byte[] rpcData)
        {
            WorldClient client = Store.currentClient;
            if (client?.playerData == null || client.playerData.worldChangePending)
            {
                return;
            }
            if (!TryParsePlayerDetailsRequest(rpcData, out UInt32 charId, out string handle))
            {
                Output.WriteDebugLog("[PLAYER DETAILS] Malformed 81 92 request ignored");
                return;
            }

            Hashtable charInfo = null;
            try
            {
                if (!string.IsNullOrEmpty(handle))
                {
                    charInfo = Store.dbManager.WorldDbHandler.GetCharInfoByHandle(handle);
                }
                else if (charId != 0)
                {
                    charInfo = Store.dbManager.WorldDbHandler.GetCharInfoById(charId);
                }
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[PLAYER DETAILS] Lookup failed charId={charId}: {error.Message}");
                charInfo = null;
            }

            ServerPackets packets = new ServerPackets();
            if (charInfo != null && charInfo.Count > 0)
            {
                packets.SendPlayerGetDetails(client, charInfo);
                packets.SendPlayerBackground(client, charInfo);
            }
            else
            {
                client.messageQueue.addRpcMessage(ServerPackets.BuildPlayerDetailsNotFound(handle));
            }
            client.FlushQueue();
        }
        
        public void ProcessTargetChange(ref byte[] rpcData, WorldClient currentClient)
        {
            if (currentClient?.playerData == null || rpcData == null || rpcData.Length < 3) return;
            UInt16 viewId = NumericalUtils.ByteArrayToUint16(new byte[] {rpcData[0], rpcData[1]}, 1);
            ushort spawnId = rpcData[2];
            MissionComputer1407Qa.Request(currentClient, viewId == 0 ? "target-clear" : "target", viewId, spawnId, -1, rpcData);
            // ToDo: add this to the ClientData

            if (viewId == 0)
            {
                viewId = 2;
            }
            currentClient.playerData.currentSelectedTargetViewId = viewId;
            currentClient.playerData.currentSelectedTargetSpawnId = spawnId;
            ServerPackets pak = new ServerPackets();
            if (DebugChat.Enabled)
            pak.sendSystemChatMessage(Store.currentClient,
                "TARGET CHANGE For ViewID " + viewId.ToString() + " AND SPAWN ID : " + spawnId.ToString(), "MODAL");
        }
        
        internal static string GetLoadoutRefusal(WorldClient client, out bool ignoreSilently)
        {
            ignoreSilently = false;
            if (client?.playerData == null || !client.Alive || !client.playerData.getOnWorld() ||
                client.playerData.worldChangePending || client.playerData.waitForRPCShutDown)
            {
                ignoreSilently = true;
                return null;
            }

            if (TradeHandler.HasActiveSession(client))
            {
                return "You cannot change loaded abilities while trading.";
            }

            if (client.playerData.isDead || client.playerData.duelDeath || client.playerData.isJackoutInProgress)
            {
                return "You cannot change loaded abilities right now.";
            }

            return null;
        }

        public void ProcessLoadAbility(ref byte[] packet)
        {
            if (!AbilityProgression.TryParseLoadout(packet, out bool unload, out List<AbilityProgression.LoadoutEntry> entries))
            {
                Output.WriteDebugLog("[ABILITY] Malformed loadout request ignored");
                return;
            }

            WorldClient client=Store.currentClient;
            string lifecycleRefusal = GetLoadoutRefusal(client, out bool ignoreSilently);
            if (ignoreSilently)
            {
                return;
            }
            if (lifecycleRefusal != null)
            {
                // Native unload 80 ae (621ded80) sets the global inventory busy flag (62019fc0);
                // 5f 08 02 00 (621e1b30) clears it before bounding the slot without mutating archive state.
                client.messageQueue.addRpcMessage(CentralStorage.BuildCursorRelease());
                new ServerPackets().sendSystemChatMessage(client, lifecycleRefusal, "BROADCAST");
                client.FlushQueue();
                return;
            }
            lock (client.playerData.craftingSync)
            {
                AbilityCastInterrupts.FinishDue(client, TimeUtils.GetSimTimeSeconds());
                AbilityMemory.Result result;
                try
                {
                    result=Store.dbManager.WorldDbHandler.CommitAbilityLoadout(client.playerData.getCharID(),entries,unload,
                        client.playerInstance.Level.getValue()[0]);
                }
                catch(Exception error)
                {
                    Output.WriteDebugLog("[ABILITY] Loadout transaction failed: "+error.Message);
                    new ServerPackets().sendSystemChatMessage(client,"Your ability loadout could not be saved. Please try again.","MODAL");
                    client.FlushQueue();
                    return;
                }
                if(result.Refusal!=null)
                {
                    new ServerPackets().sendSystemChatMessage(client,result.Refusal,"MODAL");
                    client.FlushQueue();
                    return;
                }
                if(result.LevelRefused) new ServerPackets().sendSystemChatMessage(client,"Your character level is too low to load that ability.","MODAL");
                var remainingMembership=AbilityMemory.Membership(result.Loaded);
                if (unload && !remainingMembership.Contains(Stealth.ConcealmentGrantAbility) &&
                    result.Accepted.Any(row => row.Ability == AbilitySneakGrant.ConcealmentParent) &&
                    AbilityCastInterrupts.CancelPending(client, Stealth.ConcealmentGrantAbility))
                    Stealth.StopPredictedConcealment(client);
                byte[] emittedShadowBase=null;
                foreach(var owned in result.Accepted.GroupBy(r=>r.Ability).Select(g=>g.First()))
                {
                    ushort ability=owned.Ability;
                    if(unload)
                    {
                        if(remainingMembership.Contains(ability)) continue;
                        var ownedPacket=ServerPackets.BuildAbilityUnload(ability);client.messageQueue.addRpcMessage(ownedPacket);
                        // These starter toggles keep spending IS until their exclusive state ends.
                        if (ability == 16 || ability == AbilityBuffs.HyperSprint)
                            AbilityBuffs.Remove(client, ability);
                        if(ability==AbilityShadowPresentation.Child)emittedShadowBase=ownedPacket;
                        foreach(ushort grant in AbilityProgression.GrantsOf(ability))
                            if(!remainingMembership.Contains(grant) && !AbilityGrantRegistration.Handles(ability,grant)) client.messageQueue.addRpcMessage(ServerPackets.BuildAbilityUnload(grant));
                    }
                    else
                    {
                        var ownedPacket=ServerPackets.BuildAbilityLoad(ability,owned.Level,owned.Slot);client.messageQueue.addRpcMessage(ownedPacket);
                        if(ability==AbilityShadowPresentation.Child)emittedShadowBase=ownedPacket;
                        foreach(ushort grant in AbilityProgression.GrantsOf(ability))
                            if(!AbilityGrantRegistration.Handles(ability,grant)) client.messageQueue.addRpcMessage(ServerPackets.BuildAbilityLoad(grant,
                                AbilityProgression.GrantLevel(ability,owned.Level),AbilityProgression.HiddenSlot));
                    }
                }
                if(result.Accepted.Length==0) return;
                if (unload) AbilityCastInterrupts.NoteUnloadedAbility(client, remainingMembership);
                CombatStyles.ReconcileArchiveSelection(client, remainingMembership);
                AbilityPassives.SetLoadedFromRows(client,result.Loaded,emittedShadowBase);
                client.FlushQueue();
                Output.WriteDebugLog("[ABILITY] "+(unload?"Unloaded ":"Loaded ")+result.Accepted.Length+" abilities; memory "+result.Used+"/"+result.Maximum);
            }
        }
    }
}
