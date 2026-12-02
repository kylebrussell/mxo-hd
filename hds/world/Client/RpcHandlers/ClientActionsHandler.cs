using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using hds.shared;

namespace hds
{
    public static class ClientActionsHandler
    {
        private static readonly object SupportSync = new object();
        public static void Notice(WorldClient client, string text) => new ServerPackets().sendSystemChatMessage(client, text, "SYSTEM");

        /// <summary>Seconds between accepted /stuck requests for one character (local policy).</summary>
        public const int StuckCooldownSeconds = 300;
        private const int StuckPruneThreshold = 64;
        private static readonly Dictionary<uint, double> lastStuck = new Dictionary<uint, double>();

        internal static int StuckCooldownCount
        {
            get { lock (lastStuck) return lastStuck.Count; }
        }

        internal static void ClearStuckCooldownsForTesting()
        {
            lock (lastStuck) lastStuck.Clear();
        }

        internal static void RecordStuckCooldownForTesting(uint character, double at)
        {
            lock (lastStuck)
            {
                lastStuck[character] = at;
            }
        }

        internal static void PruneExpiredStuckCooldowns(double now)
        {
            lock (lastStuck)
            {
                PruneExpiredStuckCooldownsLocked(now);
            }
        }

        private static void PruneExpiredStuckCooldownsLocked(double now)
        {
            List<uint> expired = null;
            foreach (KeyValuePair<uint, double> kv in lastStuck)
            {
                if (now - kv.Value >= StuckCooldownSeconds)
                {
                    expired ??= new List<uint>();
                    expired.Add(kv.Key);
                }
            }
            if (expired != null)
            {
                for (int i = 0; i < expired.Count; i++)
                {
                    lastStuck.Remove(expired[i]);
                }
            }
        }

        /// <summary>
        /// 81 55 (no fields) is /stuck: the stock client sends it only after its own local stuck test passes
        /// (CLIENT-ACTIONS-FOLLOWTHROUGH.md). Retail's server recovery is not recovered, so this is a local policy:
        /// a living, in-world player out of combat is sent to the Loading Area through the same 80 fd ... 01 00
        /// exit the hardline booth uses (the client confirms with 80 fe 01), from where any known hardline returns
        /// them to the city. Once per five minutes per character; refusals explain themselves.
        /// </summary>
        public static void Stuck(WorldClient client, byte[] body, double now)
        {
            if (client?.playerData == null || body == null || body.Length != 0) return;
            var data = client.playerData;
            string refusal = data.DistrictIsLA() ? "You are already in the Loading Area. Choose a known hardline to return to the city." :
                data.isDead || data.duelDeath ? "Use Reconstruct to return to the Loading Area." :
                !data.getOnWorld() || data.worldChangePending || data.waitForRPCShutDown || data.isJackoutInProgress ? "You are already leaving this area." :
                data.duelId != 0 || CombatManager.GetHandler(client).isCombatRunning ? "You cannot use /stuck while in combat." : null;
            uint character = data.getCharID();
            if (refusal == null)
                lock (lastStuck)
                {
                    if (lastStuck.Count >= StuckPruneThreshold)
                    {
                        PruneExpiredStuckCooldownsLocked(now);
                    }
                    if (lastStuck.TryGetValue(character, out double last) && now - last < StuckCooldownSeconds)
                        refusal = "You can use /stuck again in " + (int)Math.Ceiling(StuckCooldownSeconds - (now - last)) + " seconds.";
                    else lastStuck[character] = now;
                }
            if (refusal != null)
            {
                Notice(client, refusal);
                client.FlushQueue();
                return;
            }
            Output.WriteLine("[STUCK OURS] character " + character + " sent to the Loading Area");
            Notice(client, "Local /stuck: returning you to the Loading Area. Choose a known hardline there to return to the city.");
            client.messageQueue.addRpcMessage(ServerPackets.BuildJackoutToLoadingArea());
            client.FlushQueue();
        }

