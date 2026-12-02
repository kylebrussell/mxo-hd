using System;
using System.Collections.Generic;
using System.Linq;
using hds.world.Structures;

namespace hds
{
    /// <summary>Friendly abilities resolve to players, never to the hostile damage fallback.</summary>
    public static class AbilitySupport
    {
        internal const ushort PersonalFirewall2 = 319;
        internal const ushort ViralShielding = 436;

        public static bool Handles(UInt16 id) => AbilityResurrection.Handles(id) || id==506 ||
            (AbilityCatalog.Find(id)?.Healing == true || AbilityBuffs.IsBuff(id) || AbilityHostile.IsSweep(id)) && !CombatSpecials.Handles(id);
        public static bool RequiresBuffer(ushort id) => id==506 || AbilityBuffs.IsBuff(id) ||
            (id != 868 && AbilityHostile.IsSweep(id)) || AbilityCatalog.Find(id)?.Modifiers.Any(m=>
                m.Text("StatModUpdateFunc")=="HOT" && m.Number("Duration")>0) == true;

        public static bool BufferFits(WorldClient target, ushort id) => !RequiresBuffer(id) ||
            AbilityBuffBuffer.CanApply(target,id,AbilityBuffs.TryGet(id,out var buff) ? buff : null);

        internal static bool IsGuardianSupport(ushort id) => id == 46 || id == 68 || id == 173 || id == PersonalFirewall2;

        internal static bool SightBlocked(WorldClient caster, WorldClient target, ushort id)
        {
            if (target == caster || !IsGuardianSupport(id)) return false;
            var entry = AbilityCatalog.Find(id);
            return entry?.Number("Ability/CastDirectObjects") == 0 &&
                entry.Number("Ability/DoesNOTRequireLOS") == 0 && !CombatSight.Between(caster, target);
        }

        public static WorldClient PlayerInView(WorldClient caster, UInt16 view, UInt16? spawn = null)
        {
            if (view <= 2) return caster;
            var target = caster.viewMan.getViewById(view);
            return target == null || !target.viewCreated || target.viewNeedsToBeDeleted ||
                spawn.HasValue && target.spawnId != spawn.Value
                ? null : SocialHandler.OnlineWhere(c => c.playerData.getEntityId() == target.entityId).FirstOrDefault();
        }

        public static bool FriendlyRecipient(WorldClient caster, WorldClient target) =>
            target == caster || PvpCombat.Check(caster,target) != PvpRules.Verdict.Allowed;

        private static bool InRange(WorldClient a, WorldClient b, double metres)
        {
            if (a.playerData.getDistrictId() != b.playerData.getDistrictId() || b.playerData.isDead || b.playerData.duelDeath) return false;
            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(b.playerInstance.Position.getValue(), ref x, ref y, ref z);
            return CombatCalculator.CalculateDistanceMetres(a.playerInstance.Position.getValue(), x, y, z) <= metres;
        }

        public static List<WorldClient> Targets(WorldClient caster, UInt16 id, UInt16 view, UInt16? spawn = null)
        {
            var entry = AbilityCatalog.Find(id);
            if (AbilityResurrection.Handles(id))
            {
                var corpse = PlayerInView(caster, view, spawn);
                return AbilityResurrection.CanTarget(caster, corpse, id) ? new List<WorldClient> { corpse } : new List<WorldClient>();
            }
            // Simulacra repairs require an owned pet, not a player selected through the generic heal fallback.
            if (entry?.Healing == true && !AbilityHealing.PlayerTarget(entry)) return new List<WorldClient>();
            bool group = entry?.Number("Ability/CastDirectObjects") == 9;
            if (group)
            {
                var team = SocialGroups.Instance.FindTeamOf(caster.playerData.getCharID());
                double radius = AbilityRadius.Metres(caster, id);
                return SocialHandler.OnlineWhere(c => (c == caster || team?.HasMember(c.playerData.getCharID()) == true) &&
                    InRange(caster, c, radius)).ToList();
            }
            // Self-only buffs ignore a selected hostile, as class and Hyper buffs did before.
            bool selfOnly = entry?.Number("Ability/CastDirectObjects") == 1;
            WorldClient target = !selfOnly && (entry?.FriendlyTarget == true || entry?.Healing == true)
                ? PlayerInView(caster, view, spawn) : caster;
            return target != null && FriendlyRecipient(caster,target) &&
                InRange(caster, target, entry?.Number("Ability/SelectionRange", 20) ?? 20)
                ? new List<WorldClient> { target } : new List<WorldClient>();
        }

