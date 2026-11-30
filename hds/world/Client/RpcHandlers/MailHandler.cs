using System;
using System.Collections.Generic;
using System.Data.Common;
using System.Linq;
using hds.databases;
using hds.shared;

namespace hds
{
    /// <summary>What the mail service needs from the world: players, their bags and their information.</summary>
    public interface IMailHost
    {
        /// <summary>0 when no character has that handle.</summary>
        UInt32 CharIdByHandle(string handle);

        string HandleOf(UInt32 charId);

        /// <summary>Queues records together before flushing to the online character.</summary>
        void Send(UInt32 charId, params byte[][] records);

        void Notify(MailMessage message);

        bool IsDead(UInt32 charId);

        bool IsTrading(UInt32 charId) => false;

        bool IsMissionItemSlot(UInt32 charId, ushort slot) => false;

        void PublishCash(UInt32 charId, UInt32 cash);
    }

    /// <summary>
    /// In-game email: the inbox, reading, sending with attachments, deleting and folders. The records are retail's and
    /// client.dll's (MailPackets); what the server checks, and that attached information moves when the mail is sent,
    /// are ours. See docs/CLIENT-ACTIONS.md, "Email".
    /// </summary>
    public class MailService
    {
        /// <summary>Address handle of the dev helper that answers every mail (MXO_DEV_COMMANDS=1).</summary>
        public const string BotHandle = "MailBot";
        public const string SystemHandle = "System";
        public const int MaxAttachments = 8;

        private readonly IMailStore store;
        private readonly IMailHost host;
        private readonly Func<IMailTransfer> beginTransfer;
        private readonly Func<string> serverName;
        private readonly Func<UInt32> clock;
        /// <summary>Lets mail to <see cref="BotHandle"/> come back as a reply, so one client can test receiving.</summary>
        public bool BotEnabled;

