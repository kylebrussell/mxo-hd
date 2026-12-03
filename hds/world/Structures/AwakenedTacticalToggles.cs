using System;
using System.Linq;

namespace hds
{
    /// <summary>Shipped PlayEnergizedFX and PlayPreciseFX toggle callbacks.</summary>
    internal static class AwakenedTacticalToggles
    {
        private const ushort Energized = 9, Precise = 15;
        private const uint EnergizedEffect = 671090444, PreciseEffect = 671090431;

        // ability/general.py PreciseBlow_Test / EnergizedAttacks_Test (stringtable_client)
        internal const uint PreciseBlowFail = 0xc6001a9b;     // ID_CLIENT_ABILITY_PRECISE_BLOW_FAIL "You may not use this ability when Energized Attacks is running."
        internal const uint EnergizedAttacksFail = 0xc6001a9f; // ID_CLIENT_ABILITY_ENERGIZED_ATTACKS_FAIL "You may not use this ability when Precise Blow is running."

        /// <summary>
        /// The shipped _Test failure: the caster's 81 67 line (both tests name EnergizedAttacksAbility 9, [0]) followed by
        /// the silent 80 ba reason 10, so the script's line is the only visible message (reason 6 made the stock client
        /// print its own tactic line as well).
        /// </summary>
        internal static byte[] ConflictLine(WorldClient caster, ushort ability)
        {
            string name = TimedEffects.PlayerName(caster);
            return AbilityMessages.AboutAbility(ability == Precise ? PreciseBlowFail : EnergizedAttacksFail, true, Energized, name, name, 0);
        }

        internal static void Refuse(WorldClient caster, ushort ability)
        {
            caster.messageQueue.addRpcMessage(ConflictLine(caster, ability));
            caster.messageQueue.addRpcMessage(AbilityRefusals.Encode(new AbilityRefusals.Record(ability, AbilityRefusals.NoClientMessage, 0)));
            caster.FlushQueue();
        }

        internal static void Schedule(AbilityBuffs.Active active, AbilityBuffs.DrainLifetime lifetime)
        {
            if (active.AbilityId != Energized && active.AbilityId != Precise) return;
            var entry = AbilityCatalog.Find(active.AbilityId);
            var modifier = entry?.Modifiers.FirstOrDefault(item => item.Text("StatModUpdateFunc") ==
                (active.AbilityId == Energized ? "PlayEnergizedFX" : "PlayPreciseFX"));
            double interval = modifier?.Number("UpdateFuncInterval") ?? 0;
            if (interval <= 0 || !lifetime.Current) return;

            uint effect = active.AbilityId == Energized ? EnergizedEffect : PreciseEffect;
            QueueNext();
            void QueueNext() => DelayedActions.AfterFor(lifetime.Client, interval, Tick);

            void Tick()
            {
                var client = lifetime.Client;
                if (!lifetime.Current || !client.IsCurrentEndpointOwner) return;
                bool keep = false;
                byte? counter = null;
                var combat = CombatManager.GetHandler(client);
                client.TransportFence.TryRun(lifetime.Transport, () =>
                {
                    lock (lifetime.Data.activeBuffs)
                    {
                        if (!lifetime.Current || lifetime.Data.isDead || lifetime.Data.duelDeath ||
                            !lifetime.Data.activeBuffs.TryGetValue(active.AbilityId, out var current) ||
                            !ReferenceEquals(current, active)) return;
                        keep = true;
                        if (!combat.isCombatRunning && combat.pvpFight?.IsActive != true && combat.pvpGunfire?.IsActive != true)
                            return;
                        counter = ServerPackets.QueuePlayerAbilityEffect(client, effect);
                    }
                });
                if (counter.HasValue && lifetime.Current)
                {
                    client.FlushQueue();
                    PvpFlag.ToWatchers(client, ServerPackets.BuildPlayerAbilityEffect(effect, counter.Value, false));
                }
                if (keep && lifetime.Current) QueueNext();
            }
        }
    }
}
