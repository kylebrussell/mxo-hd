using System;
using System.Collections.Generic;

namespace hds.world.Structures
{
    public class Faction
    {
        public UInt32 factionId;
        public string name;
        public UInt32 masterPlayerCharId;
        public string masterPlayerHandle;
        public UInt32 money;
        public ushort alignment = ServerPackets.FactionAlignmentDefault;
        public List<Crew> crews = new List<Crew>();

        internal static ushort ResolveAlignment(IReadOnlyList<Crew> crews)
        {
            if (crews != null)
            {
                for (int i = 0; i < crews.Count; i++)
                {
                    Crew c = crews[i];
                    if (c != null && c.factionRank == 1 && c.org >= 1 && c.org <= 3)
                    {
                        return c.org;
                    }
                }

                for (int i = 0; i < crews.Count; i++)
                {
                    Crew c = crews[i];
                    if (c != null && c.org >= 1 && c.org <= 3)
                    {
                        return c.org;
                    }
                }
            }

            return ServerPackets.FactionAlignmentDefault;
        }
    }
}