        public MailService(IMailStore store, IMailHost host, Func<IMailTransfer> beginTransfer, Func<string> serverName, Func<UInt32> clock = null)
        {
            this.store = store;
            this.host = host;
            this.beginTransfer = beginTransfer;
            this.serverName = serverName;
            this.clock = clock ?? (() => (UInt32)DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        }

        public string AddressOf(UInt32 charId) => MailPackets.Address(serverName(), host.HandleOf(charId));
        private string SystemAddress => "soe+mxo+" + serverName() + "+" + SystemHandle;

        /// <summary>Client 81 ea: the inbox. Answer 81 eb, 81 ef, then one 81 ed per message (retail's order).</summary>
        public void OnHeaderRequest(UInt32 charId, MailRequests.HeaderRequest request)
        {
            List<MailMessage> all = store.List(charId).Where(m => m.Status != MailPackets.StatusPurged).ToList();
            IEnumerable<MailMessage> wanted = all;
            if (!string.IsNullOrEmpty(request.Category))
            {
                wanted = wanted.Where(m => string.Equals(m.Category, request.Category, StringComparison.OrdinalIgnoreCase));
            }
            if (request.StartTime != 0)
            {
                wanted = request.Descending
                    // The stock More button already subtracts one from the oldest displayed timestamp.
                    ? wanted.Where(m => m.SentTime <= request.StartTime)
                    : wanted.Where(m => m.SentTime > request.StartTime);
            }
            var ordered = (request.Descending
                ? wanted.OrderByDescending(m => m.SentTime).ThenByDescending(m => m.Id)
                : wanted.OrderBy(m => m.SentTime).ThenBy(m => m.Id)).ToList();
            int take = request.MaxHeaders == 0 ? ordered.Count : (int)Math.Min(request.MaxHeaders, (uint)ordered.Count);
            // A descending cursor contains only a timestamp. Once the client moves on, it cannot
            // request the rest of the last second, so keep that group on the same page.
            if (request.Descending && take > 0)
            {
                uint boundary = ordered[take - 1].SentTime;
                while (take < ordered.Count && ordered[take].SentTime == boundary) take++;
            }

            host.Send(charId, MailPackets.BuildInboxLimit());
            host.Send(charId, MailPackets.BuildListEnd(AddressOf(charId), (UInt32)all.Count));
            for (int i = 0; i < take; i++)
            {
                host.Send(charId, MailPackets.BuildHeader(ordered[i], i < take - 1, false));
            }
        }

        /// <summary>Client 81 f0: open a message. A new or unread one becomes read.</summary>
        public void OnRead(uint charId, uint id)
        {
            MailMessage message;
            try
            {
                message = store.Get(charId, id);
                if (message != null && (message.Status == MailPackets.StatusNew || message.Status == MailPackets.StatusUnread))
                    message = MarkRead(message);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[MAIL] Message read failed char={charId} id={id}: {error.Message}");
                host.Send(charId, MailPackets.BuildReadFailed(MailPackets.BadData));
                Notice(charId, "The message could not be opened. Please try again.");
                return;
            }

            if (message == null || message.Status == MailPackets.StatusPurged)
            {
                host.Send(charId, MailPackets.BuildReadFailed(MailPackets.MessageNotFound));
                return;
            }
            host.Send(charId, MailPackets.BuildMessageRecords(message));
        }

        private MailMessage MarkRead(MailMessage message)
        {
            bool marked;
            try
            {
                marked = store.TryMarkRead(message.OwnerCharId, message.Id);
            }
            catch (DbException error)
            {
                // The body is already loaded. Send it even if the read marker cannot be saved.
                Output.WriteDebugLog($"[MAIL] Read status could not be saved char={message.OwnerCharId} id={message.Id}: {error.Message}");
                Notice(message.OwnerCharId, "The message opened, but its read status could not be saved.");
                return message;
            }

            // A concurrent change may have marked, deleted, or purged it.
            if (!marked) return store.Get(message.OwnerCharId, message.Id);
            message.Status = MailPackets.StatusRead;
            return message;
        }

        /// <summary>Client 81 f4: Delete (4) / Undelete (3) one message; 5 removes it.</summary>
        public void OnSetStatus(uint charId, uint id, uint status)
        {
            if (!ValidStatus(status))
            {
                host.Send(charId, MailPackets.BuildStatus(0xf5, MailPackets.BadData));
                return;
            }

            bool changed;
            try
            {
                changed = store.SetStatus(charId, id, status);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[MAIL] Status change rolled back char={charId} id={id} status={status}: {error.Message}");
                MailMessage saved = null;
                try
                {
                    saved = store.Get(charId, id);
                }
                catch (DbException refreshError)
                {
                    Output.WriteDebugLog($"[MAIL] Status refresh failed char={charId} id={id}: {refreshError.Message}");
                }

                // With the existing id cached, 81 ed redraws one row in place. A failure
                // 81 f5 would clear the cache and request a full list, which inflates the count.
                host.Send(charId, saved != null
                    ? MailPackets.BuildHeader(saved, false, false)
                    : MailPackets.BuildStatus(0xf5, MailPackets.BadData));
                Notice(charId, "The mail status could not be changed. The message was kept.");
                return;
            }

            host.Send(charId, MailPackets.BuildStatus(0xf5, changed ? MailPackets.Success : MailPackets.MessageNotFound));
        }

        /// <summary>Client 81 f6, sent as the inbox closes: 1 -> 2 (seen) and 4 -> 5 (empty the deleted ones).</summary>
        public void OnChangeAll(uint charId, uint oldStatus, uint newStatus)
        {
            if (!ValidStatus(oldStatus) || !ValidStatus(newStatus))
            {
                host.Send(charId, MailPackets.BuildStatus(0xf7, MailPackets.BadData));
                return;
            }

            try
            {
                store.ChangeAllStatus(charId, oldStatus, newStatus);
            }
            catch (DbException error)
            {
                Output.WriteDebugLog($"[MAIL] Inbox status change rolled back char={charId} {oldStatus}->{newStatus}: {error.Message}");
                host.Send(charId, MailPackets.BuildStatus(0xf7, MailPackets.BadData));
                Notice(charId, "The inbox status could not be changed. Your messages were kept.");
                return;
            }

            host.Send(charId, MailPackets.BuildStatus(0xf7, MailPackets.Success));
        }

        private static bool ValidStatus(uint status) => status >= MailPackets.StatusNew && status <= MailPackets.StatusPurged;

        /// <summary>Client 81 f8: move messages to a folder.</summary>
        public void OnClassify(UInt32 charId, MailRequests.Classify classify)
        {
            int moved = 0;
            foreach (UInt32 id in classify.Ids)
            {
                MailMessage message = store.Get(charId, id);
                if (message != null)
                {
                    message.Folder = classify.NewFolder ?? "";
                    store.Update(message);
                    moved++;
                }
            }
            host.Send(charId, MailPackets.BuildStatus(0xf9, moved > 0 || classify.Ids.Count == 0 ? MailPackets.Success : MailPackets.MessageNotFound));
        }

        /// <summary>Client 81 fa: delete the messages (of a category, or all) sent before a time.</summary>
        public void OnDeleteOlder(UInt32 charId, MailRequests.DeleteOlder request)
        {
            UInt32 deleted = 0;
            foreach (MailMessage message in store.List(charId))
            {
                bool category = string.IsNullOrEmpty(request.Category) ||
                                string.Equals(message.Category, request.Category, StringComparison.OrdinalIgnoreCase);
                if (category && message.SentTime < request.TimeOlderThan && store.Delete(charId, message.Id))
                {
                    deleted++;
                }
            }
            host.Send(charId, MailPackets.BuildDeleteResult(AddressOf(charId), deleted, MailPackets.Success));
        }

        /// <summary>Client 81 fe: the client drops a message itself (it sends this for mail from someone it ignores).</summary>
        public void OnDelete(UInt32 charId, UInt32 id)
        {
            store.Delete(charId, id);
        }

        private sealed class Refusal : Exception
        {
            public readonly uint Status;
            public readonly string Notice;
            public Refusal(uint status, string notice = null)
            {
                Status = status;
                Notice = notice;
            }
        }

        /// <summary>Client 81 fc: move attachments from one owned message into the bag.</summary>
        public void OnTake(uint character, MailRequests.Take take)
        {
            if (host.IsTrading(character) || host.IsDead(character))
            {
                bool trading = host.IsTrading(character);
                MailMessage current = null;
                try { current = store.Get(character, take.Id); }
                catch (DbException) { }
                host.Send(character, MailPackets.BuildStatus(0xfd, MailPackets.BadData));
                RefreshClaimedMessage(character, current);
                Notice(character, trading
                    ? "You cannot take mail attachments while trading."
                    : "You cannot take mail attachments right now.");
                return;
            }

            var delivered = new List<(ushort Slot, MailItem Item)>();
            MailMessage message = null;
            try
            {
                using var transfer = beginTransfer();
                if (transfer.ReadCash(character) < 0) throw new Refusal(MailPackets.MessageNotFound);
                message = transfer.ReadMessage(character, take.Id);
                if (message == null) throw new Refusal(MailPackets.MessageNotFound);

                var left = new List<MailItem>(message.Items);
                var taking = new List<MailItem>();
                var requested = take.Items.Count > 0 ? take.Items : message.Items.Select(i => (i.ClassData, i.InstanceData)).ToList();
                foreach (var wanted in requested)
                {
                    MailItem item = left.FirstOrDefault(i => i.ClassData == wanted.ClassData && i.InstanceData == wanted.InstanceData);
                    if (item == null) continue;
                    left.Remove(item);
                    taking.Add(item);
                }
                if (taking.Count == 0) throw new Refusal(MailPackets.NothingToDo);

                var occupied = transfer.ReadBag(character).Select(row => (int)row.Slot).ToHashSet();
                List<ushort> free = TradeRules.FreeBagSlots(occupied);
                if (free.Count < taking.Count) throw new Refusal(MailPackets.PersonalInventoryFull);
                var updated = message.Copy();
                updated.Items = left;
                transfer.SetAttachments(updated);
                for (int i = 0; i < taking.Count; i++)
                {
                    transfer.AddItem(character, free[i], taking[i]);
                    delivered.Add((free[i], taking[i]));
                }
                transfer.Commit();
                message = updated;
            }
            catch (Refusal error)
            {
                host.Send(character, MailPackets.BuildStatus(0xfd, error.Status));
                RefreshClaimedMessage(character, message);
                if (error.Status == MailPackets.PersonalInventoryFull)
                    Notice(character, "Your inventory is full. The attachments are still in the message.");
                return;
            }
            catch (Exception error) when (error is DbException || error is InvalidOperationException || error is OverflowException)
            {
                Output.WriteDebugLog($"[MAIL] Claim rolled back char={character} id={take.Id}: {error.Message}");
                host.Send(character, MailPackets.BuildStatus(0xfd, MailPackets.BadData));
                RefreshClaimedMessage(character, message);
                Notice(character, "Could not take the attachments. Try again.");
                return;
            }

            // Keep the bag adds and claim result together before refreshing the inbox.
            host.Send(character, delivered.Select(row =>
                ServerPackets.BuildInventoryItemAdd(row.Slot, row.Item.Goid, row.Item.InstanceData))
                .Append(MailPackets.BuildStatus(0xfd, MailPackets.Success)).ToArray());
            RefreshClaimedMessage(character, message);
            Output.WriteDebugLog($"[MAIL] Claimed char={character} id={take.Id} items={delivered.Count}");
        }

        private void RefreshClaimedMessage(uint character, MailMessage message)
        {
            // Take All disables the stock inbox. 81 fd reports the result, while 81 f3 redraws the
            // attachment grid from the message's current ItemList and re-enables the controls.
            if (message != null)
                host.Send(character, MailPackets.BuildMessageRecords(message));
        }

        /// <summary>Client 81 e5: send the mail and move any assets in one transaction.</summary>
        public void OnSend(uint character, MailRequests.Send send) => OnSend(character, send, null);

        internal void OnSend(uint character, MailRequests.Send send, MailDraftUpload draft)
        {
            var fields = new string[MailDraftUpload.FieldCount];
            for (int i = 0; i < fields.Length; i++)
            {
                if (!send.IsChunked(i))
                    fields[i] = send.Chunk(i) ?? "";
                else if (draft == null || !draft.TryRead(i, out fields[i]))
                {
                    OnMalformedSend(character);
                    return;
                }
            }

            string to = fields[0], subject = fields[1], body = fields[2];
            MailOob.Outgoing oob = MailOob.ParseOutgoing(fields[3]);
            if (oob.Invalid)
            {
                OnMalformedSend(character);
                return;
            }
            var addresses = oob.Recipients.Count > 0 ? oob.Recipients.AsEnumerable()
                : to.Split(new[] { ',', ';', ' ' }, StringSplitOptions.RemoveEmptyEntries);

            var recipients = new List<uint>();
            bool toBot = false;
            string undeliverable = "The message had no recipient.";
            string world = serverName();
            var messages = new List<MailMessage>();
            var changedCash = new Dictionary<uint, uint>();
            var slots = new List<ushort>();
            try
            {
                foreach (string address in addresses.Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    if (!MailPackets.TryLocalRecipient(address, world, out string handle))
                    {
                        undeliverable = "Use a valid recipient address on " + world + ".";
                        throw new Refusal(MailPackets.RecipientUnknown);
                    }
                    if (BotEnabled && string.Equals(handle, BotHandle, StringComparison.OrdinalIgnoreCase))
                    {
                        toBot = true;
                        continue;
                    }
                    uint recipient = host.CharIdByHandle(handle);
                    if (recipient == 0)
                    {
                        undeliverable = "There is no one called " + handle + ".";
                        throw new Refusal(MailPackets.RecipientUnknown);
                    }
                    if (!recipients.Contains(recipient)) recipients.Add(recipient);
                }
                if (recipients.Count == 0 && !toBot) throw new Refusal(MailPackets.RecipientUnknown);

                uint now = clock();
                string senderHandle = host.HandleOf(character);
                string sender = MailPackets.Address(world, senderHandle);
                string bot = toBot ? MailPackets.Address(world, BotHandle) : null;
                bool attachments = oob.Info > 0 || oob.Items.Count > 0;
                if (attachments)
                {
                    if (host.IsTrading(character))
                        throw new Refusal(MailPackets.BadData, "You cannot send mail with items or information while trading.");
                    if (host.IsDead(character))
                        throw new Refusal(MailPackets.BadData, "You cannot send mail with items or information right now.");
                }
                if (attachments && (recipients.Count + (toBot ? 1 : 0) != 1 ||
                    oob.Items.Count > MaxAttachments || oob.Items.Any(item => !item.FromPersonalInventory || item.Slot < 0 ||
                        item.Slot > MyWorldDbAccess.LastBagSlot) ||
                    oob.Items.Select(item => item.Slot).Distinct().Count() != oob.Items.Count))
                    throw new Refusal(MailPackets.BadData);

                using var transfer = beginTransfer();
                var cash = new Dictionary<uint, long>();
                // Taking the character rows in ID order also serializes inbox capacity checks.
                foreach (uint id in recipients.Append(character).Distinct().OrderBy(id => id))
                {
                    long balance = transfer.ReadCash(id);
                    if (balance < 0) throw new Refusal(MailPackets.BadData);
                    cash.Add(id, balance);
                }
                foreach (uint recipient in recipients)
                {
                    if (recipient != character && transfer.RecipientIgnores(recipient, senderHandle))
                        throw new Refusal(MailPackets.Ignoring,
                            "A recipient is ignoring you. Your items and information were kept.");
                    if (transfer.InboxCount(recipient) >= MailPackets.InboxLimit)
                        throw new Refusal(MailPackets.InboxFull,
                            "The recipient's inbox is full. Your items and information were kept.");
                }

                var items = new List<MailItem>();
                if (oob.Items.Count > 0)
                {
                    var bag = transfer.ReadBag(character).ToLookup(row => (int)row.Slot, row => row.Item);
                    foreach (var attachment in oob.Items)
                    {
                        if (host.IsMissionItemSlot(character, (ushort)attachment.Slot))
                            throw new Refusal(MailPackets.BadData, "Mission items cannot be attached to mail.");
                        var matches = bag[attachment.Slot].ToArray();
                        if (matches.Length != 1 || matches[0].Goid == 0) throw new Refusal(MailPackets.BadData);
                        if (DataMining.IsNonTradeable(matches[0].Goid))
                            throw new Refusal(MailPackets.BadData, "This item cannot be attached to mail.");
                        items.Add(matches[0]);
                        slots.Add((ushort)attachment.Slot);
                    }
                }
                if (oob.Info > cash[character]) throw new Refusal(MailPackets.BadData);
                if (oob.Info != 0 && !toBot && recipients[0] != character)
                {
                    uint recipient = recipients[0];
                    if (cash[recipient] + oob.Info > int.MaxValue) throw new Refusal(MailPackets.BadData);
                    changedCash.Add(character, (uint)(cash[character] - oob.Info));
                    changedCash.Add(recipient, (uint)(cash[recipient] + oob.Info));
                }

                foreach (ushort slot in slots) transfer.RemoveItem(character, slot);
                foreach (var balance in changedCash) transfer.SetCash(balance.Key, balance.Value);
                foreach (uint recipient in recipients)
                    messages.Add(new MailMessage { OwnerCharId = recipient, Sender = sender, SentTime = now,
                        Subject = subject, Body = body, Items = items });
                if (toBot)
                    messages.Add(new MailMessage { OwnerCharId = character, Sender = bot, SentTime = now,
                        Subject = "RE: " + subject, Body = "MailBot got your message:\n\n" + body, Items = items });
                foreach (var message in messages) transfer.AddMessage(message);
                transfer.Commit();
            }
            catch (Refusal error)
            {
                if (error.Notice != null)
                    Notice(character, error.Notice);
                else if (error.Status == MailPackets.BadData)
                    Notice(character, "Mail could not be sent. Check the attached items and information.");
                host.Send(character, MailPackets.BuildSendResult(0, error.Status));
                if (error.Status == MailPackets.RecipientUnknown)
                {
                    Deliver(SystemMessage(character, "Message Undeliverable",
                        "Your message \"" + subject + "\" to " + to + " could not be delivered. " + undeliverable));
                }
                return;
            }
            catch (Exception error) when (error is DbException || error is InvalidOperationException || error is OverflowException)
            {
                Output.WriteDebugLog($"[MAIL] Send rolled back char={character}: {error.Message}");
                Notice(character, "Could not send the mail. Check your attachments and information before retrying.");
                host.Send(character, MailPackets.BuildSendResult(0, MailPackets.BadData));
                return;
            }

            foreach (ushort slot in slots) host.Send(character, ServerPackets.BuildInventoryItemDelete(slot));
            if (changedCash.TryGetValue(character, out uint senderCash)) host.PublishCash(character, senderCash);
            foreach (var message in messages.Take(recipients.Count))
            {
                Notify(message);
                if (message.OwnerCharId != character && changedCash.TryGetValue(message.OwnerCharId, out uint cash))
                    host.PublishCash(message.OwnerCharId, cash);
            }
            host.Send(character, MailPackets.BuildSendResult(recipients.Count > 0 ? messages[0].Id : 0, MailPackets.Success));
            if (toBot) Notify(messages[messages.Count - 1]);
            Output.WriteDebugLog($"[MAIL] Sent char={character} recipients={recipients.Count} items={slots.Count} info={oob.Info}");
        }

        private void Notice(uint character, string text) =>
            host.Send(character, ServerPackets.BuildSystemChatMessage(text, "BROADCAST"));

        internal void OnMalformedSend(uint character)
        {
            Notice(character, "The mail data was incomplete. Reopen the compose window and retry.");
            host.Send(character, MailPackets.BuildSendResult(0, MailPackets.BadData));
        }

        internal void OnMalformedClaim(uint character)
        {
            Notice(character, "The attachment request was incomplete. Open the message again and retry.");
            host.Send(character, MailPackets.BuildStatus(0xfd, MailPackets.BadData));
        }

        public MailMessage SystemMessage(UInt32 charId, string subject, string body, List<MailItem> items = null)
        {
            return new MailMessage
            {
                OwnerCharId = charId,
                Sender = SystemAddress,
                Category = MailPackets.CategorySystem,
                SentTime = clock(),
                Subject = subject,
                Body = body,
                Items = items ?? new List<MailItem>()
            };
        }

        /// <summary>Stores a new message and tells its owner, if online: 81 ed with Notification set (retail's
        /// "Message Undeliverable" arrived that way).</summary>
        public void Deliver(MailMessage message)
        {
            message.Status = MailPackets.StatusNew;
            store.Add(message);
            Notify(message);
        }

        private void Notify(MailMessage message) => host.Notify(message);

        internal MailMessage FindLoginNotice(uint charId, Func<string, bool> ignores) =>
            store.ListNewHeaders(charId).FirstOrDefault(message => !ignores(MailPackets.HandleOf(message.Sender)));
    }

