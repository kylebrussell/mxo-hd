using System;
using System.Collections.Generic;
using System.Data.Common;
using System.Linq;
using hds.databases;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Secure trade between two players (client 81 82, 81 85; server 81 83, 81 84, 81 86, 81 87). The records come
    /// from client.dll, the flow and the checks are our reading of it: see docs/SECURE-TRADE.md.
    /// </summary>
    public class TradeHandler
    {
        /// <summary>How far apart (metres) two players can start a trade. A guess: the client only has the message.</summary>
        public const double MaxDistanceMetres = 30;

        private const int FirstEquippedSlot = 97;

        private static readonly object TradeLock = new object();
        private static readonly Dictionary<WorldClient, TradeSession> Sessions = new Dictionary<WorldClient, TradeSession>();
        private static int activeSessionCount;

        internal static int ActiveSessionCount => System.Threading.Volatile.Read(ref activeSessionCount);

        internal static bool HasActiveSession(WorldClient client)
        {
            if (client == null) return false;
            lock (TradeLock) return Sessions.ContainsKey(client);
        }

        private static bool IsDead(WorldClient client) => client.playerData.isDead || client.playerData.duelDeath;

        private static bool IsInWorld(WorldClient client) =>
            client != null && client.Alive && client.playerData != null &&
            client.playerData.getOnWorld() && !client.playerData.DistrictIsLA() &&
            !client.playerData.worldChangePending && !client.playerData.waitForRPCShutDown;

        private static bool SameDistrictAndInRange(WorldClient a, WorldClient b) =>
            a.playerData.getDistrictId() == b.playerData.getDistrictId() &&
            DistanceMetres(a, b) <= MaxDistanceMetres;

        /// <summary>The dev command's server-side partner (no client behind it); only real players get records.</summary>
        public const string BotName = "TradeBot";
        private const UInt32 BotInfo = 100;
        private const UInt32 BotItem = NpcLoot.CodeBit1;

        private static void Send(WorldClient client, byte[] record)
        {
            if (client == null)
            {
                return;
            }
            client.messageQueue.addRpcMessage(record);
            client.FlushQueue();
        }

        private static string NameOf(WorldClient client)
        {
            if (client == null)
            {
                return BotName;
            }
            return StringUtils.charBytesToString_NZ(client.playerInstance.CharacterName.getValue());
        }

        private static WorldClient FindPlayerInView(WorldClient client, UInt32 targetId)
        {
            ClientView view = client.viewMan.getViewById((UInt16)targetId);
            if (view == null)
            {
                return null;
            }
            return SocialHandler.OnlineWhere(c => c != client && c.playerData.getEntityId() == view.entityId).FirstOrDefault();
        }

        private static double DistanceMetres(WorldClient a, WorldClient b)
        {
            double ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
            NumericalUtils.LtVector3dToDoubles(a.playerInstance.Position.getValue(), ref ax, ref ay, ref az);
            NumericalUtils.LtVector3dToDoubles(b.playerInstance.Position.getValue(), ref bx, ref by, ref bz);
            return Math.Sqrt((ax - bx) * (ax - bx) + (az - bz) * (az - bz)) / 100;
        }

        private static bool InCombat(WorldClient client)
        {
            return CombatManager.FindHandler(client)?.isCombatRunning == true ||
                   DuelHandler.DuelOf(client) != null;
        }

        /// <summary>Reads an item out of the bag for an offer; null when the slot doesn't hold enough of it.</summary>
        private static TradeItem ReadItem(WorldClient client, byte slot, byte quantity, out UInt32 refusal)
        {
            refusal = 0;
            if (slot >= FirstEquippedSlot)
            {
                refusal = TradePackets.RequestEquipped;
                return null;
            }
            TradeItem owned = Store.dbManager.WorldDbHandler.GetTradeItem(client.playerData.getCharID(), slot);
            if (owned == null || quantity > owned.Quantity)
            {
                refusal = TradePackets.RequestNoSuchItem;
                return null;
            }
            if (DataMining.IsNonTradeable(owned.Goid))
            {
                refusal = TradePackets.RequestNotTradeable;
                return null;
            }
            // The client leaves the quantity at 0 for a whole stack.
            if (quantity != 0) owned.Quantity = quantity;
            return owned;
        }

        /// <summary>
        /// Dev command ?tradebot: opens a trade with a partner played by the server, offering a Code Bit and some
        /// information, and accepting as soon as the player does. Exercises the client's whole trade window with one client.
        /// </summary>
        public static void StartBotTrade(WorldClient client)
        {
            bool opened = false;
            lock (TradeLock)
            {
                if (Sessions.ContainsKey(client))
                {
                    new ServerPackets().sendSystemChatMessage(client, "You are already trading.", "SYSTEM");
                    return;
                }
                TradeSession session = new TradeSession(client, null);
                session.TargetOffer.Info = BotInfo;
                session.TargetOffer.Items[0] = new TradeItem { Slot = 0, Goid = BotItem, Purity = 0, Quantity = 1 };
                Sessions[client] = session;
                System.Threading.Volatile.Write(ref activeSessionCount, Sessions.Count);
                Send(client, TradePackets.BuildOffered(BotName, BotInfo, BotItem, TradePackets.Descriptor(0, 1), 1));
                Send(client, TradePackets.BuildAcceptanceRefresh());
                Output.WriteDebugLog("[TRADE] Session open: " + NameOf(client) + " with " + BotName);
                opened = true;
            }
            if (opened)
            {
                CraftingSession.End(client);
            }
        }

        /// <summary>Client 81 82: drop an item or information on a player.</summary>
        public void ProcessRequest(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (!TradeRequests.TryParseRequest(packet, out TradeRequests.Request request))
            {
                Output.WriteDebugLog("[TRADE] Unreadable request " + StringUtils.bytesToString(packet));
                return;
            }
            Output.WriteDebugLog("[TRADE] Request by " + NameOf(client) + ": target " + request.TargetId.ToString("x8") +
                                 ", info " + request.Info + ", slot " + request.Slot);

            WorldClient openedTarget = null;
            lock (TradeLock)
            {
                WorldClient target = FindPlayerInView(client, request.TargetId);
                string targetName = target != null ? NameOf(target) : "";
                TradeItem item = null;
                UInt32 refusal = 0;

                if (IsDead(client)) refusal = TradePackets.RequestDead;
                else if (!IsInWorld(client) || target == null || !IsInWorld(target)) refusal = TradePackets.RequestNotAPlayer;
                else if (IsDead(target)) refusal = TradePackets.RequestDead;
                else if (IgnoreFilter.Ignores(target, client)) refusal = TradePackets.RequestInProgress;
                else if (Sessions.ContainsKey(client) || Sessions.ContainsKey(target)) refusal = TradePackets.RequestInProgress;
                else if (client.playerData.isJackoutInProgress || target.playerData.isJackoutInProgress) refusal = TradePackets.RequestInProgress;
                else if (InCombat(client) || InCombat(target)) refusal = TradePackets.RequestInCombat;
                else if (!SameDistrictAndInRange(client, target)) refusal = TradePackets.RequestTooFar;
                else if (request.Info > client.playerData.getInfo()) refusal = TradePackets.RequestNoSuchItem;
                else if (request.Slot != TradePackets.NoSlot) item = ReadItem(client, request.Slot, request.ItemQuantity, out refusal);

                if (refusal != 0)
                {
                    Output.WriteDebugLog("[TRADE] Refused: " + refusal.ToString("x8"));
                    Send(client, TradePackets.BuildRequestResult(targetName, refusal, 0, TradePackets.NoSlot, 0));
                    return;
                }

                TradeSession session = new TradeSession(client, target);
                session.RequesterOffer.Info = request.Info;
                UInt32 classData = 0, instanceData = 0;
                byte quantity = 0;
                if (item != null)
                {
                    session.RequesterOffer.Items[item.Slot] = item;
                    classData = item.Goid;
                    instanceData = TradePackets.Descriptor(item.Purity, item.Quantity);
                    quantity = (byte)item.Quantity;
                }
                Sessions[client] = session;
                Sessions[target] = session;
                System.Threading.Volatile.Write(ref activeSessionCount, Sessions.Count);

                Send(client, TradePackets.BuildRequestResult(targetName, TradePackets.RequestOk, request.Info, request.Slot, request.ItemQuantity));
                Send(target, TradePackets.BuildOffered(NameOf(client), request.Info, classData, instanceData, quantity));
                Send(client, TradePackets.BuildAcceptanceRefresh());
                Send(target, TradePackets.BuildAcceptanceRefresh());
                Output.WriteDebugLog("[TRADE] Session open: " + NameOf(client) + " with " + targetName);
                openedTarget = target;
            }
            if (openedTarget != null)
            {
                CraftingSession.End(client);
                CraftingSession.End(openedTarget);
            }
        }

        /// <summary>Client 81 85: change the offer, accept, reset or cancel.</summary>
        public void ProcessAction(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (!TradeRequests.TryParseChange(packet, out TradeRequests.Change change))
            {
                Output.WriteDebugLog("[TRADE] Unreadable action " + StringUtils.bytesToString(packet));
                return;
            }
            Output.WriteDebugLog("[TRADE] Action " + change.Action + " by " + NameOf(client) + ": info " + change.Info + ", slot " + change.Slot);

            lock (TradeLock)
            {
                if (!Sessions.TryGetValue(client, out TradeSession session))
                {
                    Output.WriteDebugLog("[TRADE] No session for this action");
                    Send(client, TradePackets.BuildStatus(TradePackets.StatusCancelled));
                    return;
                }
                WorldClient partner = session.PartnerOf(client);
                TradeOffer offer = session.OfferOf(client);

                if (change.Action != TradeRequests.ActionCancel)
                {
                    string invalidReason = ValidateActiveSession(client, partner);
                    if (invalidReason != null)
                    {
                        AbortSessionLocked(session, invalidReason);
                        return;
                    }
                }

                switch (change.Action)
                {
                    case TradeRequests.ActionAdd:
                        AddToOffer(session, client, offer, partner, change);
                        break;

                    case TradeRequests.ActionRemove:
                        RemoveFromOffer(session, client, offer, partner, change);
                        break;

                    case TradeRequests.ActionClear:
                        ClearOffer(session, client, offer, partner);
                        break;

                    case TradeRequests.ActionCancel:
                        End(session);
                        Send(client, TradePackets.BuildStatus(TradePackets.StatusCancelled));
                        Send(partner, TradePackets.BuildStatus(TradePackets.StatusCancelled));
                        Output.WriteDebugLog("[TRADE] Cancelled");
                        break;

                    case TradeRequests.ActionAccept:
                        offer.Accepted = true;
                        Send(client, TradePackets.BuildStatus(TradePackets.StatusYouAccepted));
                        Send(partner, TradePackets.BuildStatus(TradePackets.StatusTheyAccepted));
                        if (partner == null && !session.TargetOffer.Accepted)
                        {
                            session.TargetOffer.Accepted = true;
                            Send(client, TradePackets.BuildStatus(TradePackets.StatusTheyAccepted));
                        }
                        if (session.BothAccepted)
                        {
                            Complete(session);
                        }
                        break;

                    case TradeRequests.ActionResetAccept:
                        offer.Accepted = false;
                        Send(client, TradePackets.BuildStatus(TradePackets.StatusYouReset));
                        Send(partner, TradePackets.BuildStatus(TradePackets.StatusTheyReset));
                        break;

                    default:
                        Output.WriteDebugLog("[TRADE] Unknown action " + change.Action);
                        break;
                }
            }
        }

        private static void SendChange(WorldClient owner, WorldClient partner, bool add, UInt32 info, TradeItem item)
        {
            byte slot = item != null ? item.Slot : TradePackets.NoSlot;
            byte quantity = item != null ? (byte)item.Quantity : (byte)0;
            UInt32 classData = item != null ? item.Goid : 0;
            UInt32 instanceData = item != null ? TradePackets.Descriptor(item.Purity, item.Quantity) : 0;
            Send(owner, TradePackets.BuildChanged(add, true, info, slot, 0, 0, quantity));
            Send(partner, TradePackets.BuildChanged(add, false, info, TradePackets.NoSlot, classData, instanceData, quantity));
        }

        private static void NotifyAcceptanceReset(TradeSession session)
        {
            bool requesterAccepted = session.RequesterOffer.Accepted;
            bool targetAccepted = session.TargetOffer.Accepted;
            session.ClearAccepts();
            // OfferChanged clears the client's checked bit. This native status gives the player
            // explicit feedback even if their client continues drawing the selected image.
            if (requesterAccepted)
                Send(session.Requester, TradePackets.BuildStatus(TradePackets.StatusYouReset));
            if (targetAccepted)
                Send(session.Target, TradePackets.BuildStatus(TradePackets.StatusYouReset));
        }

        private static void AddToOffer(TradeSession session, WorldClient client, TradeOffer offer, WorldClient partner, TradeRequests.Change change)
        {
            if (change.InfoTrade)
            {
                if (offer.Info + change.Info > client.playerData.getInfo())
                {
                    new ServerPackets().sendSystemChatMessage(client, "You do not have enough information.", "SYSTEM");
                    return;
                }
                offer.Info += change.Info;
                SendChange(client, partner, true, change.Info, null);
                NotifyAcceptanceReset(session);
                return;
            }

            if (offer.Items.ContainsKey(change.Slot))
            {
                return;
            }
            TradeItem item = ReadItem(client, change.Slot, change.ItemQuantity, out UInt32 refusal);
            if (item == null)
            {
                Output.WriteDebugLog("[TRADE] Item refused: " + refusal.ToString("x8"));
                if (refusal == TradePackets.RequestNotTradeable)
                    Send(client, ServerPackets.BuildSystemChatMessage("This item cannot be traded.", "BROADCAST"));
                return;
            }
            offer.Items[item.Slot] = item;
            SendChange(client, partner, true, 0, item);
            NotifyAcceptanceReset(session);
        }

        private static void RemoveFromOffer(TradeSession session, WorldClient client, TradeOffer offer, WorldClient partner, TradeRequests.Change change)
        {
            if (change.InfoTrade)
            {
                UInt32 amount = (UInt32)Math.Min(offer.Info, change.Info);
                offer.Info -= amount;
                SendChange(client, partner, false, amount, null);
                NotifyAcceptanceReset(session);
                return;
            }

            if (offer.Items.TryGetValue(change.Slot, out TradeItem item))
            {
                offer.Items.Remove(change.Slot);
                SendChange(client, partner, false, 0, item);
                NotifyAcceptanceReset(session);
            }
        }

        private static void ClearOffer(TradeSession session, WorldClient client, TradeOffer offer, WorldClient partner)
        {
            foreach (TradeItem item in offer.Items.Values.ToList())
            {
                SendChange(client, partner, false, 0, item);
            }
            if (offer.Info > 0)
            {
                SendChange(client, partner, false, (UInt32)offer.Info, null);
            }
            offer.Items.Clear();
            offer.Info = 0;
            NotifyAcceptanceReset(session);
        }

        private static void End(TradeSession session)
        {
            Sessions.Remove(session.Requester);
            if (session.Target != null)
            {
                Sessions.Remove(session.Target);
            }
            System.Threading.Volatile.Write(ref activeSessionCount, Sessions.Count);
        }

        private static string ValidateActiveSession(WorldClient client, WorldClient partner)
        {
            if (IsDead(client) || (partner != null && IsDead(partner)))
                return "Trade cancelled: a participant was defeated.";
            if (InCombat(client) || (partner != null && InCombat(partner)))
                return "Trade cancelled: a participant entered combat.";
            if (client.playerData.isJackoutInProgress || (partner != null && partner.playerData.isJackoutInProgress))
                return "Trade cancelled: a participant is jacking out.";
            if (!IsInWorld(client) || (partner != null && !IsInWorld(partner)))
                return "Trade cancelled: your partner is gone.";
            if (partner != null && !SameDistrictAndInRange(client, partner))
                return "Trade cancelled: you are too far apart.";
            return null;
        }

        private static void AbortSessionLocked(TradeSession session, string reason,
            WorldClient initiator = null, string selfReason = null, uint? selfStatus = null)
        {
            End(session);
            Output.WriteDebugLog("[TRADE] Aborted: " + (reason ?? "session ended"));
            foreach (WorldClient side in new[] { session.Requester, session.Target })
            {
                if (side == null || !side.Alive || side.playerData == null || !side.playerData.getOnWorld())
                    continue;
                bool isSelf = initiator != null && ReferenceEquals(side, initiator);
                string text = isSelf && !string.IsNullOrEmpty(selfReason) ? selfReason : reason;
                uint status = isSelf && selfStatus.HasValue ? selfStatus.Value : TradePackets.StatusAborted;
                if (!string.IsNullOrEmpty(text))
                {
                    new ServerPackets().sendSystemChatMessage(side, text, "SYSTEM");
                }
                Send(side, TradePackets.BuildStatus(status));
            }
        }

        /// <summary>Cancels an active player-to-player trade if movement carried the participants beyond <see cref="MaxDistanceMetres"/>.</summary>
        public static void OnPositionChanged(WorldClient client)
        {
            if (client == null || System.Threading.Volatile.Read(ref activeSessionCount) == 0)
                return;

            lock (TradeLock)
            {
                if (!Sessions.TryGetValue(client, out TradeSession session))
                    return;
                WorldClient partner = session.PartnerOf(client);
                if (partner == null)
                    return;
                if (!SameDistrictAndInRange(client, partner))
                {
                    AbortSessionLocked(session, "Trade cancelled: you are too far apart.");
                }
            }
        }

        /// <summary>Both accepted: commit the exchange before publishing assets or completion.</summary>
        private static void Complete(TradeSession session)
        {
            WorldClient requester = session.Requester, target = session.Target;
            End(session);
            TradeSettlement settlement;
            try
            {
                settlement = Store.dbManager.WorldDbHandler.SettleTrade(
                    requester.playerData.getCharID(), session.RequesterOffer,
                    target?.playerData.getCharID() ?? 0, session.TargetOffer);
            }
            catch (Exception error) when (error is DbException || error is InvalidOperationException)
            {
                Output.WriteDebugLog($"[TRADE] Settlement rolled back: {error.Message}");
                settlement = TradeSettlement.Denied("The exchange could not be saved. Your items and information were kept.");
            }

            if (settlement.Failure != null)
            {
                Output.WriteDebugLog($"[TRADE] Aborted: {settlement.Failure}");
                foreach (WorldClient side in new[] { requester, target }.Where(client => client != null))
                {
                    new ServerPackets().sendSystemChatMessage(side, "Trade cancelled: " + settlement.Failure, "BROADCAST");
                    Send(side, TradePackets.BuildStatus(TradePackets.StatusAborted));
                }
                return;
            }

            uint requested = (uint)session.RequesterOffer.Items.Values.Sum(item => item.Quantity);
            uint offered = (uint)session.TargetOffer.Items.Values.Sum(item => item.Quantity);
            PublishSettlement(requester, settlement.Requester, requested, offered);
            PublishSettlement(target, settlement.Target, offered, requested);
            Output.WriteDebugLog($"[TRADE] Complete: {NameOf(requester)} gave {requested} items and {session.RequesterOffer.Info} info, " +
                                 $"{NameOf(target)} gave {offered} items and {session.TargetOffer.Info} info");
        }

        private static void PublishSettlement(WorldClient client, TradeSettlement.Receipt receipt, uint given, uint received)
        {
            if (client == null) return;
            foreach (byte[] record in receipt.BagRecords) client.messageQueue.addRpcMessage(record);
            if (receipt.InfoChange != 0)
            {
                client.playerData.setInfo(receipt.Balance);
                client.messageQueue.addRpcMessage(ServerPackets.BuildInfoCurrent(receipt.Balance, MarketplacePackets.InfoReasonMarketplace));
            }
            Send(client, TradePackets.BuildStatus(TradePackets.StatusComplete, given, received, receipt.InfoChange));
        }

        /// <summary>This player is leaving (disconnect, Loading Area, world reload, combat, death): the trade ends for both.</summary>
        public static void Abort(WorldClient client, string reason = null, string selfReason = null, uint? selfStatus = null)
        {
            if (client == null) return;
            lock (TradeLock)
            {
                if (!Sessions.TryGetValue(client, out TradeSession session))
                {
                    return;
                }
                string message = reason ?? (client.Alive && client.playerData != null && client.playerData.getOnWorld()
                    ? "Trade cancelled."
                    : "Trade cancelled: your partner is gone.");
                AbortSessionLocked(session, message, client, selfReason, selfStatus);
            }
        }

        /// <summary>Cancels an active player-to-player trade if <paramref name="ignorer"/> just ignored their trade partner.</summary>
        internal static bool AbortWithPartner(WorldClient ignorer, string ignoredHandle)
        {
            if (ignorer == null || string.IsNullOrEmpty(ignoredHandle) || System.Threading.Volatile.Read(ref activeSessionCount) == 0)
            {
                return false;
            }
            lock (TradeLock)
            {
                if (!Sessions.TryGetValue(ignorer, out TradeSession session))
                {
                    return false;
                }
                WorldClient partner = session.PartnerOf(ignorer);
                if (partner == null || !string.Equals(NameOf(partner), ignoredHandle, StringComparison.OrdinalIgnoreCase))
                {
                    return false;
                }
                AbortSessionLocked(session, "Trade cancelled: your partner cancelled the trade.",
                    ignorer, $"Trade cancelled: you ignored {ignoredHandle}.", TradePackets.StatusCancelled);
                return true;
            }
        }
    }

    public static class TradeRules
    {
        public static List<UInt16> FreeBagSlots(ICollection<int> occupied)
        {
            List<UInt16> free = new List<UInt16>();
            for (UInt16 slot = 1; slot <= MyWorldDbAccess.LastBagSlot; slot++)
            {
                if (!occupied.Contains(slot))
                {
                    free.Add(slot);
                }
            }
            return free;
        }
    }
}