        public static void Afk(WorldClient client, byte[] body)
        {
            if (client?.playerData == null || client.playerInstance == null || body?.Length != 1 || body[0] > 1 ||
                !client.playerData.getOnWorld() || client.playerData.DistrictIsLA() || client.playerData.worldChangePending)
            {
                return;
            }
            client.playerInstance.AFK.setValue(body[0]);
            client.messageQueue.addObjectMessage(PlayerViewAttributes.BuildSelf((47, new[] { body[0] })), false);
            PvpFlag.ToWatchers(client, PlayerViewAttributes.Build((35, new[] { body[0] })));
            Notice(client, body[0] == 0 ? "You are no longer away." : "You are now away.");
            client.FlushQueue();
        }
        public static void Echo(WorldClient client, byte[] body)
        {
            byte[] echo = ClientActionRequests.Echo(body); if (echo != null) SocialHandler.Send(client, echo);
        }
        public static void Pill(WorldClient client, byte[] body)
        {
            if (client?.playerData == null || body?.Length != 2) return;
            ushort slot = BitConverter.ToUInt16(body, 0);
            if (slot < 1 || slot > 96) return;
            string lifecycleRefusal = InventoryHandler.GetConsumableRefusal(client, out bool ignoreSilently);
            if (ignoreSilently) return;
            uint goid = Store.dbManager.WorldDbHandler.GetItemGOIDAtInventorySlot(slot);
            if (ConsumableItems.TryGet(goid, out var pill))
            {
                if (lifecycleRefusal != null)
                {
                    client.messageQueue.addRpcMessage(AbilityRefusals.Encode(
                        new AbilityRefusals.Record(pill.AbilityId, AbilityRefusals.NoClientMessage)));
                    Notice(client, lifecycleRefusal);
                    client.FlushQueue();
                    return;
                }
                if (pill.Effect != ConsumableItems.Effect.AntiStun &&
                    ControlActions.Incapacitated(TimedEffects.ForPlayer(client).Effects)) return;
                new InventoryHandler().UseItem(slot, pill.AbilityId);
            }
            else
            {
                Notice(client, "That slot does not contain a usable pill.");
                client.FlushQueue();
            }
        }
        public static void CloseCollector(WorldClient client, byte[] body)
        {
            if (client?.playerData != null && body?.Length == 5 && body.All(b => b == 0)) client.playerData.activeCollector = null;
        }
        public static void CloseElevator(WorldClient client, byte[] body)
        {
            if (client?.playerData != null && body?.Length == 2) client.playerData.elevatorPanel = null;
        }
        public static void CloseVendor(WorldClient client, byte[] body)
        {
            if (client?.playerData != null && body?.Length == 5 && body[4] == 1)
            {
                client.playerData.activeVendor = null;
                client.playerData.activeVendorHasAnchor = false;
            }
        }
        public static void CloseContainer(WorldClient client, byte[] body)
        {
            if (body?.Length != 0) return;
            if (NpcLoot.AcknowledgeWindowClose(client)) return;
            //62087e20 writer-close also emits empty811a; never closes an unrelated compiler session.
            CraftingSession.End(client, ability: CraftingSession.WriterAbility);
            TutorialMission.Of(client)?.CloseContainer();
            lock (client.playerData.missionSync)
            {
                lock (client.playerData.loot) client.playerData.loot.Close();
                if (client.playerData.missionProgress != null)
                    foreach (var container in client.playerData.missionProgress.objects.Values)
                        container.lootOpen = container.putOpen = false;
            }
        }
        public static bool Dev(WorldClient client, string[] words)
        {
            if (words.Length == 0 || words[0] != "?clientactions") return false;
            if (Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS") != "1")
            { Notice(client, "?clientactions is a dev command (MXO_DEV_COMMANDS=1)."); return true; }
            string verb = words.Length > 1 ? words[1] : "help";
            string text = string.Join(" ", words.Skip(2));
            switch (verb)
            {
                case "afk": Afk(client, new byte[] { text == "1" ? (byte)1 : (byte)0 }); break;
                case "petition":
                    byte[] request = ClientActionRequests.String(ClientActionRequests.Packet(0xb0, 10), 6, text);
                    Support(client, 0x1b0, request.Skip(2).ToArray()); break;
                case "list": Support(client, 0x1b2, Array.Empty<byte>()); break;
                case "read":
                    if (uint.TryParse(text, out uint id)) Support(client, 0x1b4, BitConverter.GetBytes(id)); break;
                case "cancel":
                    if (uint.TryParse(text, out uint cancel))
                    {
                        var b = ClientActionRequests.Packet(0xb0, 10); ClientActionRequests.U32(b, 2, cancel); b[9] = 1;
                        Support(client, 0x1b0, ClientActionRequests.String(b, 6, "").Skip(2).ToArray());
                    }
                    break;
                case "kb": Support(client, 0x1b9, ClientActionRequests.String(ClientActionRequests.Packet(0xb9, 4), 2, text).Skip(2).ToArray()); break;
                case "pill": if (ushort.TryParse(text, out ushort slot)) Pill(client, BitConverter.GetBytes(slot)); break;
                case "vendor":
                    // Existing Mara tools-vendor fixture by default; "vendor <static id>" opens another stock (e.g. the
                    // ticket vendor 1263536001, docs/ITEM-SINGLETONS.md). Same stock/session path.
                    var vendorId = BitConverter.GetBytes(uint.TryParse(text, out uint chosenVendor) && chosenVendor != 0 ? chosenVendor : 98u);
                    new ObjectInteractionHandler().processVendorOpen(ref vendorId); break;
                case "snoop": Snoop(client, 0x157, BitConverter.GetBytes(PvpCombat.HandleOf(client,client)).Concat(new byte[]{1,1,1}).ToArray()); break;
                case "snoopcrew": case "snoopfaction":
                    byte op = verb == "snoopcrew" ? (byte)0x59 : (byte)0x5b;
                    var group = ClientActionRequests.Packet(op, 5);
                    Snoop(client, op == 0x59 ? 0x159 : 0x15b, ClientActionRequests.String(group, 3, text).Skip(2).ToArray()); break;
                default: Notice(client, "?clientactions afk 0|1; petition <text>; list; read <ticket>; cancel <ticket>; kb <search>; pill <slot>; vendor [static id]; snoop; snoopcrew <name>; snoopfaction <name>. Snoop still requires server-granted GM privileges."); break;
            }
            client.FlushQueue(); return true;
        }
        public static void Snoop(WorldClient client, int opcode, byte[] body)
        {
            if (client?.playerData == null || client.playerData.worldChangePending) return;
            // A login identity, never a GM flag/name/manager supplied by the request.
            if (!ClientActionRequests.TrustedGm(client.playerData.getCharID(), Environment.GetEnvironmentVariable("MXO_GM_CHARACTER_IDS")))
            { Notice(client, "Snoop requires server-granted GM privileges."); client.FlushQueue(); return; }
            var db = Store.dbManager.WorldDbHandler;
            if (opcode == 0x157)
            {
                if (body?.Length != 7 || body.Skip(4).Any(b => b > 1)) return;
                uint handle = BitConverter.ToUInt32(body, 0);
                WorldClient target = SocialHandler.OnlineWhere(c => PvpCombat.HandleOf(client, c) == handle && handle != 0).FirstOrDefault();
                if (target == null) { Notice(client, "No current player view for that handle."); client.FlushQueue(); return; }
                uint id = target.playerData.getCharID();
                Notice(client, "GM loadout " + SocialHandler.HandleOf(target) + " (" + id + "):");
                if (body[4] != 0) Notice(client, "Loaded abilities: " + string.Join(",", Store.dbManager.MarginDbHandler.LoadAbilities((int)id)
                    .Where(a => a.getLoaded()).Select(a => AbilityCatalog.IdOf(unchecked((uint)a.getAbilityID())))));
                if (body[5] != 0) foreach (var item in db.GetInventoryItems(id)) Notice(client, "Slot " + item.Slot + ": " + item.Goid + " x" + item.Count);
                if (body[6] != 0) lock (target.playerData.activeBuffs) Notice(client, "Active buffs: " + string.Join(",", target.playerData.activeBuffs.Keys));
            }
            else
            {
                // 621a5130 / 621b7d10: manager u8, name offset u16; five bytes including opcode.
                if (body == null || body.Length < 3 || !ClientActionRequests.ReadString(body, 1, 3, 64, out string name)) return;
                bool faction = opcode == 0x15b;
                uint id = db.FindSupportGroup(name, faction);
                if (id == 0) { Notice(client, "No such " + (faction ? "faction." : "crew.")); client.FlushQueue(); return; }
                if (faction)
                {
                    var group = db.FetchFaction(id);
                    if (group == null) { Notice(client, "No such faction."); client.FlushQueue(); return; }
                    Notice(client, "GM faction " + group.name + ": leader " + group.masterPlayerHandle + ", bank " + group.money);
                    foreach (var crew in group.crews) Notice(client, "Crew " + crew.crewName + ", rank " + crew.factionRank);
                }
                else
                {
                    var group = db.GetCrewData(id);
                    if (group == null) { Notice(client, "No such crew."); client.FlushQueue(); return; }
                    Notice(client, "GM crew " + group.crewName + ": captain " + group.characterMasterName + ", bank " + group.money);
                    foreach (var member in db.GetCrewMembersForCrewId(id)) Notice(client, "Member " + member.handle);
                }
            }
            client.FlushQueue();
        }

        public static void StoredCompile(WorldClient client, byte[] body)
        {
            lock (client.playerData.craftingSync)
            {
                var r = ClientActionRequests.ParseStoredCompile(body);
                if (r?.FromCrafting == true && OrdinaryItemCompile.TryStart(client, r)) return;
                byte result = 1;
                var db = Store.dbManager.WorldDbHandler;
                bool inLoadingArea = client.Alive && client.playerData.DistrictIsLA();
                if (r != null && !client.playerData.isDead && !client.playerData.duelDeath && !client.playerData.worldChangePending &&
                    (r.FromCrafting ? CraftingSession.Authorized(client, r.Tool) && !client.playerData.DistrictIsLA() && ControlActions.CanUseAbilities(client) &&
                        !CombatManager.GetHandler(client).isCombatRunning &&
                        CombatSelection.IsLoaded(969, Store.dbManager.MarginDbHandler.LoadAbilities((int)client.playerData.getCharID())) &&
                        db.GetInventoryItems(client.playerData.getCharID()).Any(i => i.Slot == r.Tool && i.Goid == 1271)
                        : inLoadingArea && r.Slot < 0x208))
                {
                    uint character = client.playerData.getCharID();
                    var sources = db.GetCodeStorage(character).Where(e => e.Slot == r.Slot).Take(2).ToArray();
                    if (sources.Length == 0 && inLoadingArea && OrdinaryItemCompile.TryCompileFromLoadingArea(client, r)) return;
                    if (sources.Length == 1 && sources[0].Count > 0 && sources[0].Count <= CodeStorage.MaxCount &&
                        (r.Item == sources[0].Goid || (inLoadingArea && r.Item == 0)))
                    {
                        result = CompileFlaggedCode(client, r, sources[0].Goid, inLoadingArea);
                    }
                }
                if (inLoadingArea && r?.FromCrafting != true)
                {
                    FinishLoadingAreaCompile(client, result);
                    return;
                }
                client.messageQueue.addRpcMessage(new byte[] { 0x61, result });
                if (result == 1) Notice(client, "This compile requires an owned supported item code, Code Bit or fragment and a valid Loading Area or Compile session.");
                client.FlushQueue();
            }
        }

        internal static void FinishLoadingAreaCompile(WorldClient client, byte result)
        {
            // Stock 61 dispatch updates the in-world Compiler only. On success the real
            // inventory records already release the Code Archive's pending cursor.
            if (result != 0)
                client.messageQueue.addRpcMessage(CentralStorage.BuildCursorRelease());
            client.messageQueue.addRpcMessage(new byte[] { 0x61, result });
            if (result != 0)
            {
                string notice = result switch
                {
                    3 => "Your inventory is full. Make room to compile this code.",
                    4 => "You do not have enough information to compile this code.",
                    _ => "This compile requires an owned supported item code, Code Bit or fragment and a valid Loading Area or Compile session."
                };
                client.messageQueue.addRpcMessage(ServerPackets.BuildSystemChatMessage(notice, "BROADCAST"));
            }
            client.FlushQueue();
        }

        private static byte CompileFlaggedCode(WorldClient client, ClientActionRequests.StoredCompile request, uint goid, bool inLoadingArea)
        {
            bool uploadable = CodeStorage.IsUploadable(goid);
            var item = CraftingRules.Find(goid);
            bool ordinary = inLoadingArea && !uploadable && OrdinaryItemCode.CanMaterialize(item);
            if ((!uploadable && !ordinary) || item == null) return 1;
            long cost = inLoadingArea ? CraftingRules.LoadingAreaCompileCost(item) :
                CraftingRules.InfoCost(item, CraftingHandler.Skill(client, 530));
            ClientActionRequests.Materialized transfer;
            try
            {
                transfer = Store.dbManager.WorldDbHandler.MaterializeStoredCode(client.playerData.getCharID(), request.Slot, goid, cost, ordinary);
            }
            catch (System.Data.Common.DbException ex)
            {
                Output.WriteDebugLog($"[COMPILE60] Flagged code transaction failed item={goid} slot={request.Slot}: {ex}");
                return 1;
            }
            if (inLoadingArea)
                Output.WriteDebugLog($"[COMPILE60] Loading Area item={goid} requestItem={request.Item} slot={request.Slot} result={transfer.Result} cost={cost} remaining={transfer.Remaining}");
            if (transfer.Result == 0)
            {
                client.messageQueue.addRpcMessage(transfer.Remaining == 0 ? CodeStorage.BuildRemove(request.Slot) :
                    CodeStorage.BuildUpdate(request.Slot, goid, transfer.Remaining));
                if (transfer.BagCount > 1) client.messageQueue.addRpcMessage(ItemStacks.BuildStackCount(transfer.Slot, transfer.BagCount));
                else new ServerPackets().sendInventoryItemAdd(transfer.Slot, goid, 0, 0, client);
                client.playerData.setInfo(transfer.Cash);
                new ServerPackets().SendInfoCurrent(client, (uint)transfer.Cash);
            }
            return transfer.Result;
        }

        /// <summary>The long-string field 0 (81 ab / 81 ac, kept by the mail upload) a chunked 81 ae or 81 b0 refers to.</summary>
        private static bool TakeLongText(WorldClient client, out string text)
        {
            text = null;
            var player = client.playerData;
            var draft = player.PendingMailDraft;
            player.PendingMailDraft = null;
            if (draft == null || !draft.IsCurrent(player.worldGeneration) || !draft.TryRead(0, out text)) return false;
            if (Encoding.UTF8.GetByteCount(text) <= 3500 && !string.IsNullOrWhiteSpace(text)) return true;
            text = null;
            return false;
        }

        /// <summary>
        /// 81 ae: CS Assist's new ticket or bug report. The answer is 81 af (Result u32 at2, zero success; TicketID at6;
        /// client.dll 0x62147c09 lays it out, 0x621b1350 consumes it). Only the local category and subcategory (81 b8) are
        /// accepted. A ticket joins the owner's list (at most ten open); a bug report goes to its own table and, as the
        /// stock client tells the player (string 0x0200018b), never appears in the ticket list.
        /// </summary>
        private static void NewTicket(WorldClient client, uint character, hds.databases.interfaces.IWorldDBHandler db, ClientActionRequests.NewTicket request)
        {
            string text = request?.Text;
            if (request != null && request.Chunked && !TakeLongText(client, out text)) request = null;
            bool known = request != null && request.Category == LocalSupport.CategoryId && request.Subcategory == LocalSupport.SubcategoryId;
            uint id = 0;
            bool saved = false, dbError = false;
            if (known && !string.IsNullOrWhiteSpace(text) && db != null)
            {
                try
                {
                    lock (SupportSync)
                    {
                        if (request.Bug) { id = db.SaveBugReport(character, SocialHandler.HandleOf(client), text); saved = id != 0; id = 0; }
                        else { id = db.SaveSupportTicket(character, SocialHandler.HandleOf(client), 0, text, false); saved = id != 0; }
                    }
                }
                catch (System.Data.Common.DbException error)
                {
                    Output.WriteDebugLog($"[SUPPORT] New {(request.Bug ? "bug" : "ticket")} failed char={character}: {error.Message}");
                    dbError = true;
                }
            }
            client.messageQueue.addRpcMessage(LocalSupport.NewTicketResult(saved ? 0u : 1u, id));
            Notice(client, dbError ? "Your report could not be saved right now. Please try again."
                : !saved ? (request?.Bug == true ? "Bug report not saved." : "Ticket not saved.") +
                    " Choose the listed category, write the details (at most 3500 UTF-8 bytes) and keep at most ten tickets open."
                : request.Bug ? "Bug report saved for this server's administrators. No external support service is contacted."
                : "Local ticket #" + id + " saved for this server's administrators. No external support service is contacted.");
        }

        public static void Support(WorldClient client, int opcode, byte[] body)
        {
            if (client?.playerData == null || client.playerData.worldChangePending) return;
            uint character = client.playerData.getCharID();
            var db = Store.dbManager?.WorldDbHandler;
            switch (opcode)
            {
                case 0x1ae:
                    NewTicket(client, character, db, ClientActionRequests.ParseNewTicket(body));
                    break;
                case 0x1b0:
                    var request = ClientActionRequests.ParsePetition(body);
                    if (request != null && request.Chunked && !TakeLongText(client, out request.Text)) request = null;
                    uint ticket = 0;
                    bool dbError = false;
                    if (request != null && (request.Cancel || !string.IsNullOrWhiteSpace(request.Text)) && db != null)
                    {
                        try
                        {
                            lock (SupportSync) ticket = db.SaveSupportTicket(character, SocialHandler.HandleOf(client), request.Ticket, request.Text, request.Cancel);
                        }
                        catch (System.Data.Common.DbException error)
                        {
                            Output.WriteDebugLog($"[SUPPORT] Save ticket failed char={character}: {error.Message}");
                            dbError = true;
                        }
                    }
                    client.messageQueue.addRpcMessage(LocalSupport.Acknowledge(ticket == 0 ? 1u : 0u, ticket == 0 ? request?.Ticket ?? 0 : ticket, request?.Cancel == true));
                    Notice(client, dbError
                        ? "Petition could not be saved right now. Please try again."
                        : ticket == 0
                            ? "Petition not saved. Use an owned open ticket and at most 3500 UTF-8 bytes; chunked submissions are not supported. Maximum ten open tickets."
                            : "Local petition #" + ticket + (request.Cancel ? " cancelled." : " saved for this server's administrators. No external support service is contacted."));
                    break;
                case 0x1b2:
                    if (body?.Length != 0) return;
                    List<LocalSupport.Ticket> tickets = new List<LocalSupport.Ticket>();
                    if (db != null)
                    {
                        try { tickets = db.SupportTickets(character); }
                        catch (System.Data.Common.DbException error)
                        {
                            Output.WriteDebugLog($"[SUPPORT] Ticket list failed char={character}: {error.Message}");
                        }
                    }
                    // A deleted (cancelled) ticket leaves the list, as CS Assist's Delete expects: the stock client allows a
                    // new ticket only while its list is empty (0x62093c40 tests the cached count against 1).
                    tickets = tickets.Where(t => !t.Cancelled).ToList();
                    client.messageQueue.addRpcMessage(LocalSupport.Header(null, tickets.Count > 0));
                    for (int i = 0; i < tickets.Count; i++) client.messageQueue.addRpcMessage(LocalSupport.Header(tickets[i], i + 1 < tickets.Count));
                    break;
                case 0x1b4:
                    if (body?.Length != 4) return;
                    uint id = BitConverter.ToUInt32(body, 0);
                    LocalSupport.Ticket found = null;
                    List<LocalSupport.Comment> comments = new List<LocalSupport.Comment>();
                    if (db != null)
                    {
                        try
                        {
                            found = db.SupportTickets(character).FirstOrDefault(t => t.Id == id);
                            if (found != null) comments = db.SupportTicketComments(character, found.Id);
                        }
                        catch (System.Data.Common.DbException error)
                        {
                            Output.WriteDebugLog($"[SUPPORT] Ticket detail failed char={character} id={id}: {error.Message}");
                        }
                    }
                    client.messageQueue.addRpcMessage(LocalSupport.Detail(found, id, (uint)comments.Count));
                    for (int i = 0; i < comments.Count; i++)
                        client.messageQueue.addRpcMessage(LocalSupport.CommentRecord(comments[i], i + 1 < comments.Count));
                    break;
                case 0x1b9:
                    if (!ClientActionRequests.ReadString(body, 0, 2, 200, out string query)) return;
                    var articles = LocalSupport.Search(query).ToList();
                    if (articles.Count == 0) client.messageQueue.addRpcMessage(LocalSupport.SearchResult(null, false));
                    for (int i = 0; i < articles.Count; i++) client.messageQueue.addRpcMessage(LocalSupport.SearchResult(articles[i], i + 1 < articles.Count));
                    break;
                case 0x1b7:
                    if (body?.Length != 0) return;
                    client.messageQueue.addRpcMessage(LocalSupport.Categories());
                    break;
                case 0x1bb:
                    if (!ClientActionRequests.ReadString(body, 0, 2, 100, out string articleId)) return;
                    client.messageQueue.addRpcMessage(LocalSupport.ArticleResult(LocalSupport.Articles.FirstOrDefault(a => a.Id == articleId)));
                    break;
                case 0x1bd:
                    if (body?.Length != 0) return;
                    client.messageQueue.addRpcMessage(ClientActionRequests.String(ClientActionRequests.Packet(0xbe, 9), 6, LocalSupport.Articles[0].Text));
                    break;
                default: return;
            }
            client.FlushQueue();
        }
    }
}
