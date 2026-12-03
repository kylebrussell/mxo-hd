using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;

namespace hds
{
    /// <summary>
    /// Combat-style special attacks whose behaviour the generic executors did not cover. Everything comes from the stored
    /// GOB fields (data/ability_catalog.json) and the client's own scripts:
    /// <list type="bullet">
    /// <item>Poison Knife 146, Wounding Throw 281, Sever Artery 341: their ThrownDOT (tempmods.py 935: the shared
    /// <see cref="TempMods.DotTick"/> formula) and Sever Artery's fixed 30 s debuffs, as timed effects on the target
    /// (executed by AbilityHostile's catalog debuffs; this class keeps their damage off the generic fallback).</item>
    /// <item>Berserker Attack 535, Aerial Takedown 411 and Side Roll Escape 121: WhenEnabled 1 modifiers applied to the caster on landing.
    /// Side Roll Escape (TestFunction 6, the ILDB's "Withdraw Sideroll" moves) then leaves the fight.</item>
    /// <item>Taunt 647: TauntAggro (tempmods.py 1281) on the NPCs within RadiusOfEffect: AI.setMostHated(caster).</item>
    /// <item>Wooden Stake / Silver Bullet / Holy Water Attack (207, 208, 547) and their Enhanced versions (1022, 1024,
    /// 1023): ability/general.py's DirectObject functions, 10 damage, x10 (x75 Enhanced) against an NPC with the matching
    /// NPCKilledOnlyBy* ability.</item>
    /// </list>
    /// </summary>
    public static class CombatSpecials
    {
        public const ushort PoisonKnife = 146, WoundingThrow = 281, SeverArtery = 341, BerserkerAttack = 535, Taunt = 647,
            SideRollEscape = 121, BackRollEscape = 122, CartwheelEscape = 292, WoodenStake = 207, SilverBullet = 208, HolyWater = 547, ConcealedShot = 504, WoodenStakePlus = 1022,
            HolyWaterPlus = 1023, SilverBulletPlus = 1024, PistolEvasive = 242, WoundingShot = 253, DeadlyShot = 454, SniperShot = 505;
        public const ushort KilledOnlyByHolyWater = 432, KilledOnlyBySilver = 463, KilledOnlyByWood = 464;

        internal const ushort PistolBarrage = 244, SlidingVolley = 249, ControlledBurst = 250, ThreeRoundBurst = 256,
            FullAuto = 494, FullAutoRedux = 496;
        public const ushort DualPistolPointBlank = 499, DualPistolDash = 500, PistolWhip = 501, DualPistolExecution = 502;
        public const ushort RifleButtSmash = 453;

        internal static bool IsWithdrawalSpecial(ushort? ability) =>
            ability == Stealth.VanishAbility || IsRifleEscape(ability);

        internal static bool IsRifleEscape(ushort? ability) => ability == RifleButtSmash &&
            AbilityCatalog.Find(RifleButtSmash)?.Number("Ability/TestFunction", -1) == 6;

        internal static bool IsFullAuto(ushort? ability) => ability == FullAuto || ability == FullAutoRedux;

        internal static bool ProtectsTimedGunCast(ushort ability) =>
            ability == 126 || ability == 176 || ability == PistolBarrage || ability == ControlledBurst ||
            ability == ThreeRoundBurst || ability == DualPistolExecution || IsFullAuto(ability);

        internal static bool KeepsQueuedOpponent(ushort? ability) =>
            ability == 126 || ability == 176 || ability == SlidingVolley || ability == PistolEvasive ||
            ability == PistolBarrage || ability == DualPistolExecution || IsFullAuto(ability) || IsInstantDualPistolSpecial(ability) || IsWithdrawalSpecial(ability);

        internal static bool IsInstantDualPistolSpecial(ushort? ability) =>
            ability == DualPistolPointBlank || ability == PistolWhip;

        internal static bool HasEquippedDualHandguns(WorldClient caster) =>
            RangedWeapons.GetStats(SharpshooterFreeFire.EquippedWeapon(caster))?.Category == "IWDH";

        internal static bool HasEquippedDualSubmachineGuns(WorldClient caster) =>
            RangedWeapons.GetStats(SharpshooterFreeFire.EquippedWeapon(caster))?.Category == "IWDS";

