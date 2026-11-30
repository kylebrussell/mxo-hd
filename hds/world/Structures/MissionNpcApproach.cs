using System;
using System.Collections.Generic;
using System.Linq;

namespace hds
{
    /// <summary>
    /// Dev-only native QA aid: <c>?missionnpc [npc id | goal n]</c> moves the player beside the active mission's NPC on
    /// that NPC's own floor, facing it, and names the nav place (sector, region, polygon) in the own-view teleport. The stock
    /// client keeps the player on its nav mesh from that record, so an indoor stand must name the indoor polygon:
    /// <c>?gotopos</c> sends no place and drops the player through the floor. Without an argument the first open goal that
    /// names a spawned NPC is used, else the first living hostile an open DefeatAll still counts.
    /// </summary>
    internal static class MissionNpcApproach
    {
        internal const string Command = "?missionnpc";

        /// <summary>How far from the NPC the player stands: about a step, inside the client's talk and loot reach.</summary>
        internal const double StandUnits = 120;

        /// <summary>A stand is on the NPC's floor when its height is within half a storey (floors are 400 apart).</summary>
        internal const double SameFloorUnits = 150;

        internal readonly struct Target
        {
            internal readonly Mob Mob;
            internal readonly MissionObjective Goal;
            internal Target(Mob mob, MissionObjective goal) { Mob = mob; Goal = goal; }
        }

        internal readonly struct Stand
        {
            internal readonly double X, Y, Z;
            internal readonly NavLocation Place;
            internal readonly byte Yaw;
            internal Stand(double x, double y, double z, NavLocation place, byte yaw) { X = x; Y = y; Z = z; Place = place; Yaw = yaw; }
            internal string TpCommand => FormattableString.Invariant(
                $"?tp {X:0.###} {Y:0.###} {Z:0.###} {Place.sector:x} {Place.region:x} {Place.polygon:x} - {Yaw:x}");
        }

        private static readonly MissionGoalType[] NpcGoals = { MissionGoalType.Talk, MissionGoalType.Get, MissionGoalType.Give,
            MissionGoalType.Defeat, MissionGoalType.Loot, MissionGoalType.Escort, MissionGoalType.Protect };

        private static bool Names(MissionObjective o) => Array.IndexOf(NpcGoals, o.type) >= 0;

        // A corpse only serves a Loot goal; every other goal wants the living NPC.
        private static bool Serves(MissionProgress progress, MissionObjective o, Mob mob) =>
            o.type == MissionGoalType.DefeatAll
                ? !mob.isFriendly && !mob.getIsDead() && MissionRuntime.CountsForDefeatAll(progress, mob, o)
                : Names(o) && o.Has(mob.missionNpcId) && (o.type == MissionGoalType.Loot || !mob.getIsDead());

        /// <summary>Which spawned NPC the arguments ask for. args are the words after the command.</summary>
        internal static bool TryChoose(MissionProgress progress, IReadOnlyList<Mob> mobs, IReadOnlyList<string> args,
            out Target target, out string refusal)
        {
            target = default; refusal = null;
            if (progress?.Phase == null) { refusal = "no active mission"; return false; }
            var open = progress.OpenObjectives().ToList();
            if (args.Count == 0)
            {
                foreach (var goal in open.Where(Names).Concat(open.Where(o => o.type == MissionGoalType.DefeatAll)))
                {
                    Mob mob = mobs.FirstOrDefault(m => Serves(progress, goal, m));
                    if (mob != null) { target = new Target(mob, goal); return true; }
                }
                refusal = open.Count == 0 ? "no open goal" : "no spawned NPC serves an open goal";
                return false;
            }
            if (args.Count == 2 && args[0].Equals("goal", StringComparison.OrdinalIgnoreCase) && int.TryParse(args[1], out int number))
            {
                var goal = open.FirstOrDefault(o => o.goal == number);
                if (goal == null) { refusal = "goal " + number + " is not open"; return false; }
                Mob mob = mobs.FirstOrDefault(m => Serves(progress, goal, m));
                if (mob == null) { refusal = "no spawned NPC serves goal " + number; return false; }
                target = new Target(mob, goal); return true;
            }
            if (args.Count == 1 && ushort.TryParse(args[0], out ushort id) && id != 0)
            {
                Mob mob = mobs.Where(m => m.missionNpcId == id).OrderBy(m => m.getIsDead()).FirstOrDefault();
                if (mob == null) { refusal = "mission NPC " + id + " is not spawned"; return false; }
                target = new Target(mob, open.FirstOrDefault(o => Serves(progress, o, mob)));
                return true;
            }
            refusal = "usage: " + Command + " [npc id | goal n]";
            return false;
        }

