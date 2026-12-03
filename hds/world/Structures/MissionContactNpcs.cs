using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;

using hds.shared;

namespace hds
{
    /// <summary>Where a neighbourhood contact stands: one of the world's NPC_MissionContact statics (data/mission_contact_npcs.csv).</summary>
    public class MissionContactSpot
    {
        public UInt32 contactId;
        public UInt16 metrId, sector;
        public UInt32 staticId;
        public double x, y, z;
        public string quatHex;
        public string rsiHex;
        public string neighbourhood;

        public MissionContact Contact => MissionContacts.ById(contactId);
    }

    /// <summary>
    /// The neighbourhood contacts in the world. The client's world data has an NPC_MissionContact static (goid 6520) for each
    /// of 51 contacts, and retail spawned the contact bound to it:
    /// <c>08 78 19 0f23b004 32 cd ab 05 3d &lt;position&gt; "The Newsie" (32 bytes) 7e0b0058 2f000000 &lt;orientation&gt;</c>
    /// (Position, ContactName, DescriptionID = the RSI, ContactID, Orientation). Using the contact (retail:
    /// <c>80 c7 &lt;view&gt; &lt;spawn&gt; 02 00</c>) got the contact's mission list straight back, request number 0.
    /// </summary>
    public static class MissionContactNpcs
    {
        public const UInt16 ContactGoid = 6520; // NPC_MissionContact
        private const UInt64 EntityBase = 988000000000UL;
        /// <summary>Retail's Newsie stood 50 units below the static (1295 against 1345), as NPCs stand below their spawners.</summary>
        private const double StandOffset = 50;
        private const double SpawnRange = 10000, DespawnRange = 11000;

        private static readonly object loadLock = new object();
        private static List<MissionContactSpot> spots;
        private static List<MissionContactSpot> cachedDistrictSpots;
        private static IReadOnlyList<MissionContact> cachedDistrictContacts;
        private static Dictionary<UInt16, (MissionContactSpot Spot, MissionContact Contact)[]> cachedByDistrict;
        private const double SpawnRangeSq = SpawnRange * SpawnRange;
        private const double DespawnRangeSq = DespawnRange * DespawnRange;

        public static IReadOnlyList<MissionContactSpot> All
        {
            get
            {
                Load();
                return spots;
            }
        }

        public static void Load(string path = null)
        {
            lock (loadLock)
            {
                if (spots != null && path == null)
                {
                    return;
                }

                List<MissionContactSpot> loaded = new List<MissionContactSpot>();
                path = path ?? DataLoader.DataPath("mission_contact_npcs.csv");
                if (File.Exists(path))
                {
                    foreach (string line in File.ReadLines(path).Skip(1))
                    {
                        string[] f = line.Split(',');
                        if (f.Length < 11 || !UInt32.TryParse(f[0], out UInt32 id))
                        {
                            continue;
                        }

                        loaded.Add(new MissionContactSpot
                        {
                            contactId = id,
                            metrId = UInt16.Parse(f[2]),
                            sector = UInt16.Parse(f[3]),
                            // The id as the data files write it: the bytes in order
                            staticId = BitConverter.ToUInt32(StringUtils.hexStringToBytes(f[4]), 0),
                            x = double.Parse(f[5], CultureInfo.InvariantCulture),
                            y = double.Parse(f[6], CultureInfo.InvariantCulture),
                            z = double.Parse(f[7], CultureInfo.InvariantCulture),
                            quatHex = f[8],
                            rsiHex = f[9],
                            neighbourhood = f[10]
                        });
                    }
                }
                else
                {
                    Output.WriteLine("[MISSION] No contact placements at " + path);
                }

                spots = loaded;
            }
        }

        public static MissionContactSpot SpotOf(UInt32 contactId) => All.FirstOrDefault(s => s.contactId == contactId);

        /// <summary>The nearest contact in the district, or null.</summary>
        public static MissionContactSpot Nearest(UInt16 metrId, double x, double z)
        {
            return All.Where(s => s.metrId == metrId).OrderBy(s => (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z)).FirstOrDefault();
        }

        public static UInt64 EntityId(MissionContactSpot spot) => EntityBase + spot.contactId;