        internal static bool HasTimedSpecialWeapon(WorldClient caster, ushort ability) => ability switch
        {
            126 => CombatAnimations.HasRequiredGunWeapon(caster, ability),
            176 => CombatAnimations.HasRequiredGunWeapon(caster, ability),
            ThreeRoundBurst => HasEquippedRifle(caster),
            PistolBarrage => HasEquippedDualHandguns(caster),
            DualPistolExecution => HasEquippedDualHandguns(caster),
            _ => HasEquippedDualSubmachineGuns(caster)
        };

        // ability/general.py 9-17
        public const int WoodenStakeDamage = 10, SilverBulletDamage = 10, HolyWaterDamage = 10;
        public const int ExileDamageMultiplier = 10, EnhancedExileDamageMultiplier = 75;

        private static readonly HashSet<ushort> thrownDots = new HashSet<ushort> { PoisonKnife, WoundingThrow, SeverArtery };
        private const ushort AerialTakedown = 411;
        private const ushort IronGuard = 139;
        private static readonly HashSet<ushort> casterBuffs = new HashSet<ushort> { BerserkerAttack, SideRollEscape, AerialTakedown, CartwheelEscape, PistolEvasive, IronGuard };
        private static readonly Dictionary<ushort, ushort> exileWeakness = new Dictionary<ushort, ushort>
        {
            { WoodenStake, KilledOnlyByWood }, { WoodenStakePlus, KilledOnlyByWood },
            { SilverBullet, KilledOnlyBySilver }, { SilverBulletPlus, KilledOnlyBySilver },
            { HolyWater, KilledOnlyByHolyWater }, { HolyWaterPlus, KilledOnlyByHolyWater },
        };

        internal const ushort HinderingShot = 130, CripplingShot = 450;

        internal static uint? HinderingShotRefusal(WorldClient caster)
        {
            var fight = CombatManager.GetHandler(caster);
            if (fight.isCombatRunning || fight.HasActiveInterlock) return AbilityRefusals.MustBeOutsideCombat;
            if (!AbilityPassives.IsLoaded(caster, HinderingShot)) return AbilityRefusals.NotLoaded;
            // The shipped ReqCategory is IWHg, the single-handgun category.
            if (RangedWeapons.GetStats(SharpshooterFreeFire.EquippedWeapon(caster))?.Category != "IWHg")
                return AbilityRefusals.RequiredItemCategory;
            if (CombatStyles.Active(caster) != CombatStyles.RequiredStyle(HinderingShot)) return AbilityRefusals.WrongStyle;
            return null;
        }

        // These shipped Rifles openers have CastWhenUsed = 1 and cast for two seconds.
        public static bool IsRifleOpener(ushort id)
        {
            id = AbilityCatalog.Canonical(id);
            return id == WoundingShot || id == 254 || id == 255 || id == CripplingShot || id == DeadlyShot;
        }

        internal static bool HasEquippedRifle(WorldClient caster) =>
            RangedWeapons.GetStats(SharpshooterFreeFire.EquippedWeapon(caster))?.Category == "IWRf";

        public static bool Handles(ushort id)
        {
            id = AbilityCatalog.Canonical(id);
            return thrownDots.Contains(id) || casterBuffs.Contains(id) || exileWeakness.ContainsKey(id) ||
                id == Taunt || id == BackRollEscape;
        }