    /// <summary>The live world behind MailService.</summary>
    public class WorldMailHost : IMailHost
    {
        public UInt32 CharIdByHandle(string handle) => Store.dbManager.WorldDbHandler.GetCharIdByHandle(handle);

        public string HandleOf(UInt32 charId)
        {
            WorldClient client = SocialHandler.FindOnlineByCharId(charId);
            if (client != null)
            {
                return SocialHandler.HandleOf(client);
            }
            return MySqlMailStore.HandleByCharId(charId) ?? charId.ToString();
        }

        public void Send(UInt32 charId, params byte[][] records)
        {
            WorldClient client = MailClient(charId);
            if (client != null)
            {
                lock (client.messageQueue.RPCMessagesQueue.SyncRoot)
                    foreach (byte[] record in records)
                        client.messageQueue.addRpcMessage(record);
                client.FlushQueue();
            }
        }

        public void Notify(MailMessage message)
        {
            WorldClient client = MailClient(message.OwnerCharId);
            if (client == null) return;

            var publication = new AbilityAcquisition.Publication(client);
            lock (publication.Data.MailNotificationSync)
            {
                if (publication.Character != message.OwnerCharId || publication.Data.LoginMailNotice == message.Id ||
                    !publication.Publish(client, MailPackets.BuildHeader(message, false, true))) return;
                // A live delivery before readiness already lights the phone. Conversely, if readiness
                // found this row after its commit, the matching live delivery must not announce it twice.
                publication.Data.LoginMailNotice ??= 0;
            }
            client.FlushQueue();
        }

