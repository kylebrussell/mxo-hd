using System;
using System.Runtime.CompilerServices;
using hds.shared;

namespace hds
{
    /// <summary>
    /// The activation bar of a mission computer's Hack (docs/COMPUTER-HACK-ACTIVATION.md). Client-settled: the stock client
    /// sends 80 c7 at once with no timer of its own (use path 625d73e4); the server starts the bar with 80 ac
    /// (handler 6217591f: Ability u32 +2, GameObjectId u32 +6, UsableIndex u32 +10, CastingTime f32 +14) and cancels it
    /// with 80 ad. Server choice, no retail measurement: the duration formula below and when the bar cancels.
    /// </summary>
    public static class ComputerHackActivation
    {
        public const ushort HackerAbility = 52, ComputerHacking = 643;
        public const byte HackUse = 4;

        // Computer (GOB 3) HackUsable as stored: ActivationTime_BaseDuration 10, _MinDuration 2, _MaxDuration 20,
        // _ModAttribute 643 Computer Hacking, _ModMult 0.75 (no stored Complexity). How they combine is unshipped.
        public const double BaseSeconds = 10, MinSeconds = 2, MaxSeconds = 20, ModMult = 0.75;
        // Server choice, no retail measurement: clamp(base - skill x ModMult / SkillDivisor, min, max).
        public const double SkillDivisor = 10;
        /// <summary>Moving farther than this from where the Hack started cancels it (server choice).</summary>
        public const double MoveToleranceUnits = 50;
        private const double PollSeconds = 0.25;

        /// <summary>80 ad reasons the client maps to text (62175b1c): 1 movement, 3 combat, 4 interact.</summary>
        public const byte CancelMovement = 1, CancelCombat = 3, CancelInteract = 4;

        public static double Duration(int skill) =>
            Math.Clamp(BaseSeconds - Math.Max(0, skill) * ModMult / SkillDivisor, MinSeconds, MaxSeconds);

        /// <summary>80 ac naming the usable. A view-spawned mission computer is not in the client's static object map, so
        /// GameObjectId stays 0 and the bar shows Hacker's name.</summary>
        public static byte[] StartPacket(float seconds, uint gameObjectId = 0)
        {
            var bytes = new byte[18];
            bytes[0] = 0x80; bytes[1] = 0xac;
            Buffer.BlockCopy(BitConverter.GetBytes((uint)HackerAbility), 0, bytes, 2, 4);
            Buffer.BlockCopy(BitConverter.GetBytes(gameObjectId), 0, bytes, 6, 4);
            Buffer.BlockCopy(BitConverter.GetBytes((uint)HackUse), 0, bytes, 10, 4);
            Buffer.BlockCopy(BitConverter.GetBytes(seconds), 0, bytes, 14, 4);
            return bytes;
        }

        public sealed class Pending
        {
            internal MissionProgress Progress; internal MissionObjective Objective; internal MissionObjectState State;
            internal ulong Entity; internal int Phase, World, Life; internal long Generation;
            internal double X, Y, Z, Ends; internal float Seconds;
        }

        private sealed class Slot { public long Generation; public Pending Current; }
        private static readonly ConditionalWeakTable<WorldClient, Slot> slots = new ConditionalWeakTable<WorldClient, Slot>();

        public static bool IsPending(WorldClient client) =>
            slots.TryGetValue(client, out var slot) && slot.Current != null;

        internal static Pending CurrentFor(WorldClient client) =>
            slots.TryGetValue(client, out var slot) ? slot.Current : null;

        /// <summary>Starts the bar. Caller holds the mission lock and has passed the rule's loaded check.</summary>
        internal static Pending Start(WorldClient client, MissionProgress progress, MissionObjective objective, MissionObjectState state)
        {
            var data = client.playerData;
            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref x, ref y, ref z);
            int skill = AbilityStats.Player(client, ComputerHacking);
            float seconds = (float)Duration(skill);
            var slot = slots.GetOrCreateValue(client);
            var pending = new Pending
            {
                Progress = progress, Objective = objective, State = state, Entity = state.entity, Phase = progress.phaseIndex,
                World = data.worldGeneration, Life = data.lifeGeneration, Generation = ++slot.Generation,
                X = x, Y = y, Z = z, Seconds = seconds, Ends = TimeUtils.GetSimTimeSeconds() + seconds
            };
            slot.Current = pending;
            client.messageQueue.addRpcMessage(StartPacket(seconds));
            Output.WriteDebugLog($"[HACK-BAR] start char={data.getCharID()} skill643={skill} seconds={seconds:0.###}");
            Poll(client, pending);
            return pending;
        }

        private static void Poll(WorldClient client, Pending pending)
        {
            double wait = Math.Min(PollSeconds, Math.Max(0, pending.Ends - TimeUtils.GetSimTimeSeconds()));
            DelayedActions.AfterFor(client, wait, () =>
            {
                var data = client.playerData;
                if (data == null) return;
                lock (data.missionSync)
                {
                    if (!Current(client, pending)) return;
                    byte? reason = CancelReason(client, pending);
                    if (reason.HasValue) { Cancel(client, pending, reason.Value); return; }
                    if (TimeUtils.GetSimTimeSeconds() < pending.Ends) { Poll(client, pending); return; }
                }
                MissionRuntime.FinishComputerHack(client, pending);
            });
        }

        internal static bool Current(WorldClient client, Pending pending) =>
            slots.TryGetValue(client, out var slot) && ReferenceEquals(slot.Current, pending) && slot.Generation == pending.Generation;

        /// <summary>Why the bar must stop, or null while it may continue.</summary>
        internal static byte? CancelReason(WorldClient client, Pending pending)
        {
            var data = client.playerData;
            if (data == null || !data.getOnWorld() || data.worldChangePending || data.isDead || data.duelDeath ||
                data.worldGeneration != pending.World || data.lifeGeneration != pending.Life)
                return CancelInteract;
            var progress = data.missionProgress;
            if (!ReferenceEquals(progress, pending.Progress) || progress.failed || progress.phaseIndex != pending.Phase ||
                !progress.IsOpen(pending.Objective) || !progress.objects.ContainsValue(pending.State) || pending.State.entity != pending.Entity)
                return CancelInteract;
            if (InCombat(client)) return CancelCombat;
            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref x, ref y, ref z);
            double dx = x - pending.X, dy = y - pending.Y, dz = z - pending.Z;
            if (dx * dx + dy * dy + dz * dz > MoveToleranceUnits * MoveToleranceUnits) return CancelMovement;
            return null;
        }

        internal static bool InCombat(WorldClient client)
        {
            var handler = CombatManager.FindHandler(client);
            return handler != null && (handler.isCombatRunning || handler.HasActiveInterlock) || DuelHandler.DuelOf(client) != null;
        }

        /// <summary>Ends this bar without a result (80 ad).</summary>
        internal static void Cancel(WorldClient client, Pending pending, byte reason, bool flush = true)
        {
            if (!Release(client, pending)) return;
            client.messageQueue.addRpcMessage(AbilityCastInterrupts.CancelPacket(HackerAbility, reason));
            if (flush) client.FlushQueue();
            Output.WriteDebugLog($"[HACK-BAR] cancel char={client.playerData?.getCharID()} reason={reason}");
        }

        /// <summary>Claims the pending bar exactly once; false when it already ended or was replaced.</summary>
        internal static bool Release(WorldClient client, Pending pending)
        {
            if (!slots.TryGetValue(client, out var slot) || !ReferenceEquals(slot.Current, pending)) return false;
            slot.Current = null;
            slot.Generation++;
            return true;
        }
    }
}