        /// <summary>What the server does for the special (the ability audit's text).</summary>
        public static string Describe(ushort id)
        {
            id = AbilityCatalog.Canonical(id);
            if (IsRifleOpener(id)) return "Rifles opener: 2-second cast outside combat; damage and effects at cast completion";
            if (IsDualSmgConeOpener(id)) return "Dual SMG cone opener selects a live hostile within 8 m outside combat and checks the same spawn on landing";
            if (id == AwakenedPowerShot.Id) return "Power Shot: live current interlock opponent only; shipped function-4 melee damage and independent capped caster Inner Strength on landing; retail scaling and cost pending";
            if (thrownDots.Contains(id)) return id == SeverArtery
                ? "stored ThrownDOT + 30 s slow/ForceCombat debuffs on the target; sourced10% init/2.5s RandomCombatStateChance chooses199/200/201 for10s"
                : "stored ThrownDOT on the target (script tick)";
            if (id == BackRollEscape) return "on landing: leaves the fight (TestFunction 6 inferred); target Enraged 10 s";
            if (id == CartwheelEscape) return "on landing: caster Combat Evasion +25 for 30s from stored WhenEnabled 1 modifier";
            if (id == SideRollEscape) return "on landing: caster Combat Evasion buff, then leaves the fight (TestFunction 6 inferred)";
            if (casterBuffs.Contains(id)) return "on landing: caster buff from stored WhenEnabled 1 modifiers";
            if (id == Taunt) return "TauntAggro: NPCs in radius hate caster most and turn on them; humans unaffected";
            if (exileWeakness.ContainsKey(id)) return "general.py damage 10, x" +
                (id >= WoodenStakePlus ? EnhancedExileDamageMultiplier : ExileDamageMultiplier) + " vs NPCKilledOnlyBy" +
                (exileWeakness[id] == KilledOnlyByWood ? "Wood" : exileWeakness[id] == KilledOnlyBySilver ? "Silver" : "HolyWater") +
                " (NPC weakness by name: server policy)";
            return null;
        }

        /// <summary>Moves used on an enemy target (they go through the round queue or land on the target when cast).</summary>
        public static bool TargetsEnemy(ushort id) => Handles(id) && AbilityCatalog.Canonical(id) != Taunt;

        internal const ushort SuppressionFire = 248, PinningFire = 492, DirectFire = 493;
        internal static bool IsAdvancedDualSmgConeOpener(ushort id) => id == PinningFire || id == DirectFire;
        internal static bool IsDualSmgConeOpener(ushort id) => id == 247 || id == SuppressionFire || IsAdvancedDualSmgConeOpener(id);

        internal static uint? DualSmgConeRefusal(WorldClient caster, ushort id, ushort view, ushort? spawn)
        {
            if (!AbilityPassives.IsLoaded(caster, id)) return AbilityRefusals.NotLoaded;
            var fight = CombatManager.GetHandler(caster);
            if (fight.isCombatRunning || fight.HasActiveInterlock) return AbilityRefusals.MustBeOutsideCombat;
            if (RangedWeapons.GetStats(SharpshooterFreeFire.EquippedWeapon(caster))?.Category != "IWDS")
                return AbilityRefusals.RequiredItemCategory;
            if (IsAdvancedDualSmgConeOpener(id) && CombatStyles.Active(caster) != CombatStyles.RequiredStyle(id))
                return AbilityRefusals.WrongStyle;
            if (!spawn.HasValue || !AbilityTargets.HasLiveAttackSelection(caster, view, spawn, requireOpponent: true))
                return AbilityRefusals.InvalidTarget;
            if (!AbilityTargets.WithinSelectionRange(caster, id, view)) return AbilityRefusals.TargetOutOfRange;
            if (!AbilityTargets.HasSelectionSight(caster, AbilityCatalog.Find(id), view)) return AbilityRefusals.TargetNotInSight;
            return null;
        }

        /// <summary>Abilities that act around the caster when the cast ends (no target needed).</summary>
        public static bool ActsOnCast(ushort id) => AbilityCatalog.Canonical(id) == Taunt;

        // ---- timed effects on the target ----
        // The thrown DOTs' stored ThrownDOT and fixed debuffs are UDB0 catalog debuffs: AbilityHostile.Catalog executes
        // them through TempMods.TryGet (including the explicitly scoped341 random-state callback).

        // ---- buffs on the caster ----

        public static bool TryCasterBuff(ushort id, out AbilityBuffs.Buff buff)
        {
            buff = null;
            id = AbilityCatalog.Canonical(id);
            if (!casterBuffs.Contains(id)) return false;
            var mods = AbilityCatalog.Find(id)?.Modifiers.Where(m => m.Number("WhenEnabled", -1) == 1 && m.Target != 0 &&
                m.Number("DurationType", -1) == 0 && m.Number("MinValue") == m.Number("MaxValue")).ToList();
            if (mods == null || mods.Count == 0) return false;
            buff = new AbilityBuffs.Buff
            {
                Seconds = (float)mods.Max(m => m.Number("Duration")),
                Modifiers = mods.Select(m => new AbilityBuffs.Modifier(AbilityBuffs.KindStat, m.Target, (int)m.Number("MinValue"))).ToArray()
            };
            return true;
        }

