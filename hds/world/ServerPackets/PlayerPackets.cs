using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using hds.databases;
using hds.shared;
using hds.world.Structures;

namespace hds
{
    public partial class ServerPackets 
    {
        

        public void sendDeleteViewPacket(WorldClient client, UInt16 viewIdToDelete)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(1, 1); // Master View
            pak.AddByte(0x01);
            pak.AddUint16(1,1); // Num Views to delete - current just this one (maybe later more)
            pak.AddUint16(viewIdToDelete, 1);
            // Nothing after the view id: retail's next view update starts right here
            // (01 00 01 01 00 <view> <next view id> ...). An extra 00 used to make the client read the
            // next view id one byte off and drop the rest of the packet (e.g. the NPC death after combat).

            client.messageQueue.ClearPendingMovement(viewIdToDelete);
            client.messageQueue.addObjectMessage(pak.ReturnFinalPacket(), false);
            client.FlushQueue();

        }

        public void sendEmotePerform(WorldClient client, UInt32 emoteID)
        {
            double x = 0; double y = 0; double z = 0;
            byte[] Ltvector3d = Store.currentClient.playerInstance.Position.getValue();
            NumericalUtils.LtVector3dToDoubles(Ltvector3d, ref x, ref y, ref z);
            int rotation = (int)Store.currentClient.playerInstance.YawInterval.getValue()[0];
            float xPos = (float)x;
            float yPos = (float)y;
            float zPos = (float)z;

            /*
            byte sampleEmoteMsg[] =
            {
                0x03, 0x02, 0x00, 0x01, 0x28, 0xAA, 0x40, 0x00, 0x25, 0x01, 0x00, 0x00, 0x10, 0xBB, 0xBB, 0xBB,
                0xBB, 0xCC, 0xCC, 0xCC, 0xCC, 0xDD, 0xDD, 0xDD, 0xDD, 0x2A, 0x9F, 0x1E, 0x20, 0x00, 0x00,
            };*/

            // Example REsponse for /rolldice  02 03 02 00 01 28 01 40 00 25 <ID> 00 00 10 cd a7 65 c7 00 00 be 42 33 ff 72 46 b9 51 32 22 00 00
            // Example REsponse for /rolldice  02 03 02 00 01 28 01 40 00 25 5c 00 00 10 cd a7 65 c7 00 00 be 42 33 ff 72 46 b9 51 32 22 00 00
            // Example Response for ClapEmote: 02 03 02 00 01 28 06 40 00 25 04 00 00 10 34 49 84 c7 00 00 be 42 27 a4 7f 46 b3 a6 5e 18 00 00 
            // Python Example self.emotePacket="\x02\x03\x02\x00\x01\x28<emoteNum>\x40\x00\x25<emoteID>\x00\x00\x10<coordX><coordY><coordZ>\x2a\x9f\x1e\x20\x00\x00"
            //                                 02 03 02 00 01 28 01 40 00 25 01 00 00 ea 33 47 00 00 be 42 80 55 bd c7 b9 51 32 22 00 00 


            // ToDo: parse list and get the fucking id from uint
            DataLoader objectLoader = DataLoader.getInstance();
            byte emoteByte = new byte();
            emoteByte = objectLoader.findEmoteByLongId(emoteID);
            

            if(emoteByte>0)
            {
                client.playerData.emoteCounter++;
                client.messageQueue.addObjectMessage(BuildEmoteUpdate(client.playerData.emoteCounter, emoteByte,
                    xPos, yPos, zPos, (UInt32)(TimeUtils.GetSimTimeSeconds() * 1000)), false);
                client.FlushQueue();
            }
            

        }

