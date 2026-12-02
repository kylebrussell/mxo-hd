using System;
using System.Collections.Generic;
using System.Collections;
using System.Text;
using hds.world.Structures;

namespace hds.databases.interfaces{
    
    public interface IWorldDBHandler
    {
        CraftingRequests.WrittenCode WriteRecipeCode(uint character, CraftingRequests.Compile request, long cost, long requiredInfo);
        OrdinaryItemCode.Entry GetOrdinaryItemCode(UInt32 character, UInt16 slot);
        ClientActionRequests.Materialized MaterializeOrdinaryItemCode(UInt32 character, OrdinaryItemCode.Entry source, byte? tool, long cost, bool contestWon = true);
        PrisonDevices.Owned ReadPrisonDevice(uint character, ushort slot);
        bool MovePrisonDevice(uint character, PrisonDevices.Owned expected, ushort destination);
        List<LocalSupport.Ticket> SupportTickets(UInt32 character);
        List<LocalSupport.Comment> SupportTicketComments(UInt32 character, UInt32 ticketId);
        UInt32 SaveSupportTicket(UInt32 character, string handle, UInt32 ticket, string text, bool cancel);
        UInt32 SaveBugReport(UInt32 character, string handle, string text);
        UInt32 FindSupportGroup(string name, bool faction);
        ClientActionRequests.Materialized MaterializeStoredCode(UInt32 character, UInt16 sourceSlot, UInt32 goid, long cost, bool allowOrdinaryItemCode = false);
        UInt32 GetCharIdByHandle(string handle);
        Hashtable GetCharInfo (UInt32 charId);

        void SetReputation(UInt32 charId, string reputationColumn, int value);
        void SetOrgId(UInt32 charId, int orgId);
        void SetPvpFlag(UInt32 charId, bool flagged);
        Hashtable GetCharInfoByHandle(string handle);
        Hashtable GetCharInfoById(UInt32 charId);
        UInt32 GetUserIdForCharId(byte[] charIdHex);
        string GetPathForDistrictKey(string key);
        void AddFriend(UInt32 charId, UInt32 friendId);
        void RemoveFriend(UInt32 charId, UInt32 friendId);
        ArrayList FetchPlayersWhoAddedMeToBuddylist(UInt32 charId);
        ArrayList FetchFriendList(UInt32 charId);
        Faction FetchFaction(UInt32 factionId);
        bool IsHandleCaptainOfACrew(string handle);
        UInt32 createFaction(string factionname, Crew masterCrew, Crew secondCrew);
        (uint Cash, string Refusal) TransferGroupMoney(uint character, byte type, uint groupId, uint amount, bool deposit);
        Crew GetCrewData(UInt32 crewId);
        List<CrewMember> GetCrewMembersForCrewId(UInt32 crewId);
        (uint FactionId, uint Refusal) AdmitCrewMember(uint crew, uint inviter, uint invitee,
            bool inviterIsBot, bool inviteeIsBot, string foundingName);
        (uint FactionId, CrewMember Successor, bool FactionLeaderChanged, bool Archived, bool ClearedFirstMate, string Refusal) LeaveCrew(uint crew, uint member);
        (bool Removed, bool ClearedFirstMate) EjectCrewMember(uint captain, uint crew, uint member);
        (uint FactionId, bool ClearedFirstMate)? TransferCrewCaptain(uint crew, uint captain, uint replacement,
            bool captainIsBot, CrewMember botReplacement);
        bool AdmitCrewToFaction(uint captain, uint crew, uint inviter, uint faction);
        bool EjectCrewFromFaction(uint captain, uint captainCrew, uint faction, uint targetCrew);
        string LeaveFaction(uint captain, uint crew, uint faction);
        void DeleteCrew(UInt32 crewId);