        // ---- Exile weapons ----

        /// <summary>The NPCKilledOnlyBy* ability an NPC has. The NPC templates that grant them are not shipped; this server
        /// gives them by name: vampires wood, werewolves silver, zombies holy water (zombie-virus characters receive
        /// NPCKilledOnlyByHolyWater, tempmods.py 2912/2940). Server policy, not retail data.</summary>
        public static ushort Weakness(string npcName)
        {
            string name = npcName ?? "";
            if (name.IndexOf("Vampire", StringComparison.OrdinalIgnoreCase) >= 0) return KilledOnlyByWood;
            if (name.IndexOf("Werewolf", StringComparison.OrdinalIgnoreCase) >= 0 ||
                name.IndexOf("Lycan", StringComparison.OrdinalIgnoreCase) >= 0) return KilledOnlyBySilver;
            if (name.IndexOf("Zombie", StringComparison.OrdinalIgnoreCase) >= 0) return KilledOnlyByHolyWater;
            return 0;
        }

        private sealed class WeaknessOverride { public ushort Ability; }
        private static readonly ConditionalWeakTable<Mob, WeaknessOverride> weaknessOverrides = new ConditionalWeakTable<Mob, WeaknessOverride>();

        /// <summary>The NPC's weakness: a dev override (?exileweakness, MXO_DEV_COMMANDS=1) or the name policy.</summary>
        public static ushort Weakness(Mob mob)
        {
            if (mob == null) return 0;
            return weaknessOverrides.TryGetValue(mob, out WeaknessOverride o) ? o.Ability : Weakness(mob.getName());
        }

        public static void SetWeakness(Mob mob, ushort ability) => weaknessOverrides.AddOrUpdate(mob, new WeaknessOverride { Ability = ability });

        /// <summary>?exileweakness wood|silver|holywater|none: the NPCKilledOnlyBy* id, or null for an unknown word.</summary>
        public static ushort? WeaknessNamed(string word) => (word ?? "").ToLowerInvariant() switch
        {
            "wood" => KilledOnlyByWood, "silver" => KilledOnlyBySilver, "holywater" => KilledOnlyByHolyWater, "none" => 0,
            _ => (ushort?)null
        };

        public static bool IsExileWeapon(ushort id) => exileWeakness.ContainsKey(AbilityCatalog.Canonical(id));

        // general.py passes Melee for stakes/water and Ranged for silver to dealAbilityDamage.
        internal static int ExileDamageType(ushort id) => AbilityCatalog.Canonical(id) switch
        {
            WoodenStake => 0,
            WoodenStakePlus => 0,
            HolyWater => 0,
            HolyWaterPlus => 0,
            SilverBullet => 1,
            SilverBulletPlus => 1,
            _ => -1
        };

        /// <summary>general.py's damage: 10, times 10 (75 for the Enhanced versions) against the matching weakness.</summary>
        public static ushort ExileDamage(ushort id, ushort targetWeakness)
        {
            id = AbilityCatalog.Canonical(id);
            if (!exileWeakness.TryGetValue(id, out ushort weakness)) return 0;
            int damage = id == SilverBullet || id == SilverBulletPlus ? SilverBulletDamage :
                id == HolyWater || id == HolyWaterPlus ? HolyWaterDamage : WoodenStakeDamage;
            bool enhanced = id == WoodenStakePlus || id == SilverBulletPlus || id == HolyWaterPlus;
            if (targetWeakness == weakness) damage *= enhanced ? EnhancedExileDamageMultiplier : ExileDamageMultiplier;
            return (ushort)damage;
        }

        /// <summary>The damage a landed special does instead of the generic attack-ability fallback, or null.</summary>
        public static ushort? Damage(ushort id, Mob mob)
        {
            if (IsExileWeapon(id)) return ExileDamage(id, Weakness(mob));
            // These moves retain the ordinary hit before applying their landed caster modifiers.
            ushort canonical = AbilityCatalog.Canonical(id);
            if (canonical == AerialTakedown || canonical == PistolEvasive || canonical == IronGuard) return null;
            return Handles(id) ? (ushort)0 : (ushort?)null;
        }