        /// <summary>The contact as retail spawned it: bound to its static, with its name, look and contact id.</summary>
        public static GameObject BuildContactObject(MissionContactSpot spot)
        {
            MissionContact contact = spot.Contact;
            AttributeClass3833 obj = new AttributeClass3833("NPC_MissionContact", ContactGoid);
            obj.SetRelatedStaticObjId(spot.staticId);
            obj.DisableAllAttributes();
            obj.Position.setValue(NumericalUtils.doublesToLtVector3d(spot.x, spot.y - StandOffset, spot.z));
            obj.ContactName.setValue(StringUtils.stringToBytes(contact?.name ?? ""));
            obj.DescriptionID.setValue(StringUtils.hexStringToBytes(spot.rsiHex));
            obj.ContactID.setValue(spot.contactId);
            obj.Orientation.setValue(StringUtils.hexStringToBytes(spot.quatHex));
            return obj;
        }

        private static Dictionary<UInt16, (MissionContactSpot Spot, MissionContact Contact)[]> GetSpotsByDistrict()
        {
            Load();
            List<MissionContactSpot> currentSpots = spots;
            IReadOnlyList<MissionContact> currentContacts = MissionContacts.All;
            Dictionary<UInt16, (MissionContactSpot Spot, MissionContact Contact)[]> cached = cachedByDistrict;
            if (cached != null && ReferenceEquals(cachedDistrictSpots, currentSpots) &&
                ReferenceEquals(cachedDistrictContacts, currentContacts))
            {
                return cached;
            }

            lock (loadLock)
            {
                currentSpots = spots;
                currentContacts = MissionContacts.All;
                if (cachedByDistrict != null && ReferenceEquals(cachedDistrictSpots, currentSpots) &&
                    ReferenceEquals(cachedDistrictContacts, currentContacts))
                {
                    return cachedByDistrict;
                }

                var contactById = new Dictionary<UInt32, MissionContact>(currentContacts.Count);
                for (int i = 0; i < currentContacts.Count; i++)
                {
                    MissionContact c = currentContacts[i];
                    if (c != null && !contactById.ContainsKey(c.id))
                    {
                        contactById[c.id] = c;
                    }
                }

                var grouped = new Dictionary<UInt16, List<(MissionContactSpot Spot, MissionContact Contact)>>();
                for (int i = 0; i < currentSpots.Count; i++)
                {
                    MissionContactSpot spot = currentSpots[i];
                    if (spot == null || !contactById.TryGetValue(spot.contactId, out MissionContact contact))
                    {
                        continue;
                    }

                    if (!grouped.TryGetValue(spot.metrId, out var list))
                    {
                        list = new List<(MissionContactSpot Spot, MissionContact Contact)>();
                        grouped[spot.metrId] = list;
                    }
                    list.Add((spot, contact));
                }

                var built = new Dictionary<UInt16, (MissionContactSpot Spot, MissionContact Contact)[]>(grouped.Count);
                foreach (var kv in grouped)
                {
                    built[kv.Key] = kv.Value.ToArray();
                }

                cachedDistrictSpots = currentSpots;
                cachedDistrictContacts = currentContacts;
                cachedByDistrict = built;
                return built;
            }
        }

        [ThreadStatic] private static HashSet<UInt64> keepScratch;
        [ThreadStatic] private static List<ClientView> staleScratch;

        /// <summary>Spawns the contacts near each player and takes away those out of range. Called by the view thread.</summary>
        public static void CheckViews(List<WorldClient> clients)
        {
            var byDistrict = GetSpotsByDistrict();
            HashSet<UInt64> keep = keepScratch ?? (keepScratch = new HashSet<UInt64>());
            List<ClientView> stale = staleScratch ?? (staleScratch = new List<ClientView>());
            try
            {
            for (int ci = 0; ci < clients.Count; ci++)
            {
                WorldClient client = clients[ci];
                if (client == null)
                {
                    continue;
                }
                if (!client.Alive || !client.playerData.getOnWorld() || client.playerData.waitForRPCShutDown)
                {
                    client.HasContactsCache = false;
                    continue;
                }

                double px = 0, py = 0, pz = 0;
                NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref px, ref py, ref pz);
                UInt16 district = (UInt16)client.playerData.getDistrictId();
                CheckClientViews(client, px, pz, district, byDistrict, keep, stale);
            }
            }
            finally
            {
                keep.Clear();
                stale.Clear();
            }
        }

