using System;
using System.Collections.Generic;
using System.Data.Common;
using System.Text;

using hds.databases.interfaces;
using hds.shared;

namespace hds
{
    internal class CommandHandler
    {
        private readonly struct WhoSnapshot
        {
            public string Handle { get; }
            public UInt32 FactionId { get; }
            public UInt32 Discipline { get; }
            public byte Level { get; }
            public bool IsOnTeam { get; }

            public WhoSnapshot(string handle, UInt32 factionId, UInt32 discipline, byte level, bool isOnTeam)
            {
                Handle = handle;
                FactionId = factionId;
                Discipline = discipline;
                Level = level;
                IsOnTeam = isOnTeam;
            }
        }

        public void processWhereamiCommand(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (client?.playerData == null || client.playerInstance == null)
            {
                return;
            }

            double x = 0; double y = 0; double z = 0;
            byte[] Ltvector3d = client.playerInstance.Position.getValue();
            NumericalUtils.LtVector3dToDoubles(Ltvector3d, ref x, ref y, ref z);

            byte[] xPos = NumericalUtils.floatToByteArray((float)x, 1);
            byte[] yPos = NumericalUtils.floatToByteArray((float)y, 1);
            byte[] zPos = NumericalUtils.floatToByteArray((float)z, 1);

            ServerPackets serverpacket = new ServerPackets();
            serverpacket.sendWhereami(client, xPos, yPos, zPos);
        }

        /// <summary>
        /// Parses retail client 81 52 /who request body (after the 2-byte opcode):
        /// <c>&lt;FilterOffset u16 LE = 4&gt; &lt;SizedLen u16 LE&gt; &lt;Latin1 text&gt; 00</c>.
        /// Offset 0 with no trailing bytes is also accepted as an empty filter.
        /// </summary>
        internal static bool TryParseWhoRequest(byte[] rpcData, out string filter)
        {
            filter = string.Empty;
            if (rpcData == null || rpcData.Length < 2)
            {
                return false;
            }

            UInt16 filterOffset = BitConverter.ToUInt16(rpcData, 0);
            if (filterOffset == 0)
            {
                return rpcData.Length == 2;
            }

            int pos = filterOffset - 2;
            if (pos < 2 || pos + 2 > rpcData.Length)
            {
                return false;
            }

            int size = BitConverter.ToUInt16(rpcData, pos);
            if (size < 1 || pos + 2 + size != rpcData.Length || rpcData[pos + 2 + size - 1] != 0)
            {
                return false;
            }

            ReadOnlySpan<byte> text = rpcData.AsSpan(pos + 2, size - 1);
            if (text.Contains((byte)0))
            {
                return false;
            }

            filter = Encoding.Latin1.GetString(text).Trim();
            return true;
        }

        internal static List<WhoEntry> FilterAndCap(IEnumerable<WhoEntry> candidates, string filter, out bool tooMany)
        {
            tooMany = false;
            string needle = (filter ?? string.Empty).Trim();
            List<WhoEntry> matched = new List<WhoEntry>();
            if (candidates != null)
            {
                foreach (WhoEntry entry in candidates)
                {
                    if (string.IsNullOrEmpty(entry.Handle))
                    {
                        continue;
                    }

                    if (!string.IsNullOrEmpty(needle))
                    {
                        bool handleHit = entry.Handle.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0;
                        bool factionHit = !string.IsNullOrEmpty(entry.FactionName) &&
                                          entry.FactionName.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0;
                        if (!handleHit && !factionHit)
                        {
                            continue;
                        }
                    }

                    matched.Add(entry);
                }
            }

            matched.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Handle, b.Handle));
            if (matched.Count > ServerPackets.MaxWhoEntries)
            {
                tooMany = true;
                matched.RemoveRange(ServerPackets.MaxWhoEntries, matched.Count - ServerPackets.MaxWhoEntries);
            }

            return matched;
        }

        internal static List<WhoEntry> CollectOnlineWhoEntries(string filter, out bool tooMany)
        {
            List<WhoSnapshot> snapshots = new List<WhoSnapshot>();
            lock (WorldServer.Clients)
            {
                foreach (object value in WorldServer.Clients.Values)
                {
                    WorldClient theClient = value as WorldClient;
                    if (theClient == null || theClient.IsBot ||
                        theClient.playerData == null || theClient.playerInstance == null ||
                        !theClient.playerData.getOnWorld() || theClient.playerData.DistrictIsLA())
                    {
                        continue;
                    }

                    string handle = StringUtils.charBytesToString_NZ(theClient.playerInstance.CharacterName.getValue());
                    if (string.IsNullOrEmpty(handle))
                    {
                        continue;
                    }

                    UInt32 factionId = NumericalUtils.ByteArrayToUint32(theClient.playerInstance.FactionID.getValue(), 1);
                    UInt32 discipline = NumericalUtils.ByteArrayToUint32(theClient.playerInstance.TitleAbility.getValue(), 1);
                    byte[] levelBytes = theClient.playerInstance.Level.getValue();
                    byte level = levelBytes != null && levelBytes.Length > 0 ? levelBytes[0] : (byte)0;
                    bool isOnTeam = NumericalUtils.ByteArrayToUint32(theClient.playerInstance.MissionTeamID.getValue(), 1) != 0;

                    snapshots.Add(new WhoSnapshot(handle, factionId, discipline, level, isOnTeam));
                }
            }

            Dictionary<UInt32, string> factionNames = new Dictionary<UInt32, string>();
            IWorldDBHandler db = Store.dbManager?.WorldDbHandler;
            List<WhoEntry> entries = new List<WhoEntry>(snapshots.Count);
            for (int i = 0; i < snapshots.Count; i++)
            {
                WhoSnapshot s = snapshots[i];
                string factionName = string.Empty;
                if (s.FactionId != 0 && db != null)
                {
                    if (!factionNames.TryGetValue(s.FactionId, out factionName))
                    {
                        try
                        {
                            factionName = db.GetFactionNameById(s.FactionId) ?? string.Empty;
                        }
                        catch (DbException error)
                        {
                            Output.WriteDebugLog($"[WHO] Faction name lookup failed factionId={s.FactionId}: {error.Message}");
                            factionName = string.Empty;
                        }
                        factionNames[s.FactionId] = factionName;
                    }
                }

                entries.Add(new WhoEntry(s.Handle, factionName, s.Discipline, s.Level, s.IsOnTeam));
            }

            return FilterAndCap(entries, filter, out tooMany);
        }

        public void processWhoCommand(ref byte[] packet)
        {
            WorldClient client = Store.currentClient;
            if (client?.playerData == null || !client.playerData.getOnWorld())
            {
                return;
            }

            if (!TryParseWhoRequest(packet, out string filter))
            {
                Output.WriteDebugLog("[WHO] Malformed 81 52 request ignored");
                return;
            }

            List<WhoEntry> results = CollectOnlineWhoEntries(filter, out bool tooMany);
            ServerPackets serverpacket = new ServerPackets();
            serverpacket.SendWhoCMD(client, results, tooMany);
        }
    }
}
