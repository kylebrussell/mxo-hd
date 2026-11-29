using System;
using System.Collections.Generic;
using hds.shared;

namespace hds
{
    /// <summary>One marketplace listing (table <c>marketplace</c>).</summary>
    public class MarketListing
    {
        public UInt32 Id;
        /// <summary>The client's four-byte category tag as a little-endian u32, e.g. "IAPS" (pants) = 0x53504149.</summary>
        public UInt32 Category;
        public UInt32 GoId;
        /// <summary>The item's four-byte descriptor (as in 5e: 00 00 &lt;amount&gt; &lt;type&gt;), little-endian.</summary>
        public UInt32 Descriptor;
        public UInt32 Price;
        /// <summary>The displayed fee for this listing, stored as delistPrice and used on withdrawal.</summary>
        public UInt32 DelistPrice;
        public UInt32 SellerCharId;
        public byte SellerRep;
        public bool Sold;
        /// <summary>Unix time the item was listed.</summary>
        public UInt32 Created;

        internal bool IsArchiveCode => GoId == AbilityProgression.AbilityCodeItem &&
            (Category & 0x80000000u) != 0 &&
            OrdinaryItemCode.Valid(Descriptor & ~127u, (int)(Descriptor & 127u));
        internal uint ArchiveGoid => Descriptor >> 7;
        internal int ArchiveCharges => (int)(Descriptor & 127u);

        // Ability codes are stored by GOID, but the client receives a class-46 bag item.
        internal bool IsBagAbilityCode => AbilityAcquisition.Genuine(GoId);
        internal uint BagAbilityGoid => GoId & ~1023u;
        internal uint WireGoid => IsBagAbilityCode ? AbilityProgression.AbilityCodeItem : GoId;
        internal uint WireDescriptor => IsBagAbilityCode ? AbilityProgression.AbilityCodeValue(BagAbilityGoid) : Descriptor;
    }

    /// <summary>
    /// Marketplace RPCs, from the retail captures in
    /// research/packet-dumps/community-intake/20260606T201844Z-hdneo-mxopackets1-vendor-marketplace-selected and
    /// 20260607T013506Z-hdneo-mxopackets1-marketplace-vendor-selected (AfterWhoruNeo opening the loading-area
    /// marketplace, browsing every category, listing a SWAT disguise and a lockpick code for 1000, buying a t-shirt
    /// for 6000). Each builder is checked against those bytes in MarketplacePacketTests.
    /// </summary>
    internal static class MarketplacePackets
    {
        /// <summary>Marketplace Info change reason (80 e7 / 80 e4 ... 05 00 00 00).</summary>
        public const UInt32 InfoReasonMarketplace = 5;
        // Client Status string IDs registered by client.dll (LTPS_SP*).
        public const UInt32 ItemNotInMarketplace = 0x0c000298;
        public const UInt32 NotEnoughInformation = 0x0c00029a;
        public const UInt32 InventoryFull = 0x0c0002ca;

        /// <summary>The stock listing dialog uses ceil(price * 0.03f), with single precision at input and output.</summary>
        public static UInt32 ListingFeeFor(UInt32 price) => (UInt32)(float)Math.Ceiling((double)(float)price * 0.03f);

        /// <summary>81 25: MoreItems u8, Status u32, then 22 bytes per listing:
        /// goid, descriptor, listing id, price, seller rep (u8), listed time, 00.</summary>
        public static byte[] BrowseResult(bool morePages, IList<MarketListing> listings)
        {
            PacketContent packet = new PacketContent();
            packet.AddUint16(0x8125, 0);
            packet.AddUint16(9, 1);
            packet.AddByte(morePages ? (byte)1 : (byte)0);
            packet.AddUint32(0, 1); // Status
            packet.AddUint16((ushort)(22 * listings.Count), 1);
            foreach (MarketListing listing in listings)
            {
                packet.AddUint32(listing.WireGoid, 1);
                packet.AddUint32(listing.WireDescriptor, 1);
                packet.AddUint32(listing.Id, 1);
                packet.AddUint32(listing.Price, 1);
                packet.AddByte(listing.SellerRep);
                packet.AddUint32(listing.Created, 1);
                packet.AddByte(0);
            }
            return packet.ReturnFinalPacket();
        }

