using System;
using System.Collections.Generic;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Dev command ?killtarget [viewId] (MXO_DEV_COMMANDS=1): defeats the player's currently selected hostile NPC
    /// (or the nearest living hostile NPC within 25 m when nothing is selected) through CombatHandler.ApplyAbilityToNpc
    /// so native QA reaches the real death, XP, mission kill, and corpse-loot (81 19 / 80 e7 / 80 e4) path.
    /// </summary>
    public static class DevKillTarget
    {
        public const double FallbackRadius = 2500; // 25 m

        public static bool Handle(WorldClient client, string[] commands)
        {
            if (client?.playerData == null) return false;

            if (Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS") != "1")
            {
                Reply(client, "?killtarget is a dev command (start the server with MXO_DEV_COMMANDS=1).");
                return false;
            }

            Mob mob;
            ushort viewId;
            if (commands != null && commands.Length > 1)
            {
                if (commands.Length != 2 || !ushort.TryParse(commands[1], out ushort explicitView) || explicitView <= 2)
                {
                    Reply(client, "Usage: ?killtarget [viewId]");
                    return false;
                }

                if (!TryResolveView(client, explicitView, expectedSpawn: null, out mob, out string reason))
                {
                    Reply(client, "?killtarget refused: " + reason);
                    return false;
                }

                viewId = explicitView;
            }
            else if (client.playerData.currentSelectedTargetViewId > 2)
            {
                ushort selectedView = client.playerData.currentSelectedTargetViewId;
                ushort? expectedSpawn = client.playerData.currentSelectedTargetSpawnId != 0
                    ? client.playerData.currentSelectedTargetSpawnId
                    : (ushort?)null;
                if (!TryResolveView(client, selectedView, expectedSpawn, out mob, out string reason))
                {
                    Reply(client, "?killtarget refused: " + reason);
                    return false;
                }

                viewId = selectedView;
            }
            else
            {
                if (!TryFindNearestHostile(client, out mob, out viewId))
                {
                    Reply(client, "?killtarget: no living hostile target selected or within 25 m.");
                    return false;
                }
            }

            ushort damage = mob.getHealthC() > 0 ? mob.getHealthC() : (ushort)1;
            bool hit = CombatManager.GetHandler(client).ApplyAbilityToNpc(mob, viewId, damage, CombatHandler.DefaultAbilityHitFx);
            if (!hit)
            {
                Reply(client, "?killtarget refused: target could not be damaged.");
                return false;
            }

            string name = mob.getName() ?? "NPC";
            Output.WriteDebugLog($"[DEV] ?killtarget killed {name} (view={viewId} entity={mob.getEntityId()} mission={mob.missionInstance}) for char={client.playerData.getCharID()}");
            Reply(client, $"[DEV] Killed {name} (view {viewId}).");
            return true;
        }

        private static bool TryResolveView(WorldClient client, ushort viewId, ushort? expectedSpawn, out Mob mob, out string reason)
        {
            mob = null;
            ClientView view = client.viewMan?.getViewById(viewId);
            if (view == null || !view.viewCreated || view.viewNeedsToBeDeleted)
            {
                reason = $"view {viewId} is not live.";
                return false;
            }

            if (expectedSpawn.HasValue && view.spawnId != expectedSpawn.Value)
            {
                reason = $"view {viewId} spawn changed.";
                return false;
            }

            mob = FindMobForEntity(client, view.entityId);
            if (mob == null)
            {
                reason = $"view {viewId} is not an NPC.";
                return false;
            }

            if (mob.isFriendly)
            {
                reason = $"{mob.getName() ?? "NPC"} (view {viewId}) is friendly.";
                return false;
            }

            if (mob.getIsDead() || mob.getHealthC() == 0)
            {
                reason = $"{mob.getName() ?? "NPC"} (view {viewId}) is already dead.";
                return false;
            }

            reason = null;
            return true;
        }

        private static bool TryFindNearestHostile(WorldClient client, out Mob bestMob, out ushort bestViewId)
        {
            bestMob = null;
            bestViewId = 0;
            if (client.viewMan == null || client.playerInstance == null) return false;

            double px = 0, py = 0, pz = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref px, ref py, ref pz);

            var candidates = new List<Mob>();
            var seen = new HashSet<ulong>();
            lock (client.playerData.missionMobs)
            {
                foreach (Mob m in client.playerData.missionMobs)
                {
                    if (m != null && seen.Add(m.getEntityId())) candidates.Add(m);
                }
            }
            if (WorldServer.mobs != null)
            {
                lock (WorldServer.mobs.SyncRoot)
                {
                    foreach (Mob m in WorldServer.mobs)
                    {
                        if (m != null && seen.Add(m.getEntityId())) candidates.Add(m);
                    }
                }
            }

            double maxDist2 = FallbackRadius * FallbackRadius;
            double bestDist2 = double.MaxValue;
            bool bestSameFloor = false;
            foreach (Mob m in candidates)
            {
                if (m.isFriendly || m.getIsDead() || m.getHealthC() == 0) continue;
                ClientView view = client.viewMan.FindViewForEntity(m.getEntityId());
                if (view == null || !view.viewCreated || view.viewNeedsToBeDeleted || view.ViewID <= 2) continue;

                double dx = m.getXPos() - px;
                double dy = m.getYPos() - py;
                double dz = m.getZPos() - pz;
                double dist2 = dx * dx + dy * dy + dz * dz;
                if (dist2 > maxDist2) continue;

                bool sameFloor = Math.Abs(dy) < 400;
                if (bestMob == null || (sameFloor && !bestSameFloor) || (sameFloor == bestSameFloor && dist2 < bestDist2))
                {
                    bestMob = m;
                    bestViewId = view.ViewID;
                    bestDist2 = dist2;
                    bestSameFloor = sameFloor;
                }
            }

            return bestMob != null;
        }

        private static Mob FindMobForEntity(WorldClient client, ulong entityId)
        {
            lock (client.playerData.missionMobs)
            {
                foreach (Mob m in client.playerData.missionMobs)
                {
                    if (m != null && m.getEntityId() == entityId) return m;
                }
            }
            if (WorldServer.mobs != null)
            {
                lock (WorldServer.mobs.SyncRoot)
                {
                    foreach (Mob m in WorldServer.mobs)
                    {
                        if (m != null && m.getEntityId() == entityId) return m;
                    }
                }
            }
            return null;
        }

        private static void Reply(WorldClient client, string text)
        {
            new ServerPackets().sendSystemChatMessage(client, text, "BROADCAST");
            client.FlushQueue();
        }
    }
}