        internal static bool IsDeadClient(WorldClient client) =>
            client?.playerData != null &&
            (client.playerData.isDead || client.playerData.duelDeath || client.playerData.isJackoutInProgress);

        internal static bool IsMissionItemSlot(WorldClient client, ushort slot)
        {
            if (client?.playerData == null) return false;
            lock (client.playerData.missionSync)
            {
                return client.playerData.missionProgress?.itemSlots?.ContainsValue(slot) == true;
            }
        }

        public bool IsDead(UInt32 charId) => IsDeadClient(MailClient(charId));

        public bool IsTrading(UInt32 charId) => TradeHandler.HasActiveSession(MailClient(charId));

        public bool IsMissionItemSlot(UInt32 charId, ushort slot) => IsMissionItemSlot(MailClient(charId), slot);

        public void PublishCash(uint charId, uint cash)
        {
            WorldClient client = MailClient(charId);
            if (client == null) return;
            var publication = new AbilityAcquisition.Publication(client);
            if (publication.Character == charId && publication.PublishPurchase(client, cash,
                ServerPackets.BuildInfoCurrent(cash, MarketplacePackets.InfoReasonMarketplace)))
                client.FlushQueue();
        }

        private static WorldClient MailClient(uint charId)
        {
            lock (WorldServer.Clients)
                return WorldServer.Clients.Values.FirstOrDefault(client => client != null && client.Alive &&
                    client.playerData != null && client.playerData.getCharID() == charId &&
                    (client.playerData.getOnWorld() || client.playerData.DistrictIsLA()));
        }
    }