        /// <summary>Player-target damage override for Exile weapons (general.py checks NPCKilledOnlyByHolyWater on players too).</summary>
        public static ushort? PlayerDamage(ushort id, WorldClient target)
        {
            if (IsExileWeapon(id)) return ExileDamage(id, HolyWaterCure.Weakness(target));
            return Damage(id, null);
        }

        /// <summary>After a move lands: the caster's buff, and Side Roll Escape's withdrawal.</summary>
        public static void Landed(WorldClient caster, ushort id)
        {
            id = AbilityCatalog.Canonical(id);
            if (id == AwakenedPowerShot.Id) AwakenedPowerShot.Landed(caster);
            if (casterBuffs.Contains(id) && AbilityBuffs.Apply(caster, id)) caster.FlushQueue();
            if (id == SideRollEscape || id == BackRollEscape || id == CartwheelEscape)
            {
                byte[] leave = null;
                DelayedActions.AfterFor(caster, 0, () => CombatManager.GetHandler(caster).ProcessLeaveCloseCombat(ref leave));
                string label = id == CartwheelEscape ? "Cartwheel Escape"
                    : id == BackRollEscape ? "Back Roll Escape" : "Side Roll Escape";
                Output.WriteDebugLog("[SPECIAL] " + label + ": " + caster.playerData.getCharID() + " rolls out of the fight");
            }
        }

        // ---- Taunt ----

        private sealed class TauntRecord
        {
            public readonly WorldClient Taunter;
            public readonly WeakReference<WorldClient> ScopedOwner;
            public readonly Func<bool> Current;
            public TauntRecord(WorldClient owner, Func<bool> current)
            { Taunter=current==null?owner:null; ScopedOwner=current==null?null:new WeakReference<WorldClient>(owner); Current=current; }
            public WorldClient Owner => ScopedOwner!=null ? ScopedOwner.TryGetTarget(out var owner)?owner:null : Taunter;
        }
        private sealed class TauntState { public TauntRecord Record; }
        private static readonly ConditionalWeakTable<Mob, TauntState> taunts = new ConditionalWeakTable<Mob, TauntState>();

        private static TauntRecord CurrentTaunt(Mob mob)
        {
            if (mob == null || !taunts.TryGetValue(mob, out TauntState state)) return null;
            TauntRecord record;
            lock(state) record=state.Record;
            // Never invoke lifecycle observations under the owner lock.
            if(record==null || record.Current==null || record.Current())return record;
            lock(state)if(ReferenceEquals(state.Record,record))state.Record=null;
            return null;
        }
        public static WorldClient MostHated(Mob mob) => CurrentTaunt(mob)?.Owner;

        /// <summary>TauntAggro: every hostile NPC around the caster now hates the caster most; one that is not already
        /// fighting the caster turns on them. Returns the NPCs taunted.</summary>
        public static List<Mob> CastTaunt(WorldClient caster)
        {
            var taunted = new List<Mob>();
            var entry = AbilityCatalog.Find(Taunt);
            double radius = entry?.Number("Ability/RadiusOfEffect") ?? 0;
            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(caster.playerInstance.Position.getValue(), ref x, ref y, ref z);
            ushort district = (ushort)caster.playerData.getDistrictId();
            lock (WorldServer.mobs.SyncRoot)
                foreach (Mob mob in WorldServer.mobs)
                {
                    if (mob.isFriendly || mob.getIsDead() || mob.getDistrict() != district) continue;
                    if (!AbilityTargets.WithinArea(x, y, z, mob.getXPos(), mob.getYPos(), mob.getZPos(), radius)) continue;
                    var view = caster.viewMan.FindViewForEntity(mob.getEntityId());
                    if (view?.viewCreated != true || view.viewNeedsToBeDeleted) continue;
                    taunted.Add(mob);
                }
            foreach (Mob mob in taunted)
            {
                ApplyNpcTaunt(caster, mob);
            }
            // TauntAggro's human branch: hostile players in the same radius are not taunted; both sides get a line.
            foreach (WorldClient player in AbilityHostile.PlayersInArea(caster, x, y, z, radius))
                TellTauntImmune(caster, player);
            return taunted;
        }