        void updateLocationByHL(UInt16 district, UInt16 hardline);
        List<UInt16> GetHardlineIdsForDistrict(UInt16 district);
        UInt16 GetNearestHardline(UInt16 district, double x, double z);
        List<UInt16> GetUploadedHardlines(UInt32 charId, UInt16 district);
        bool AddUploadedHardline(UInt32 charId, UInt16 district, UInt16 hardline);
        /// <summary>Dev fixture only (?progression unsync): forgets one discovered hardline. True when a row was removed.</summary>
        bool RemoveUploadedHardline(UInt32 charId, UInt16 district, UInt16 hardline);
        void updateSourceHlForObjectTracking(UInt16 sourceDistrict, UInt16 sourceHl, UInt32 lastObjectId);
        void SetPlayerValues();
        void SetRsiValues();
        (int[] Rsi, int Remaining) ConsumeRsiPill(uint charId, ushort slot, uint goid);
        int ConsumeOwnedBagItem(uint charId, ushort slot, uint goid);
        void SetOnlineStatus(UInt32 charId, ushort isOnline);
        void ResetOnlineStatus();
        void SavePlayer(WorldClient client);
        void SaveExperience(WorldClient client, long exp);
        void SaveInfo(WorldClient client, long exp);
        CentralStorage.Receipt MoveCentralStorage(uint character, CentralStorage.Move move);
        CentralStorage.Receipt MoveCentralStorageStack(uint character, ushort source, ushort dest, uint? splitAmount);
        CodeStorage.UploadPlan UploadCodeStacks(uint character);
        StackMoves.Receipt SplitBagStack(uint character, StackMoves.Split split);
        StackMoves.Receipt MergeBagStack(uint character, StackMoves.Merge merge);
        TradeItem GetTradeItem(uint character, byte slot);
        TradeSettlement SettleTrade(uint requester, TradeOffer requesterOffer, uint target, TradeOffer targetOffer);
        void EnsureVendorBuyback();
        (ushort Slot, int Count, uint Cash, uint Price) PurchaseVendorItem(uint character, uint goid);
        VendorBuyback.Result SellVendorItem(uint character, ushort slot, string session, uint vendor);
        VendorBuyback.Result BuyBackVendorItem(uint character, string session, uint vendor);
        AbilityAcquisition.Receipt AcquireAbility(UInt32 character, UInt32 goid, UInt32 price, UInt16? bagSlot = null, UInt16? archiveSlot = null, UInt16[] reserved = null);
        InventoryPayout ExchangeInventoryForInfo(UInt32 character, UInt16 slot, UInt32 expectedGoid, int expectedCount, UInt32 quote);
        InventoryPayout RecycleStorageCode(UInt32 character, UInt16 slot, out UInt32 status);

        AbilityMemory.Result CommitAbilityLoadout(uint charId, IReadOnlyList<AbilityProgression.LoadoutEntry> entries, bool unload, int characterLevel);
        void UpdateAbilityLoadOut(List<UInt16> abilitySlots, uint loaded);