        /// <summary>
        /// Own-view emote: <c>02 00 01 28 &lt;counter&gt; 40 00 25 &lt;emote&gt; 00 00 10 &lt;x y z f32&gt; &lt;start sim ms u32&gt;</c>
        /// (retail clap: <c>28 06 40 00 25 04 00 00 10 &lt;pos&gt; b3 a6 5e 18</c>). The start time is server sim time
        /// in milliseconds; this used to be a fixed value copied from one capture (b9 51 32 22), far from the
        /// sim clock, so the animation didn't play, and a stray 00 followed the entry.
        /// </summary>
        public static byte[] BuildEmoteUpdate(byte counter, byte emote, float x, float y, float z, UInt32 simMs)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(2, 1);
            pak.AddByteArray(new byte[] { 0x01, 0x28, counter, 0x40, 0x00, 0x25, emote, 0x00, 0x00, 0x10 });
            pak.AddFloatLtVector3f(x, y, z);
            pak.AddUint32(simMs, 1);
            return pak.ReturnFinalPacket();
        }

        /// <summary>
        /// Own-view mood/demeanor update (<c>02 00 01 01 00 &lt;mood&gt;</c>): state update (01), flag 0x01
        /// ([Action=0, Demeanor=mood]). Verified against retail captures (ProxyM2_m2_packets.log.txt:179143, 466954).
        /// </summary>
        public static byte[] BuildMoodSelfUpdate(byte moodByte)
        {
            return new byte[] { 0x02, 0x00, 0x01, 0x01, 0x00, moodByte };
        }

        /// <summary>
        /// Other-player view mood/demeanor update body (<c>01 01 00 &lt;mood&gt;</c>) for <see cref="PvpFlag.ToWatchers"/>,
        /// which prepends the viewer's 2-byte view ID. Verified against retail captures
        /// (PacketsChillinginMaraNoticingSpawns.log.txt:33180, Recursion.log.txt:41330, Unknown.log.txt:65513).
        /// </summary>
        public static byte[] BuildMoodOtherUpdate(byte moodByte)
        {
            return new byte[] { 0x01, 0x01, 0x00, moodByte };
        }

        public void sendMoodChange(WorldClient client, byte moodByte)
        {
            client.messageQueue.addObjectMessage(BuildMoodSelfUpdate(moodByte), false);
            client.FlushQueue();
        }

        public void sendAppeareanceUpdate(WorldClient client, byte[] rsibytes)
        {
            client.messageQueue.addObjectMessage(BuildAppearanceUpdate(rsibytes), false);
            client.FlushQueue();
        }

        /// <summary>
        /// Own-view EquippedItemID (attribute 31: group 4, bit 3), as retail sent it after a weapon
        /// equip/unequip: <c>02 00 02 80 80 80 80 08 &lt;item goid u32 LE&gt;</c> (0 = nothing in hand).
        /// </summary>
        public static byte[] BuildEquippedItemUpdate(UInt32 goid)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(2, 1);
            pak.AddByteArray(new byte[] { 0x02, 0x80, 0x80, 0x80, 0x80, 0x08 });
            pak.AddUint32(goid, 1);
            return pak.ReturnFinalPacket();
        }

        /// <summary>
        /// Own-view CombatantMode (attribute 43: group 6, bit 1), as retail sent it after RPC 0x3d:
        /// <c>02 00 02 80 80 80 80 80 80 02 &lt;mode&gt;</c> (0x21 weapon drawn, 0x22 at rest).
        /// </summary>
        public static byte[] BuildCombatantModeUpdate(byte mode)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(2, 1);
            pak.AddByteArray(new byte[] { 0x02, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02 });
            pak.AddByte(mode);
            return pak.ReturnFinalPacket();
        }

        /// <summary>RSIDescription is 15 bytes; PacketsUtils.getRSIBytes packs the parts into 13.</summary>
        public const int RsiDescriptionSize = 15;

        /// <summary>
        /// Own-view RSIDescription update, as retail sent it: <c>02 00 02 80 01 &lt;15 RSI bytes&gt;</c>
        /// (group 1, bit 0 = own-view attribute 7). The packed parts are zero-padded to 15 bytes; retail
        /// values end in zeros too. This used to send the 13 packed bytes under group bytes 80 89, which
        /// also claim MovementScale and another group after it, so the client read past the update.
        /// </summary>
        public static byte[] BuildAppearanceUpdate(byte[] rsibytes)
        {
            byte[] rsi = new byte[RsiDescriptionSize];
            Array.Copy(rsibytes, rsi, Math.Min(rsibytes.Length, RsiDescriptionSize));

            PacketContent pak = new PacketContent();
            pak.AddUint16(2,1);
            pak.AddByteArray(new byte[] { 0x02, 0x80, 0x01 });
            pak.AddByteArray(rsi);
            return pak.ReturnFinalPacket();
        }

        public void sendAttribute(WorldClient client, UInt16 attributeValue, byte type)
        {
            // Byte-exact with the previous inline build:
            //   80 b2 | <type> | <attributeValue big-endian> | 00 08 02
            byte[] message = AttributeBundle.Build80b2Attribute(type, attributeValue);
            client.messageQueue.addRpcMessage(message);
        }

        /// <summary>
        /// Own view at death, retail (F1 pvp death): 02 00 02 80 80 80 c1 01 00 00 80 80 01 00 00 00 01 =
        /// IsDead (own-view attribute 21) = 1, Health = 0. The capture had the PvP bit already set;
        /// ordinary deaths preserve the supplied real flags instead of copying that bit to everyone.
        /// </summary>
        public static byte[] BuildSelfDeathUpdate(UInt32 conditionFlags = 0)
        {
            return PlayerViewAttributes.BuildSelf(
                (PlayerViewAttributes.SelfIsDead, PlayerViewAttributes.U8(1)),
                (PlayerViewAttributes.SelfHealth, PlayerViewAttributes.U16(0)),
                (PlayerViewAttributes.SelfConditionStateFlags, PlayerViewAttributes.U32(conditionFlags)));
        }

        /// <summary>2e: the death system message (string id 0x60000092), byte-identical in all three retail deaths.</summary>
        public static byte[] BuildDeathMessage()
        {
            PacketContent pak = new PacketContent();
            pak.AddHexBytes("2e67" + "0000000000000000000000" + "92000060" + "00000000000000000000000000000000000000");
            return pak.ReturnFinalPacket();
        }

        /// <summary>Own view on respawn: Health = max and ConditionStateFlags cleared (02 00 02 80 80 80 c0 &lt;hp&gt; 80 80 01 00000000).</summary>
        public static byte[] BuildSelfRespawnHeal(UInt16 maxHealth)
        {
            PacketContent pak = new PacketContent();
            pak.AddHexBytes("020002808080c0");
            pak.AddUint16(maxHealth, 1);
            pak.AddHexBytes("8080" + "01" + "00000000");
            return pak.ReturnFinalPacket();
        }

        /// <summary>80 fd 00 00 00 00 01 01: the death variant of the jack-out finish (00 00 = quit).</summary>
        public static byte[] BuildRespawnToLoadingArea()
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_JACKOUT_FINISH, 0);
            pak.AddHexBytes("000000000101");
            return pak.ReturnFinalPacket();
        }

        /// <summary>
        /// 80 fd 00 00 00 00 01 00: answer to "Exit to Loading Area" at a hardline (client 80 fc 01). The client
        /// confirms with 80 fe 01 and the server then loads the Loading Area (crashover2k
        /// proxy_second_pc_001_exit_to_loadingarea, packets 13-16).
        /// </summary>
        public static byte[] BuildJackoutToLoadingArea()
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_JACKOUT_FINISH, 0);
            pak.AddHexBytes("000000000100");
            return pak.ReturnFinalPacket();
        }

        /// <summary>80 e5: the player's absolute experience, sent while loading the world.</summary>
        public void sendEXPCurrent(WorldClient client, UInt32 exp)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_PLAYER_EXP, 0);
            pak.AddUint32(exp, 1);
            pak.AddHexBytes("00000000");
            client.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
        }

        /// <summary>
        /// 80 e6 &lt;gain u32&gt; 01 00 00 00: an experience gain; the client adds it and shows "You gained N
        /// experience". Retail after a 391-EXP kill: 80 e6 87 01 00 00 01 00 00 00. This used to carry the
        /// player's total (also at login), so every kill announced the whole total as gained.
        /// </summary>
        public static byte[] BuildEXPGain(UInt32 gain, byte gainType = ExpGainFighting)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_PLAYER_EXP_ANIM, 0);
            pak.AddUint32(gain, 1);
            pak.AddByte(gainType);
            pak.AddHexBytes("000000");
            return pak.ReturnFinalPacket();
        }

        /// <summary>80 e6 gain types: 01 = "from fighting" (kills), 02 = mission rewards (retail mission completions),
        /// 30 = "from hacking a computer" (0xdc000077; reason u32 at +6, client 621e58f0 jump table 621e5b04; shipped
        /// serverrules.ComputerHack awards RST.HACKCOMPUTER, between LOCKPICK 29 and DISABLEDEVICE 31).</summary>
        public const byte ExpGainFighting = 0x01;
        public const byte ExpGainMission = 0x02;
        public const byte ExpGainHackComputer = 0x1e;

        public void SendEXPGain(WorldClient client, UInt32 gain, byte gainType = ExpGainFighting)
        {
            client.messageQueue.addRpcMessage(BuildEXPGain(gain, gainType));
        }

        /// <summary>Reason codes the retail server put on 80 e7 / 80 e4 cash messages.</summary>
        public const UInt32 InfoReasonLoad = 0x00;
        public const UInt32 InfoReasonVendorSell = 0x07;
        public const UInt32 InfoReasonVendorBuy = 0x08;
        public const UInt32 InfoReasonRecycle = 0x0f;
        /// <summary>Corpse Take All. The client (80 e7 handler 621e5b90, jump table 621e5e1c) words source 0x17 as
        /// "from searching a body" (0x26000016): "You gained 15,860 information from searching a body." Retail sent
        /// 80 e7 +Info then 80 e4 total, both 0x17, for every corpse whose Info it credited (docs/LOOT-INFO.md).</summary>
        public const UInt32 InfoReasonSearchBody = 0x17;

        /// <summary>A corpse Take All's cash records: 80 e7 +credited (only when Info was credited) then 80 e4 total.</summary>
        internal static List<byte[]> BuildCorpseInfo(UInt32 credited, UInt32 total) => BuildInfoCredit(credited, total, InfoReasonSearchBody);

        /// <summary>
        /// A credit the client announces: 80 e7 +credited then 80 e4 total, both with <paramref name="source"/>; the 80 e7
        /// only when something was credited. Only 80 e7 prints "You gained N information &lt;source&gt;." (handler
        /// 621e5b90); 80 e4 just sets the wallet (docs/LOOT-INFO.md).
        /// </summary>
        internal static List<byte[]> BuildInfoCredit(UInt32 credited, UInt32 total, UInt32 source)
        {
            var packets = new List<byte[]>();
            if (credited > 0) packets.Add(BuildInfoDelta(credited, source));
            packets.Add(BuildInfoCurrent(total, source));
            return packets;
        }

        /// <summary>80 ab: organization byte followed by signed reputation. The client's mission UI reads this update.</summary>
        internal static byte[] BuildOrganizationReputation(byte org, short reputation)
        {
            PacketContent pak = new PacketContent();
            pak.AddHexBytes("80ab");
            pak.AddByte(org);
            pak.AddInt16(reputation, 1);
            return pak.ReturnFinalPacket();
        }

        public void SendInfoCurrent(WorldClient client, UInt32 info, UInt32 reason = InfoReasonLoad)
        {
            client.messageQueue.addRpcMessage(BuildInfoCurrent(info, reason));
        }

        /// <summary>
        /// 81 49, the answer to the client's 81 48 at world entry (class 0x62143630): +2 FeatureArray (offset), +4
        /// CharacterID u64, +12 SubscriptionFeatures u32; each feature is 00, ID u32, Data (offset from the feature).
        /// Retail's late servers sent these bytes in every Rajko capture, CharacterID 0 included: features 200 and 201,
        /// both "count[0] active[1]". What they switch on in the client is not known.
        /// </summary>
        internal static byte[] BuildFeatureList()
        {
            var packet = new PacketContent();
            packet.AddHexBytes("8149");
            packet.AddUint16(16, 1); // first array's count, including the opcode
            packet.AddUint32(0, 1); packet.AddUint32(0, 1); // CharacterID u64
            packet.AddUint32(0, 1); // SubscriptionFeatures u32, not eight bytes
            packet.AddUint16(2, 1);
            packet.AddByte(0); packet.AddUint32(200, 1); packet.AddUint16(14, 1);
            packet.AddByte(0); packet.AddUint32(201, 1); packet.AddUint16(28, 1);
            packet.AddSizedTerminatedString("count[0] active[1]");
            packet.AddSizedTerminatedString("count[0] active[1]");
            return packet.ReturnFinalPacket();
        }

        /// <summary>
        /// 80 e4: new absolute cash (u32 LE), then a reason code (u32 LE). Retail only used reason 0
        /// while loading the world; every mid-session change carried a nonzero reason and came right
        /// after an 80 e7. Retail FM-13SK sell: "80 e4 97 e1 7a 00 07 00 00 00" (8,053,143, reason 7).
        /// </summary>
        internal static byte[] BuildInfoCurrent(UInt32 info, UInt32 reason)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_PLAYER_INFO, 0);
            pak.AddUint32(info, 1);
            pak.AddUint32(reason, 1);
            return pak.ReturnFinalPacket();
        }

        public void SendInfoDelta(WorldClient client, long delta, UInt32 reason)
        {
            client.messageQueue.addRpcMessage(BuildInfoDelta(delta, reason));
        }

        /// <summary>
        /// 80 e7: signed cash change (i64 LE), then the reason code (u32 LE). Retail FM-13SK sell:
        /// "80 e7 88 13 00 00 00 00 00 00 07 00 00 00" (+5000, reason 7).
        /// </summary>
        internal static byte[] BuildInfoDelta(long delta, UInt32 reason)
        {
            byte[] deltaBytes = new byte[8];
            System.Buffers.Binary.BinaryPrimitives.WriteInt64LittleEndian(deltaBytes, delta);

            PacketContent pak = new PacketContent();
            pak.AddUint16(0x80e7, 0);
            pak.AddByteArray(deltaBytes);
            pak.AddUint32(reason, 1);
            return pak.ReturnFinalPacket();
        }

        // Updates the Inner Strenght Value
        /// <summary>
        /// The player's own view (2): <c>02 00 02 80 80 80 40 &lt;health u16&gt;</c>. Own-view attribute 27 is
        /// Health (group 3, bit 6); retail sent exactly this during combat.
        /// </summary>
        public static byte[] BuildSelfHealthUpdate(UInt16 health)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(2, 1);
            pak.AddByte(0x02);
            pak.AddByteArray(new byte[] { 0x80, 0x80, 0x80 });
            pak.AddByte(0x40);
            pak.AddUint16(health, 1);
            return pak.ReturnFinalPacket();
        }

        public void sendISCurrent(WorldClient client, UInt16 innerStrengthValue )
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(2, 1);
            pak.AddByte(0x02);
            pak.AddByteArray(new byte[]{0x80,0x80,0x80});
            pak.AddByte(0x10);
            pak.AddUint16(innerStrengthValue,1);
            client.messageQueue.addObjectMessage(pak.ReturnFinalPacket(), false);
            client.FlushQueue();

        }

        public void SendPlayerFriendList(WorldClient client)
        {
            WorldClient target = client ?? Store.currentClient;
            if (target?.playerData == null || target.playerData.buddyListSent) return;
            ArrayList friends = Store.dbManager.WorldDbHandler.FetchFriendList(target.playerData.getCharID());
            target.playerData.buddyListSent = true;

            // mxopackets1_entilsar_enti_lastday2 21:43:23: the list (3b = online, 3c = offline) and 80 de for
            // each online friend once at initial login (never re-sent on district/LA transitions; client.dll
            // BuddyManager::On80d7 calls ViewBuddyList::Add without removing the prior group row).
            // Online is taken from live sessions (including Loading Area and mid-hardline transitions).
            List<string> online = new List<string>();
            // client.dll ViewBuddyList::PopulateBuddies (0x62060af0) adds every buddyMap entry under Online/Offline
            // without checking ignoreMap, and PopulateIgnores (0x62060f30) adds every ignoreMap entry under Ignore
            // without removing prior rows. Omit ignored buddies from initial 80 d7/80 de so Buddy List after relog
            // shows an ignored buddy once (under Ignore only), matching live Ignore; ProcessRemove restores them via
            // silent 80 d7 (3b/3c) when un-ignored.
            foreach (Hashtable friend in friends)
            {
                string rawHandle = friend["handle"].ToString();
                if (IgnoreFilter.Ignores(target, rawHandle))
                {
                    continue;
                }
                string handle = ChatAddress.Of(rawHandle);
                bool isOnline = BuddylistHandler.FindOnlineBuddyByHandle(rawHandle) != null;
                target.messageQueue.addRpcMessage(SocialPackets.FriendListStatus(
                    isOnline ? SocialPackets.FriendOnlineListed : SocialPackets.FriendListed, handle));
                if (isOnline)
                {
                    online.Add(handle);
                }
            }

            foreach (string handle in online)
            {
                target.messageQueue.addRpcMessage(SocialPackets.FriendOnline(handle));
            }
        }

        public void sendPlayerMoveAnim(WorldClient client, byte animationId)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(2, 1);
            pak.AddByte(0x02);
            pak.AddByteArray(new byte[] { 0x01, 0x02 });
            pak.AddByte(animationId);
            client.messageQueue.addObjectMessage(pak.ReturnFinalPacket(), false);
            client.FlushQueue();
        }

        public void sendPlayerAnimation(WorldClient client, String hexAnimation) => SendObject(client, BuildPlayerAnimation(hexAnimation));

        private static void SendObject(WorldClient client, byte[] message)
        {
            client.messageQueue.addObjectMessage(message, false);
            client.FlushQueue();
        }

        internal static byte[] BuildPlayerAnimation(String hexAnimation)
        {
            // See animations.txt - hex animation is the first Id
            // Some samples:
            /*
             * 7312 1273 = Stand_Abil_ProgLauSelectivePhage2s_A
               7412 1274 = Stand_Abil_ProgLauSelectivePhage4s_A
               7512 1275 = Stand_Abil_ProgLauSelectivePhage6s_A
               7612 1276 = Stand_Abil_ProgLauSelectivePhage8s_A
             */
            Random rand = new Random();
            byte[] Ltvector3d = Store.currentClient.playerInstance.Position.getValue();
            double x = 0; 
            double y = 0; 
            double z = 0;
            NumericalUtils.LtVector3dToDoubles(Ltvector3d, ref x, ref y, ref z);
            float xPos = (float)x;
            float yPos = (float)y;
            float zPos = (float)z;

            PacketContent pak = new PacketContent();
            pak.AddUint16(2, 1);
            pak.AddByteArray(new byte[]{0x01,0x28});
            pak.AddUShort((ushort)rand.Next(0, 255));
            pak.AddByteArray(new byte[] { 0x40, 00 });
            pak.AddByte(0x29);
            pak.AddHexBytes(hexAnimation);
            pak.AddByteArray(new byte[] { 0x00, 0x01 });
            pak.AddFloat(xPos,1);
            pak.AddFloat(yPos,1);
            pak.AddFloat(zPos,1);
            pak.AddByteArray(new byte[] {0x20, 0x9f, 0x1e, 0x20});
            // Retail own-view animation updates (02 00 01|03 28 ...) end the 0x28 group with the u32 sim time; no trailing
            // 00 00 follows (e.g. community-intake 20260608T130150Z: 02 00 03 28 06 40 19 29 0f 14 00 10 <pos> <sim ms> <next group>).
            return pak.ReturnFinalPacket();
        }

        public void sendPlayerAttributes(WorldClient client)
        {
            // Loaded ability passives and grants are sent by PlayerHandler after the live self is created.
            createFlashTraffic(client, "http://mxo.hardlinedreams.com");
        }

        /// <summary>Spawns another player for the receiver. Returns the spawn id of the creation record.</summary>
        public byte SendPlayerSpawn(WorldClient receiverClient, WorldClient otherClient, UInt16 viewId)
        {
            PacketContent pak = new PacketContent();
            byte spawnId = receiverClient.playerData.assignSpawnIdCounter();
            byte[] spawnPaket = new BootingHelperRsi().generatePlayerSpawnPacket(otherClient, spawnId);
            pak.AddByteArray(spawnPaket);
            pak.AddUint16(viewId,1);
            pak.AddByte(0x00);
            receiverClient.messageQueue.addObjectMessage(pak.ReturnFinalPacket(),false);
            if (DeathPresentation.IsCorpse(otherClient))
            {
                receiverClient.messageQueue.addObjectMessage(WorldServer.BuildViewUpdate(viewId,
                    PlayerViewAttributes.Build(
                        (PlayerViewAttributes.OtherIsDead, PlayerViewAttributes.U8(1)),
                        (PlayerViewAttributes.OtherHealth, PlayerViewAttributes.U16(0)))), false);
                receiverClient.messageQueue.addObjectMessage(WorldServer.BuildViewUpdate(viewId,
                    DeathPresentation.OtherCorpse(otherClient)), false);
            }
            receiverClient.FlushQueue();
            return spawnId;
        }

        public void sendSaveCharDataMessage(WorldClient client, string handle)
        {

            PacketContent pak = new PacketContent();
            pak.AddByte((byte)RPCResponseHeaders.SERVER_CHAT_MESSAGE_RESPONSE);
            pak.AddHexBytes("0700000000000000000000006400002E00240000000000000000000000000000000000");
            pak.AddSizedTerminatedString(handle);
            client.messageQueue.addRpcMessage(pak.ReturnFinalPacket());

        }

        public void sendGetBackgroundMessage(WorldClient client)
        {
            WorldClient target = client ?? Store.currentClient;
            if (target?.playerData == null)
            {
                return;
            }

            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_PLAYER_GET_BACKGROUND, 0);
            pak.AddByte(0x05);
            pak.AddUint16(0, 1);

            string background = string.Empty;
            try
            {
                Hashtable characterData = Store.dbManager?.WorldDbHandler?.GetCharInfo(target.playerData.getCharID());
                if (characterData != null)
                {
                    background = characterData["background"] as string ?? string.Empty;
                }
            }
            catch (System.Data.Common.DbException error)
            {
                Output.WriteDebugLog($"[BACKGROUND] Load failed char={target.playerData.getCharID()}: {error.Message}");
            }

            AddBackgroundText(pak, background);
            target.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
            target.FlushQueue();
        }

        public void SendBackgroundSaveResult(WorldClient client, bool saved)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_PLAYER_SET_BACKGROUND_RESULT, 0);
            // Stock 81 97 treats a signed Status below 1 as success.
            pak.AddUint32(saved ? 0u : 1u, 1);
            client.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
            client.FlushQueue();
        }

        private static void AddBackgroundText(PacketContent packet, string text)
        {
            byte[] bytes = Encoding.Latin1.GetBytes(text);
            packet.AddUint16((ushort)(bytes.Length + 1), 1);
            packet.AddByteArray(bytes);
            packet.AddByte(0);
        }

        public const UInt32 PlayerDetailsNotFound = 0x0c0001f6;

        public static byte[] BuildPlayerDetails(Hashtable charData)
        {
            string handle = charData["handle"]?.ToString() ?? "";
            string firstName = charData["firstname"]?.ToString() ?? "";
            string lastName = charData["lastname"]?.ToString() ?? "";
            string crewName = charData["crew_name"]?.ToString();
            string factionName = charData["faction_name"]?.ToString();

            byte[] handleBytes = Encoding.Latin1.GetBytes(handle);
            byte[] firstNameBytes = Encoding.Latin1.GetBytes(firstName);
            byte[] lastNameBytes = Encoding.Latin1.GetBytes(lastName);
            byte[] crewNameBytes = string.IsNullOrEmpty(crewName) ? null : Encoding.Latin1.GetBytes(crewName);
            byte[] factionNameBytes = string.IsNullOrEmpty(factionName) ? null : Encoding.Latin1.GetBytes(factionName);

            UInt16 handleOffset = 29;
            UInt16 firstNameOffset = (UInt16)(handleOffset + handleBytes.Length + 3);
            UInt16 lastNameOffset = (UInt16)(firstNameOffset + firstNameBytes.Length + 3);
            UInt16 nextOffset = (UInt16)(lastNameOffset + lastNameBytes.Length + 3);

            UInt16 crewNameOffset = 0;
            if (crewNameBytes != null)
            {
                crewNameOffset = nextOffset;
                nextOffset = (UInt16)(crewNameOffset + crewNameBytes.Length + 3);
            }

            UInt16 factionNameOffset = 0;
            if (factionNameBytes != null)
            {
                factionNameOffset = nextOffset;
            }

            UInt32 charId = charData["charId"] != null ? Convert.ToUInt32(charData["charId"]) : 0u;
            UInt32 traitId = CharacterPersonality.Legacy;
            if (charData["trait_id"] != null)
            {
                UInt32 candidate = Convert.ToUInt32(charData["trait_id"]);
                if (CharacterPersonality.Valid(candidate))
                {
                    traitId = candidate;
                }
            }
            byte alignment = charData["alignment"] != null ? unchecked((byte)Convert.ToInt32(charData["alignment"])) : (byte)0;
            UInt32 conquestPoints = charData["conquest_points"] != null ? Convert.ToUInt32(charData["conquest_points"]) : 0u;

            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_PLAYER_GET_DETAILS, 0);
            pak.AddUint32(charId, 1);
            pak.AddUint16(handleOffset, 1);
            pak.AddUint32(0u, 1);
            pak.AddUint16(firstNameOffset, 1);
            pak.AddUint16(lastNameOffset, 1);
            pak.AddUint32(traitId, 1);
            pak.AddByte(alignment);
            pak.AddUint16(crewNameOffset, 1);
            pak.AddUint16(factionNameOffset, 1);
            pak.AddUint32(conquestPoints, 1);

            AddSizedLatin1(pak, handleBytes);
            AddSizedLatin1(pak, firstNameBytes);
            AddSizedLatin1(pak, lastNameBytes);
            if (crewNameBytes != null)
            {
                AddSizedLatin1(pak, crewNameBytes);
            }
            if (factionNameBytes != null)
            {
                AddSizedLatin1(pak, factionNameBytes);
            }
            return pak.ReturnFinalPacket();
        }

        public static byte[] BuildPlayerDetailsNotFound(string requestedHandle)
        {
            byte[] handleBytes = Encoding.Latin1.GetBytes(requestedHandle ?? "");
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_PLAYER_GET_DETAILS, 0);
            pak.AddUint32(0u, 1);
            pak.AddUint16(29, 1);
            pak.AddUint32(PlayerDetailsNotFound, 1);
            pak.AddUint16(0, 1);
            pak.AddUint16(0, 1);
            pak.AddUint32(0x00001000u, 1);
            pak.AddByte(0);
            pak.AddUint16(0, 1);
            pak.AddUint16(0, 1);
            pak.AddUint32(0u, 1);
            AddSizedLatin1(pak, handleBytes);
            return pak.ReturnFinalPacket();
        }

        private static void AddSizedLatin1(PacketContent packet, byte[] bytes)
        {
            packet.AddUint16((UInt16)(bytes.Length + 1), 1);
            if (bytes.Length > 0)
            {
                packet.AddByteArray(bytes);
            }
            packet.AddByte(0);
        }

        public void SendPlayerGetDetails(WorldClient client, Hashtable charData)
        {
            client.messageQueue.addRpcMessage(BuildPlayerDetails(charData));
        }

        public void SendPlayerBackground(WorldClient client, Hashtable charData)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16) RPCResponseHeaders.SERVER_PLAYER_HANDLE_BACKGROUND,0 );
            pak.AddUint16(5,1);
            pak.AddUShort(1);
            AddBackgroundText(pak, (string)charData["background"] ?? "");
            
            client.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
        }

        // ToDo: Move it to player Packets and make a ?moa command for it
        public void sendChangeChangeMoaRSI(WorldClient client, byte[] rsi)
        {
            // ToDo: proove to remove
            PacketContent pak = new PacketContent();
            pak.AddUint16(2,1);
            pak.AddHexBytes("0281008080808004");
            pak.AddByteArray(rsi);
            pak.AddByte(0x41);
            pak.AddByte(0x00);
            client.messageQueue.addObjectMessage(pak.ReturnFinalPacket(),false);

        }

        public const UInt32 JackoutStartedStringId = 0x2e000023u;
        public const UInt32 JackoutCancelledStringId = 0x2e000025u;

        /// <summary>
        /// Retail own-view emergency jackout animation + AbandonedState=1 (34 bytes; proxy_027:4895 &amp;
        /// while_jackout_process:690): <c>02 00 03 28 &lt;counter&gt; c0 00 74 00 10 &lt;pos 3xf32&gt; &lt;simMs u32&gt;
        /// 80 80 80 80 80 80 10 01</c>.
        /// </summary>
        public static byte[] BuildJackoutEffect(byte counter, float x, float y, float z, UInt32 simMs)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(2, 1);
            pak.AddByteArray(new byte[] { 0x03, 0x28, counter, 0xc0, 0x00, 0x74, 0x00, 0x10 });
            pak.AddFloatLtVector3f(x, y, z);
            pak.AddUint32(simMs, 1);
            pak.AddByteArray(new byte[] { 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10, 0x01 });
            return pak.ReturnFinalPacket();
        }

        /// <summary>Other-view emergency jackout animation body for <see cref="PvpFlag.ToWatchers"/>.</summary>
        public static byte[] BuildJackoutOtherEffect(byte counter, float x, float y, float z)
        {
            PacketContent pak = new PacketContent();
            pak.AddByteArray(new byte[] { 0x01, 0x2a, counter, 0xc0, 0x00, 0x74, 0x00, 0x10, 0x00 });
            pak.AddFloatLtVector3f(x, y, z);
            return pak.ReturnFinalPacket();
        }

        /// <summary>
        /// Retail own-view emergency jackout cancellation (11 bytes; while_jackout_process:1514):
        /// clears Object12 self attribute 46 (<c>AbandonedState = 0</c>).
        /// </summary>
        public static byte[] BuildJackoutCancelSelf()
        {
            return new byte[] { 0x02, 0x00, 0x02, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10, 0x00 };
        }

        /// <summary>
        /// Retail localized system chat string-ID RPC (36 bytes; proxy_027:4898 &amp; while_jackout_process:690,1514):
        /// <c>2e 07 00x11 &lt;stringId u32 LE&gt; 00x19</c>.
        /// </summary>
        public static byte[] BuildChatStringId(UInt32 stringId)
        {
            byte[] record = new byte[36];
            record[0] = (byte)RPCResponseHeaders.SERVER_CHAT_MESSAGE_RESPONSE;
            record[1] = 0x07;
            BitConverter.GetBytes(stringId).CopyTo(record, 13);
            return record;
        }

        public void sendJackoutEffect(WorldClient client)
        {
            double x = 0; double y = 0; double z = 0;
            byte[] Ltvector3d = client.playerInstance.Position.getValue();
            NumericalUtils.LtVector3dToDoubles(Ltvector3d, ref x, ref y, ref z);
            float xPos = (float)x;
            float yPos = (float)y;
            float zPos = (float)z;

            byte counter = ++client.playerData.emoteCounter;
            UInt32 simMs = (UInt32)(TimeUtils.GetSimTimeSeconds() * 1000);
            client.playerData.isJackoutInProgress = true;
            client.messageQueue.addObjectMessage(BuildJackoutEffect(counter, xPos, yPos, zPos, simMs), false);
            client.messageQueue.addRpcMessage(BuildChatStringId(JackoutStartedStringId));
            client.FlushQueue();
            PvpFlag.ToWatchers(client, BuildJackoutOtherEffect(counter, xPos, yPos, zPos));
        }

        public void sendExitGame(WorldClient client)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16((UInt16)RPCResponseHeaders.SERVER_JACKOUT_FINISH, 0);
            pak.AddHexBytes("000000000000");
            client.messageQueue.addRpcMessage(pak.ReturnFinalPacket());
            client.FlushQueue();
        }



    }
}