    /// <summary>RpcManager's entry points for the mail records (client 81 ab, 81 ac, 81 e5, 81 ea, 81 f0, 81 f4,
    /// 81 f6, 81 f8, 81 fa, 81 fc, 81 fe).</summary>
    public static class MailHandler
    {
        private static MailService service;
        private static readonly object InitLock = new object();

        public static MailService Service
        {
            get
            {
                lock (InitLock)
                {
                    if (service == null)
                    {
                        var store = new MySqlMailStore();
                        service = new MailService(store, new WorldMailHost(), store.BeginTransfer, () => ChatAddress.WorldName)
                        {
                            BotEnabled = Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS") == "1"
                        };
                    }
                    return service;
                }
            }
            set
            {
                lock (InitLock)
                {
                    service = value;
                }
            }
        }

        private static UInt32 CharId(WorldClient client) => client.playerData.getCharID();

        internal static void LoadingComplete(WorldClient client, byte[] request)
        {
            if (request.Length != 1 || request[0] != 1) return;
            var publication = new AbilityAcquisition.Publication(client);
            var data = publication.Data;
            if (publication.Character == 0 || !data.getOnWorld() || data.DistrictIsLA() || data.worldChangePending) return;

            lock (data.MailNotificationSync)
            {
                if (data.LoginMailNotice.HasValue) return;
                MailMessage message;
                try
                {
                    message = Service.FindLoginNotice(publication.Character, handle => IgnoreFilter.Ignores(client, handle));
                }
                catch (DbException error)
                {
                    Output.WriteDebugLog($"[MAIL] Login notice unavailable char={publication.Character}: {error.Message}");
                    return;
                }
                if (message == null)
                {
                    data.LoginMailNotice = 0;
                    return;
                }
                if (!publication.Publish(client, MailPackets.BuildHeader(message, false, true))) return;
                data.LoginMailNotice = message.Id;
                Output.WriteDebugLog($"[MAIL] Login notice char={publication.Character} id={message.Id}");
            }
            client.FlushQueue();
        }