        /// <summary>81 2a, a page of the player's own listings: MoreItems u8, Status u32, then 24 bytes per listing, goid,
        /// descriptor, listing id, price, delist price, listed time. Retail's one sample had a 00 after the descriptor
        /// (25 bytes, length still 24); with that byte the 7.6005 client read every field one byte early (a 101,000
        /// listing showed 25,856,000, and De-list sent listing id 256 for 1), so it is left out.</summary>
        public static byte[] MyListings(IList<MarketListing> listings, bool more = false)
        {
            PacketContent packet = new PacketContent();
            packet.AddUint16(0x812a, 0);
            packet.AddUint16(9, 1);
            packet.AddByte(more ? (byte)1 : (byte)0);
            packet.AddUint32(0, 1); // Status
            packet.AddUint16((ushort)(24 * listings.Count), 1);
            foreach (MarketListing listing in listings)
            {
                packet.AddUint32(listing.WireGoid, 1);
                packet.AddUint32(listing.WireDescriptor, 1);
                packet.AddUint32(listing.Id, 1);
                packet.AddUint32(listing.Price, 1);
                packet.AddUint32(listing.DelistPrice, 1);
                packet.AddUint32(listing.Created, 1);
            }
            return packet.ReturnFinalPacket();
        }

        /// <summary>81 2c: listing result with the source container, slot, client UI data and status.</summary>
        public static byte[] Listed(MarketListing listing, byte container, UInt16 slot, uint clientUiData = 0) =>
            PlaceResult(listing.Id, listing.WireGoid, listing.WireDescriptor, listing.Price, listing.DelistPrice, container, slot, clientUiData, 0);

        public static byte[] PlaceRefused(MarketplaceRequests.Placement request, uint status) =>
            PlaceResult(0, 0, 0, 0, 0, request.Container, request.Slot, request.ClientUiData, status);

        private static byte[] PlaceResult(uint listingId, uint goid, uint descriptor, uint price, uint fee,
            byte container, UInt16 slot, uint clientUiData, uint status)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(0x812c, 0);
            pak.AddUint32(listingId, 1);
            pak.AddUint32(goid, 1);
            pak.AddUint32(descriptor, 1);
            pak.AddUint32(price, 1);
            pak.AddUint32(fee, 1);
            pak.AddByte(container);
            pak.AddUint16(slot, 1);
            pak.AddUint32(clientUiData, 1);
            pak.AddUint32(status, 1);
            return pak.ReturnFinalPacket();
        }

        /// <summary>81 27: purchase result. Listing id, slot, goid, descriptor, price and Status (0 for success).</summary>
        public static byte[] Bought(MarketListing listing, byte slot, uint? charged = null) =>
            BuyResult(listing.Id, slot, listing.WireGoid, listing.WireDescriptor, charged ?? listing.Price, 0);

        public static byte[] BuyRefused(UInt32 listingId, byte requestedSlot, UInt32 status) =>
            BuyResult(listingId, requestedSlot, 0, 0, 0, status);

        /// <summary>81 28: remove a just-sold listing from the seller's open Marketplace lists.</summary>
        public static byte[] SaleNotice(MarketListing listing, uint price)
        {
            var packet = new PacketContent();
            packet.AddUint16(0x8128, 0);
            packet.AddUint32(listing.Id, 1);
            packet.AddUint32(listing.WireGoid, 1);
            packet.AddUint32(listing.WireDescriptor, 1);
            packet.AddUint32(price, 1);
            packet.AddUint32(price - Math.Min(price, listing.DelistPrice), 1);
            return packet.ReturnFinalPacket();
        }