        internal static void CheckViews(WorldThreads.PlayerSample[] samples, int sampleCount)
        {
            var byDistrict = GetSpotsByDistrict();
            HashSet<UInt64> keep = keepScratch ?? (keepScratch = new HashSet<UInt64>());
            List<ClientView> stale = staleScratch ?? (staleScratch = new List<ClientView>());
            try
            {
            for (int si = 0; si < sampleCount; si++)
            {
                ref readonly WorldThreads.PlayerSample sample = ref samples[si];
                WorldClient client = sample.Client;
                if (client == null)
                {
                    continue;
                }
                if (!sample.Eligible)
                {
                    client.HasContactsCache = false;
                    continue;
                }

                CheckClientViews(client, sample.X, sample.Z, (UInt16)sample.District, byDistrict, keep, stale);
            }
            }
            finally
            {
                keep.Clear();
                stale.Clear();
            }
        }

        private static void CheckClientViews(
            WorldClient client,
            double px,
            double pz,
            UInt16 district,
            Dictionary<UInt16, (MissionContactSpot Spot, MissionContact Contact)[]> byDistrict,
            HashSet<UInt64> keep,
            List<ClientView> stale)
        {
            long viewVer = client.viewMan.VersionLockFree;
            if (client.HasContactsCache &&
                client.LastContactsDistrict == district &&
                client.LastContactsX == px &&
                client.LastContactsZ == pz &&
                client.LastContactsViewVersion == viewVer &&
                ReferenceEquals(client.LastContactsTableRef, byDistrict))
            {
                return;
            }

            keep.Clear();
            if (byDistrict.TryGetValue(district, out var districtSpots))
            {
                for (int i = 0; i < districtSpots.Length; i++)
                {
                    MissionContactSpot spot = districtSpots[i].Spot;
                    double dx = spot.x - px, dz = spot.z - pz, distSq = dx * dx + dz * dz;
                    if (distSq > DespawnRangeSq)
                    {
                        continue; // neither kept nor spawned: no view lookup needed
                    }

                    UInt64 entity = EntityId(spot);
                    ClientView existing = client.viewMan.FindViewForEntity(entity);
                    if (existing != null && existing.viewCreated)
                    {
                        keep.Add(entity);
                    }
                    else if (distSq <= SpawnRangeSq)
                    {
                        keep.Add(entity);
                        new ServerPackets().SendSpawnGameObject(client, BuildContactObject(spot), entity);
                    }
                }
            }

            client.viewMan.CollectStaleViewsByGoId(ContactGoid, keep, stale);
            for (int i = 0; i < stale.Count; i++)
            {
                ClientView view = stale[i];
                if (view.entityId >= EntityBase && view.entityId < EntityBase + 100000)
                {
                    new ServerPackets().sendDeleteViewPacket(client, view.ViewID);
                    client.viewMan.removeViewByViewId(view.ViewID);
                }
            }

            client.LastContactsDistrict = district;
            client.LastContactsX = px;
            client.LastContactsZ = pz;
            client.LastContactsViewVersion = client.viewMan.VersionLockFree;
            client.LastContactsTableRef = byDistrict;
            client.HasContactsCache = true;
        }

        /// <summary>A contact's view was used (retail: 80 c7 &lt;view&gt; &lt;spawn&gt; 02 00): their mission list. False if it isn't one.</summary>
        public static bool OnUse(WorldClient client, ClientView view, byte use)
        {
            if (view == null || view.GoID != ContactGoid || view.entityId < EntityBase)
            {
                return false;
            }

            MissionContact contact = MissionContacts.ById((UInt32)(view.entityId - EntityBase));
            if (contact == null)
            {
                return false;
            }

            SendList(client, contact, 0);
            Output.WriteDebugLog("[MISSION] " + contact.name + " used (" + use.ToString("x2") + ")");
            return true;
        }

