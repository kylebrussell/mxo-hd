using System;
using System.Collections.Generic;
using System.Threading;

namespace hds
{
    public static class CombatManager
    {
        private static readonly Dictionary<WorldClient, CombatHandler> Handlers =
            new Dictionary<WorldClient, CombatHandler>();
        private static int handlerCount;

        internal static KeyValuePair<WorldClient,CombatHandler>[] SnapshotHandlers()
        {
            if (Volatile.Read(ref handlerCount) == 0) return Array.Empty<KeyValuePair<WorldClient, CombatHandler>>();
            lock(Handlers)return new List<KeyValuePair<WorldClient,CombatHandler>>(Handlers).ToArray();
        }

        internal static CombatHandler FindHandler(WorldClient client)
        {
            if (client == null || Volatile.Read(ref handlerCount) == 0) return null;
            lock (Handlers)
                return Handlers.TryGetValue(client, out var handler) ? handler : null;
        }

        public static CombatHandler GetHandler(WorldClient client)
        {
            if (client == null)
            {
                throw new ArgumentNullException(nameof(client));
            }

            lock (Handlers)
            {
                if (!Handlers.TryGetValue(client, out CombatHandler handler))
                {
                    handler = new CombatHandler(client);
                    Handlers[client] = handler;
                    Volatile.Write(ref handlerCount, Handlers.Count);
                }

                return handler;
            }
        }

        public static void RemoveClient(WorldClient client)
        {
            if (client == null)
            {
                return;
            }

            // Before the lock: ending a fight between players takes that fight's lock, and a fight starting takes this one
            PvpCombat.OnPlayerGone(client);
            CoderPets.OwnerLeft(client); // logout: the simulacrum goes too

            lock (Handlers)
            {
                if (Handlers.TryGetValue(client, out CombatHandler handler))
                {
                    handler.StopCombatIfActive(CombatSession.CombatEndReason.AttackerFled);
                    Handlers.Remove(client);
                    Volatile.Write(ref handlerCount, Handlers.Count);
                }
            }
        }
    }
}