        internal static uint RefusalReason(WorldClient caster, UInt16 id, UInt16 view, UInt16? spawn = null)
        {
            var entry = AbilityCatalog.Find(id);
            if (AbilityResurrection.Handles(id))
                return AbilityResurrection.RefusalReason(caster, PlayerInView(caster, view, spawn), id);
            if (entry?.Healing == true && !AbilityHealing.PlayerTarget(entry))
                return AbilityRefusals.InvalidTarget;
            if (entry?.Number("Ability/CastDirectObjects") == 9)
                return AbilityRefusals.InvalidTarget;
            bool selfOnly = entry?.Number("Ability/CastDirectObjects") == 1;
            WorldClient target = !selfOnly && (entry?.FriendlyTarget == true || entry?.Healing == true)
                ? PlayerInView(caster, view, spawn) : caster;
            if (target == null) return AbilityRefusals.InvalidTarget;
            if (!FriendlyRecipient(caster, target)) return AbilityRefusals.NotFriendlyTarget;
            if (target.playerData.isDead || target.playerData.duelDeath) return AbilityRefusals.InvalidTarget;
            if (caster.playerData.getDistrictId() == target.playerData.getDistrictId() &&
                !InRange(caster, target, entry?.Number("Ability/SelectionRange", 20) ?? 20))
                return AbilityRefusals.TargetOutOfRange;
            return AbilityRefusals.InvalidTarget;
        }

        public static void Land(WorldClient caster, UInt16 id, UInt16 view, Action<WorldClient> buffApplied = null, UInt16? spawn = null)
        {
            var entry = AbilityCatalog.Find(id);
            foreach (WorldClient target in Targets(caster, id, view, spawn))
            {
                if (SightBlocked(caster, target, id))
                {
                    Output.WriteDebugLog($"[ABILITY] {id} fizzles: sight lost to {TimedEffects.PlayerName(target)}");
                    continue;
                }
                if (!BufferFits(target,id))
                {
                    AbilityBuffBuffer.TellFull(caster, target, id);
                    continue;
                }
                if (entry?.Healing == true)
                {
                    UInt16 amount = AbilityHealing.Amount(caster, target, id);
                    var hot = entry.Modifiers.FirstOrDefault(m => m.Text("StatModUpdateFunc") == "HOT");
                    if (hot != null && hot.Number("Duration") > 0)
                    {
                        var effect = new TempMods.Effect { Ability = id, Mods = new[] { new TempMods.Mod
                        {
                            Kind = TempMods.KindLinked, Target = hot.Target == 0 ? (ushort)108 : hot.Target, Proc = TempMods.Proc.Hot,
                            MinValue = amount, MaxValue = amount, Seconds = (float)hot.Number("Duration"),
                            Interval = hot.Number("UpdateFuncInterval", TempMods.DotIntervalSeconds)
                        } } };
                        TimedEffects.Apply(TimedEffects.ForPlayer(target), effect, TimeUtils.GetSimTimeSeconds(), caster, TimedEffects.PlayerName(caster));
                    }
                    else
                    {
                        var mobius=HealImmediate(caster,target,id,()=>AbilityHandler.HealSelf(target,amount));
                        MobiusCode.Land(mobius);
                        if (amount > 0 && !target.playerData.isDead && !target.playerData.duelDeath)
                            AbilityMessages.TellHeal(caster, target, id, amount);
                    }
                    Output.WriteDebugLog("[ABILITY] Heal " + id + " -> " + TimedEffects.PlayerName(target) + " for " + amount);
                }
                UInt32 fx = (UInt32)(entry?.Modifiers.Select(m => m.Number("ActivationFX")).FirstOrDefault(n => n > 0) ?? 0);
                ServerPackets.SendPlayerAbilityEffect(target, fx);
                if (AbilityBuffs.Apply(target, id, caster)) buffApplied?.Invoke(target);
                if (!AbilityBuffs.HasClassSweep(id)) AbilityHostile.ApplySweep(caster, target, id);
                target.FlushQueue();
                if (!ReferenceEquals(caster, target)) caster.FlushQueue();
            }
        }

        // HealSelf synchronously invokes health-change callbacks. Capture before they can change lifecycle/removal.
        internal static MobiusCode.Invocation HealImmediate(WorldClient caster,WorldClient target,ushort id,Action heal)
        {
            var mobius=MobiusCode.CaptureForHeal(caster,target,id);
            heal();
            return mobius;
        }
    }
}