        /// <summary>
        /// A walkable stand about a step from the NPC, on its floor, reached in a straight line from the NPC (no wall
        /// between), facing it. The NPC's own polygon is the last resort. False when the NPC isn't on the nav mesh.
        /// </summary>
        internal static bool TryStand(ushort district, double x, double y, double z, out Stand stand, out string refusal)
        {
            stand = default; refusal = null;
            if (!NavMesh.Locate(district, x, y, z, out NavLocation own))
            {
                refusal = FormattableString.Invariant($"the NPC at {x:0},{y:0},{z:0} is not on the nav mesh");
                return false;
            }
            double[] from = { x, y, z };
            for (int step = 0; step < 8; step++)
            {
                double angle = step * Math.PI / 4;
                double cx = x + StandUnits * Math.Sin(angle), cz = z + StandUnits * Math.Cos(angle);
                if (!NavMesh.Project(district, cx, y, cz, out NavPoint p, maxDistance: 40, reachableFrom: from, requireDirect: true)) continue;
                if (Math.Abs(p.y - y) > SameFloorUnits || p.location.indoors != own.indoors) continue;
                stand = new Stand(p.x, p.y, p.z, p.location, MobAggro.YawTowards(p.x, p.z, x, z));
                return true;
            }
            stand = new Stand(x, own.floorY + 95, z, own, 0);
            return true;
        }

        internal static string Describe(Target target, Stand stand) =>
            FormattableString.Invariant($"[MISSION-NPC] beside '{target.Mob.getName()}' (npc {target.Mob.missionNpcId}, goal ") +
            (target.Goal == null ? "none" : target.Goal.goal + ":" + target.Goal.type) +
            FormattableString.Invariant($") at {stand.X:0},{stand.Y:0},{stand.Z:0} sector {stand.Place.sector:x} region {stand.Place.region:x} polygon {stand.Place.polygon:x}. Repeat: ") +
            stand.TpCommand;

        /// <summary>Runs the command for this client and returns the chat reply.</summary>
        internal static string Run(WorldClient client, IReadOnlyList<string> args)
        {
            List<Mob> mobs;
            lock (client.playerData.missionMobs) mobs = new List<Mob>(client.playerData.missionMobs);
            if (!TryChoose(client.playerData.missionProgress, mobs, args, out Target target, out string refusal) ||
                !TryStand((ushort)client.playerData.getDistrictId(), target.Mob.getXPos(), target.Mob.getYPos(), target.Mob.getZPos(),
                    out Stand stand, out refusal))
                return "[MISSION-NPC] " + Command + " refused: " + refusal;

            client.playerData.teleportCounter = (byte)(client.playerData.teleportCounter % 255 + 1);
            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(stand.X, stand.Y, stand.Z));
            client.playerInstance.YawInterval.setValue(stand.Yaw);
            client.messageQueue.addObjectMessage(PacketsUtils.createTeleportPacket((float)stand.X, (float)stand.Y, (float)stand.Z,
                stand.Place.sector, stand.Place.region, stand.Place.polygon, client.playerData.teleportCounter, stand.Yaw), false);
            return Describe(target, stand);
        }
    }
}