        private static void Unreadable(string what, byte[] data)
        {
            Output.WriteDebugLog("[MAIL] Unreadable " + what + ": " + StringUtils.bytesToString(data));
        }

        public static void Handle(WorldClient client, int header, byte[] data)
        {
            if (client?.playerData == null || client.playerData.worldChangePending) return;
            UInt32 charId = CharId(client);
            var player = client.playerData;
            var draft = player.PendingMailDraft;
            if (draft != null && !draft.IsCurrent(player.worldGeneration))
                player.PendingMailDraft = draft = null;
            try
            {
                switch (header)
                {
                    case (int)RPCRequestHeader.CLIENT_LONG_STRING_HEADER:
                        if (MailRequests.TryParseChunkHeader(data, out var chunkHeader))
                        {
                            draft ??= player.PendingMailDraft = new MailDraftUpload(player.worldGeneration);
                            draft.Begin(chunkHeader);
                        }
                        else
                        {
                            player.PendingMailDraft = null;
                            Unreadable("81 ab", data);
                        }
                        break;
                    case (int)RPCRequestHeader.CLIENT_LONG_STRING_CHUNK:
                        if (!MailRequests.TryParseChunk(data, out byte[] chunk)) Unreadable("81 ac", data);
                        draft?.Append(chunk);
                        break;
                    case (int)RPCRequestHeader.CLIENT_MAIL_SEND:
                        player.PendingMailDraft = null;
                        if (MailRequests.TryParseSend(data, out var send)) Service.OnSend(charId, send, draft);
                        else Service.OnMalformedSend(charId);
                        break;
                    case (int)RPCRequestHeader.CLIENT_MAIL_GET_HEADERS:
                        if (MailRequests.TryParseHeaderRequest(data, out var request)) Service.OnHeaderRequest(charId, request);
                        else Unreadable("81 ea", data);
                        break;
                    case (int)RPCRequestHeader.CLIENT_MAIL_READ:
                        if (MailRequests.TryParseId(data, out UInt32 readId)) Service.OnRead(charId, readId);
                        break;
                    case (int)RPCRequestHeader.CLIENT_MAIL_SET_STATUS:
                        if (MailRequests.TryParsePair(data, out UInt32 id, out UInt32 status)) Service.OnSetStatus(charId, id, status);
                        break;
                    case (int)RPCRequestHeader.CLIENT_MAIL_CHANGE_ALL_STATUS:
                        if (MailRequests.TryParsePair(data, out UInt32 oldStatus, out UInt32 newStatus)) Service.OnChangeAll(charId, oldStatus, newStatus);
                        break;
                    case (int)RPCRequestHeader.CLIENT_MAIL_CLASSIFY:
                        if (MailRequests.TryParseClassify(data, out var classify)) Service.OnClassify(charId, classify);
                        else Unreadable("81 f8", data);
                        break;
                    case (int)RPCRequestHeader.CLIENT_MAIL_DELETE_OLDER:
                        if (MailRequests.TryParseDeleteOlder(data, out var older)) Service.OnDeleteOlder(charId, older);
                        else Unreadable("81 fa", data);
                        break;
                    case (int)RPCRequestHeader.CLIENT_MAIL_TAKE_ATTACHMENTS:
                        if (MailRequests.TryParseTake(data, out var take)) Service.OnTake(charId, take);
                        else Service.OnMalformedClaim(charId);
                        break;
                    case (int)RPCRequestHeader.CLIENT_MAIL_DELETE:
                        if (MailRequests.TryParseId(data, out UInt32 deleteId)) Service.OnDelete(charId, deleteId);
                        break;
                }
            }
            catch (Exception e)
            {
                Output.WriteDebugLog("[MAIL] " + header.ToString("x") + " failed: " + e.Message);
            }
        }

        /// <summary>Dev command ?mailbot: a message from MailBot with a Code Bit 1 attached, to test reading,
        /// the new-mail notice and taking attachments with one client.</summary>
        public static void SendBotMail(WorldClient client, string text)
        {
            UInt32 charId = CharId(client);
            MailMessage message = new MailMessage
            {
                OwnerCharId = charId,
                Sender = ChatAddress.Of(MailService.BotHandle),
                Category = MailPackets.CategoryPlayer,
                SentTime = (UInt32)DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                Subject = string.IsNullOrWhiteSpace(text) ? "Hello from MailBot" : text,
                Body = "This message was sent by ?mailbot. It carries a Code Bit 1: take it from the attachments.\n" +
                       "Mail sent to MailBot comes back as a reply.",
                Items = new List<MailItem> { new MailItem { Goid = NpcLoot.CodeBit1, Purity = 0, Count = 1 } }
            };
            Service.Deliver(message);
        }
    }
}