        /// <summary>A contact's list, as the mission list request answers it.</summary>
        public static void SendList(WorldClient client, MissionContact contact, UInt16 txn)
        {
            ClientData data = client.playerData;
            UInt32 refusal = MissionListRefusals.CheckBeforeList(client);
            if (refusal != 0)
            {
                SendRefusal(client, contact, txn, refusal);
                return;
            }

            if (data.completedMissions == null)
            {
                data.completedMissions = Store.dbManager.WorldDbHandler.GetCompletedMissions(data.getCharID());
            }

            List<Mission> allOffers = contact.IsNeighbourhood
                ? NeighbourhoodMissions.For(contact, data.completedMissions)
                : DataLoader.getInstance().FindMissions(contact, data.completedMissions);
            if (allOffers.Count == 0)
            {
                SendRefusal(client, contact, txn, MissionListRefusals.NoWorkRightNow);
                return;
            }

            UInt32 district = data.getDistrictId();
            List<Mission> list = allOffers.Where(m => m.district == district).ToList();
            if (list.Count == 0)
            {
                SendRefusal(client, contact, txn, MissionListRefusals.NoMissionsInDistrict);
                return;
            }

            SocialHandler.EnsureTeam(client);
            data.currentMissionList = list;
            data.selectedMissionIndex = -1;
            // Retail's order: the team (80 8d), the introduction (80 a9), then the list (80 95).
            Introduce(client, contact);
            new ServerPackets().sendMissionList(txn, contact, list, client);
            client.FlushQueue();
            MissionPreviews.Prefetch(client, list);
            Output.WriteDebugLog("[MISSION] " + contact.name + " listed " + list.Count + " missions");
        }

        /// <summary>
        /// 80 a9 &lt;ContactID u16&gt; before a neighbourhood contact's first list this login, as retail sent it (proxy_026: 04 80 a9
        /// 30 00, then 80 95 for contact 0x30 in the same packet). client.dll's handler (0x6220caa0) adds the contact to
        /// MissionManager's contact map (+0x13c) from the client's own sponsors table and shows POI_NEW for it once. The 80 95
        /// handler (0x62211e30) looks a preview-1 header's contact up in that map; without it the Mission window's header read
        /// "Contact: Error" until a mission's info named the contact. The map lives as long as the client process.
        /// </summary>
        internal static void Introduce(WorldClient client, MissionContact contact)
        {
            if (contact == null || !contact.IsNeighbourhood || contact.id > UInt16.MaxValue) return;
            lock (client.playerData.introducedContacts)
                if (!client.playerData.introducedContacts.Add(contact.id)) return;
            client.messageQueue.addRpcMessage(BuildContactIntroduced((UInt16)contact.id));
        }

        internal static byte[] BuildContactIntroduced(UInt16 contactId) =>
            new byte[] { 0x80, 0xa9, (byte)contactId, (byte)(contactId >> 8) };

        private static void SendRefusal(WorldClient client, MissionContact contact, UInt16 txn, UInt32 status)
        {
            client.playerData.currentMissionList = null;
            client.playerData.selectedMissionIndex = -1;
            Introduce(client, contact);
            client.messageQueue.addRpcMessage(MissionListRefusals.BuildListRefusal(status, txn, contact));
            client.FlushQueue();
            Output.WriteDebugLog("[MISSION] " + contact.name + " refused list (0x" + status.ToString("x8") + "): " +
                                 MissionListRefusals.Describe(status));
        }

        /// <summary>Dev (?contact): a spot just in front of a contact, to stand at.</summary>
        public static (int x, int y, int z) InFrontOf(MissionContactSpot spot)
        {
            // Orientation is a quaternion (x, y, z, w) about the y axis; the contact faces +z rotated by it
            byte[] q = StringUtils.hexStringToBytes(spot.quatHex);
            double qy = BitConverter.ToSingle(q, 4), qw = BitConverter.ToSingle(q, 12);
            double angle = 2 * Math.Atan2(qy, qw);
            return ((int)(spot.x + 200 * Math.Sin(angle)), (int)(spot.y - StandOffset), (int)(spot.z + 200 * Math.Cos(angle)));
        }
    }
}