        private static byte[] BuyResult(UInt32 listingId, byte slot, UInt32 goid, UInt32 descriptor, UInt32 price, UInt32 status)
        {
            PacketContent pak = new PacketContent();
            pak.AddUint16(0x8127, 0);
            pak.AddUint32(listingId, 1);
            pak.AddByte(slot);
            pak.AddUint32(goid, 1);
            pak.AddUint32(descriptor, 1);
            pak.AddUint32(price, 1);
            pak.AddUint32(status, 1);
            return pak.ReturnFinalPacket();
        }

    }

    /// <summary>Parsers for the client's marketplace RPCs (rpcData = bytes after the two-byte header).</summary>
    public static class MarketplaceRequests
    {
        /// <summary>81 29: exclusive last MarketplaceID, then SearchForward=1. Stock opens with ID zero.</summary>
        internal static bool TryParseSellerPage(byte[] body, out uint afterId)
        {
            afterId = 0;
            if (body == null || body.Length != 5 || body[4] != 1) return false;
            afterId = BitConverter.ToUInt32(body, 0);
            return true;
        }

        public struct Search
        {
            public UInt32 Category;
            public UInt32 ClassData;
            public UInt32 InstanceData;
            public UInt32 MaxPrice;
            public UInt32 AfterId;
            public byte[] BannedOrganizations;
        }

        public struct Placement
        {
            public UInt32 Category;
            public UInt32 Price;
            public byte Container;
            public UInt16 Slot;
            public UInt32 ClientUiData;
        }

        /// <summary>81 24: CategoryID, ClassData, InstanceData, organization-array offset, MaxBuyingPrice,
        /// MarketplaceID cursor and SearchForward. The stock Browse sender always sends SearchForward=1.</summary>
        public static bool TryParseSearch(byte[] rpcData, out Search search)
        {
            search = new Search();
            if (rpcData == null || rpcData.Length < 23 || rpcData[22] != 1) return false;

            int offset = BitConverter.ToUInt16(rpcData, 12);
            byte[] banned = Array.Empty<byte>();
            if (offset != 0)
            {
                int array = offset - 2;
                if (array < 23 || array > rpcData.Length - 2) return false;
                int count = BitConverter.ToUInt16(rpcData, array);
                if (count != rpcData.Length - array - 2) return false;
                if (count != 0) banned = rpcData.AsSpan(array + 2, count).ToArray();
            }
            else if (rpcData.Length != 23) return false;
            search = new Search
            {
                Category = BitConverter.ToUInt32(rpcData, 0),
                ClassData = BitConverter.ToUInt32(rpcData, 4),
                InstanceData = BitConverter.ToUInt32(rpcData, 8),
                MaxPrice = BitConverter.ToUInt32(rpcData, 14),
                AfterId = BitConverter.ToUInt32(rpcData, 18),
                BannedOrganizations = banned
            };
            return true;
        }

        /// <summary>81 2b &lt;category&gt; &lt;price u32&gt; &lt;container u8&gt; &lt;slot u16&gt; &lt;ClientUIData u32&gt;, e.g. the SWAT disguise
        /// "49 54 4f 74 e8 03 00 00 01 1a 00 00 00 00 00" (inventory slot 26, answered with "5f 1a 00 01").</summary>
        public static bool TryParsePlacement(byte[] rpcData, out Placement placement)
        {
            placement = new Placement();
            if (rpcData == null || rpcData.Length < 11)
            {
                return false;
            }

            placement.Category = BitConverter.ToUInt32(rpcData, 0);
            placement.Price = BitConverter.ToUInt32(rpcData, 4);
            placement.Container = rpcData[8];
            placement.Slot = BitConverter.ToUInt16(rpcData, 9);
            if (rpcData.Length >= 15)
                placement.ClientUiData = BitConverter.ToUInt32(rpcData, 11);
            return true;
        }

        /// <summary>81 26 &lt;listing id u32&gt; &lt;slot u8&gt;: buy, e.g. "ca d1 12 00 04" (the item then went to slot 4).</summary>
        public static bool TryParseBuy(byte[] rpcData, out UInt32 listingId, out byte slot)
        {
            listingId = 0;
            slot = 0;
            if (rpcData == null || rpcData.Length < 5)
            {
                return false;
            }

            listingId = BitConverter.ToUInt32(rpcData, 0);
            slot = rpcData[4];
            return true;
        }

        /// <summary>Retail placed a lockpick code under "ITL\xf0" but searched lockpicks as "ITLp": the last byte's
        /// top bit differs. Compare categories with that bit ignored so a listing shows in its search.</summary>
        public static bool SameCategory(UInt32 a, UInt32 b) => (a & 0x7fffffff) == (b & 0x7fffffff);

        public static string CategoryText(UInt32 category)
        {
            char[] text = new char[4];
            for (int i = 0; i < 4; i++)
            {
                byte b = (byte) ((category >> (8 * i)) & 0x7f);
                text[i] = b >= 0x20 ? (char) b : '?';
            }

            return new string(text);
        }
    }
}