        UInt16 GetCurrentAbilityLevel(Int32 abilityGoId, UInt32 charId);
        /// <summary>The level of that ability in that slot, or null if the character has no such ability there.</summary>
        int? GetAbilityLevelAtSlot(UInt32 charId, UInt16 slot, Int32 abilityGoId);
        void SetAbilityLevel(UInt32 charId, UInt16 slot, int level);
        AbilityTraining.Result TrainOwnedAbility(uint character, AbilityProgression.UpgradeRequest request);
        bool HasAbility(UInt32 charId, Int32 abilityGoId);
        void AddAbility(UInt32 charId, UInt16 slot, Int32 abilityGoId, int level);
        void SaveLevel(UInt32 charId, int level, UInt16 health, UInt16 maxHealth, UInt16 innerStrength, UInt16 maxInnerStrength);
        Dictionary<byte, UInt16> GetCharacterAttributes(UInt32 charId);
        void SetCharacterAttribute(UInt32 charId, byte attribute, UInt16 value);
        AttributeAllocation.Result AllocateAttributes(UInt32 character, System.Collections.Generic.IReadOnlyList<CharacterAttributes.Raise> raises);
        //NEW
        void UpdateInventorySlot(UInt16 sourceSlot, UInt16 destSlot, UInt32 charId);
        bool MoveInventorySlots(uint character, ushort source, ushort destination);
        (uint Goid, ushort BagSlot, ushort DisplacedSlot, string Refusal) MoveWeapon(uint character, byte bagSlot, bool equip);
        (uint Goid, ushort WornSlot, ushort BagSlot, ushort DisplacedSlot, int[] Rsi, string Refusal) MoveClothing(
            uint character, byte source, byte destination, bool equip);
        (uint Cash, uint Credited, (int Index, ushort Slot, int Count, bool Added)[] Items) ClaimCorpseLoot(
            uint character, uint information, System.Collections.Generic.IReadOnlyList<uint> items, IReadOnlyList<byte> instances = null);
        UInt16 GetFirstNewSlot();
        System.Collections.Generic.HashSet<int> GetCompletedMissions(UInt32 charId);
        void SaveMissionCompleted(UInt32 charId, int missionId);
        void EnsureMissionPersistence();
        string LoadActiveMission(UInt32 charId);
        MissionCompletion CompleteActiveMission(UInt32 charId, string expected, UInt32 experience, UInt32 info);
        MissionAccountUpdate CommitActiveMission(UInt32 charId, string expected, string next, UInt16 fromSlot = 0, UInt16 toSlot = 0);
        void AddItemToInventory(UInt16 slotId, UInt32 itemGoID);
        /// <summary>One item with its instance descriptor (purity and stability in the top byte; 0 for a plain item).</summary>
        void AddItemToInventory(UInt16 slotId, UInt32 itemGoID, UInt32 purity);
        void RemoveItemAtInventorySlot(UInt16 slotId, UInt32 charId);
        bool TrySetBackground(uint charId, string background);
        UInt32 GetItemGOIDAtInventorySlot(UInt16 slotId);
        List<Crafting.InventoryItem> GetInventoryItems(UInt32 charId);
        /// <summary>Every inventory row as (slot, goid, stored descriptor), for the dev ?iteminfo command.</summary>
        List<(UInt16 Slot, UInt32 Goid, UInt32 Purity)> GetInventoryDescriptors(UInt32 charId);
        void SetInventoryCount(UInt16 slotId, UInt32 charId, int count);
        void EnsureTransactionalInventory();
        CollectorExchange ExchangeCollectorItems(UInt32 charId, UInt32 requiredItem, int quantity, UInt32 rewardItem, bool uniqueReward = false);
        void AddItemToInventory(UInt16 slotId, UInt32 itemGoID, int count);
        List<CodeStorage.Entry> GetCodeStorage(UInt32 charId);
        void SetCodeStorageCount(UInt32 charId, UInt16 slot, int count);
        HashSet<UInt32> GetLearnedRecipes(UInt32 charId);
        Crafting.DecompileResult DecompileItem(uint charId, ushort slot, byte toolSlot, uint expectedGoid,
            bool knownByDefault, IReadOnlyList<uint> recovered);
        (float Factor, double At) GetDeathPenalty(UInt32 charId);
        void SaveDeathPenalty(UInt32 charId, float factor, double at);
        void RemoveCodeStorage(UInt32 charId, UInt16 slot);
        /// <summary>Known-abilities slots (below 0x208) an ability or stored code holds: central storage's occupied slots.</summary>
        void UpdateRsiPartValue(string part, uint value, UInt32 charId);
        bool IsSlotinUseByItem(UInt16 slotId);

        bool IsCrewNameAvailable(string crewName);
        void AddCrew(string crewName, string masterHandle);
        UInt16 GetCrewMemberCountByCrewName(string crewName);
        UInt32 GetCrewIdByCrewMasterHandle(string playerHandle);
        UInt32 GetCrewIdByInviterHandle(string playerHandle);

        string GetFactionNameById(UInt32 factionId);

        // Social groups (parameterized; names may contain quotes)
        bool CrewNameExists(string crewName);
        (uint CrewId, uint Refusal) FoundCrew(uint founder, uint invitee, bool inviteeIsBot, string name, byte org);
        void SetCrewCaptain(UInt32 crewId, UInt32 charId, string handle);
        (uint FactionId, string Refusal) DisbandCrew(uint crew, uint captain);
        bool DisbandFaction(uint leader, uint faction);
        (uint FactionId, uint Refusal) FoundFaction(uint founder, uint crew, string name);
        bool ChangeCrewFirstMate(uint crew, uint captain, uint target, bool captainIsBot, bool targetIsBot);
        (uint Status, ushort Rank) ChangeFactionRank(uint captain, uint crew, uint faction, uint targetCrew, bool promote);
    }
}