        // stringtable_client, tempmods.py TauntAggro (1281-1290)
        public const uint CannotTauntHumans = 0x600000f5; // ID_ABILITY_CANNOT_TAUNT_HUMANS "Redpills are immune to taunt!"
        public const uint TauntTarget = 0xc6001950;       // ID_CLIENT_ABILITY_TAUNT_TARGET "%2s taunts you."

        /// <summary>
        /// TauntAggro on a non-NPC subject (tempmods.py:1283-1286): the caster gets ID_ABILITY_CANNOT_TAUNT_HUMANS and the
        /// player ID_CLIENT_ABILITY_TAUNT_TARGET, both naming TauntAbility (647) with no extra data ([0]), and nothing else.
        /// The NPC branch's ID_CLIENT_ABILITY_TAUNT_CASTER call passes tempMod.Source where SendAbilityOutputToCasterMsg
        /// wants a message object (msg.subjectLocator), so it raises after setMostHated and sends no line; none is sent here.
        /// </summary>
        internal static void TellTauntImmune(WorldClient caster, WorldClient player)
        {
            string casterName = TimedEffects.PlayerName(caster), playerName = TimedEffects.PlayerName(player);
            if (caster.messageQueue != null)
            {
                caster.messageQueue.addRpcMessage(AbilityMessages.AboutAbility(CannotTauntHumans, true, Taunt, casterName, playerName, 0));
                caster.FlushQueue();
            }
            if (player.messageQueue != null)
            {
                player.messageQueue.addRpcMessage(AbilityMessages.AboutAbility(TauntTarget, false, Taunt, casterName, playerName, 0));
                player.FlushQueue();
            }
            Output.WriteDebugLog("[SPECIAL] Taunt: " + playerName + " is a redpill and immune to taunt");
        }

        // Shared consumer of the exact TauntAggro initializer. Selection belongs to
        // each ability:647 selects around self;610 uses its normal landed recipients.
        internal static bool ApplyNpcTaunt(WorldClient caster, Mob mob, Func<bool> current=null)
        {
            if(current!=null && !current())return false;
            TauntState state = taunts.GetValue(mob, _ => new TauntState());
            var appended=new TauntRecord(caster,current);
            TauntRecord previous;
            lock(state) { previous=state.Record; state.Record=appended; }
            if(current!=null && !current())
            {
                // Roll back only our unpublished replacement. A clear/newer record wins.
                lock(state)if(ReferenceEquals(state.Record,appended))state.Record=previous;
                return false;
            }
            Output.WriteDebugLog("[SPECIAL] Taunt: " + mob.getName() + " now hates " + caster.playerData.getCharID() + " most");
            if (!CombatManager.GetHandler(caster).IsFighting(mob)) MobAggro.Retaliate(caster, mob);
            return true;
        }

        /// <summary>A taunted NPC directs its attacks at its taunter while the taunter is fighting it: another player's
        /// fight with it gets no NPC hit. The taunt lapses when the taunter is no longer fighting that NPC.</summary>
        public static bool TurnedAway(Mob mob, WorldClient player)
        {
            TauntRecord record=CurrentTaunt(mob);
            WorldClient taunter = record?.Owner;
            if (taunter == null) return false;
            if (taunter == player) return TraceTauntDecision(mob,player,taunter,record,false);
            if (taunter.playerData.isDead || !CombatManager.GetHandler(taunter).IsFighting(mob))
            {
                if (taunts.TryGetValue(mob, out TauntState state)) lock (state) if (ReferenceEquals(state.Record,record)) state.Record=null;
                return false;
            }
            return TraceTauntDecision(mob,player,taunter,record,true);
        }

        private static bool TraceTauntDecision(Mob mob,WorldClient player,WorldClient owner,TauntRecord record,bool away)
        {
            if(record?.Current!=null)Output.WriteDebugLog("[ENGAGE-FOES] turn entity="+mob.getEntityId()+" evaluated="+player.playerData.getCharID()+
                " owner="+owner.playerData.getCharID()+" diverted="+away);
            return away;
        }
    }
}
