using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
using hds.shared;
using hds.world.Structures;

namespace hds
{
    /// <summary>
    /// Spy stealth: Sneak, Escape and Evasion, Concealment, Invisibility (own and imparted), Vanish and Master Shadow.
    /// See docs/STEALTH.md for the evidence behind each number and what is our choice.
    /// <list type="bullet">
    /// <item>The state reaches the client as DissemblingType (own view attribute 36, other views 27), a bit mask whose
    /// values are client.dll's own Python constants (0x62521e2f): kSneak 0x02, kInvisible 0x04, kDisguised 0x08,
    /// kShadowObject 0x10 (kSpeeding 0x400 and kHyperSpeed 0x1000 match the retail Hyper-Sprint and Hyper-Speed
    /// captures). The client's CharMvt handler (0x625bcfa4) plays "invis_self_loop" on any character with kSneak or
    /// kInvisible and "shadow_object_loop" for kShadowObject, on whichever view carries the bit.</item>
    /// <item>The StealthState record also sets ConditionStateFlags ST_STEALTHED 0x02000000 and Concealed sets
    /// ST_CONCEALMENT 0x00040000 (client.dll condition table 0x6269ef26; the same table gives ST_PVP 0x01000000 and
    /// ST_SITTING_EFFECT 0x00200000, which retail captures confirm).</item>
    /// <item>Detection is abilitylib.sneakTest (client.dll 0x62513950), applied by ability/utility.py SneakTest every
    /// UpdateFuncInterval (5 s) while sneaking.</item>
    /// </list>
    /// </summary>
    public static class Stealth
    {
        // DissemblingType bits (client.dll 0x62521e2f)
        public const UInt16 Sneak = 0x02, Invisible = 0x04, Disguised = 0x08, ShadowObject = 0x10;
        // ConditionStateFlags (client.dll 0x6269f270, 0x6269f41b)
        public const UInt32 ConcealmentFlag = 0x00040000, StealthedFlag = 0x02000000;

        // Ability ids (data/abilityIDs.csv)
        public const UInt16 SneakGrantAbility = 1111, ImprovedSneakAbility = 186, EscapeAndEvasionAbility = 507,
            ConcealmentGrantAbility = 1137, InvisibilityGrantAbility = 1116, InvisibilityImpartedAbility = 629,
            ImpartInvisibilityAbility = 366, VanishAbility = 368, MasterShadowAbility = 1118;
        public const UInt16 StealthAbility = 209, StealthDetectionAbility = 204, NoiseLevelBuffTargetAbility = 509,
            ConcealedAbility = 623, StealthStateAbility = 881, MovementSpeedAbility = 115, SneakMovementAbility = 877,
            ISDrainTargetAbility = 681, InvisDurationAbility = 644;

        // ability/utility.py SneakTest / InitialSneakTest
        public const double FrustumDegrees = 60.0, MaxDetectUnits = 2000.0, MinDetectUnits = 300.0, MaxSneakLevel = 50.0;
        /// <summary>UpdateFuncInterval of Sneak's StatModifier (catalog), SneakUpdate's period.</summary>
        public const double UpdateSeconds = 5.0;
        /// <summary>misc.py InvisibilityGrant_Test / DisguiseGrant_Test: getEnemiesInRadius(800).</summary>
        public const double InvisibilityProximityUnits = 800.0;
        /// <summary>misc.py INVISIBILITY_BASE_TIME and InvisibilityImparted_DirectObject's duration.</summary>
        public const double InvisibilityBaseSeconds = 30.0, ImpartedSeconds = 120.0;
        /// <summary>VanishAbility's StatModifier Duration: VanishInit (its term function) runs 2 s after the use.</summary>
        public const double VanishDelaySeconds = 2.0;
        /// <summary>MasterShadowActive: 180 s, ISDrainWithAbilityDeactivation every 5 s taking its value 25.</summary>
        public const double ShadowSeconds = 180.0, ShadowDrainSeconds = 5.0;
        public const int ShadowDrain = 25;
        // DatamineTap1..4 have DeactivateShadowIfInInv with a four-second update interval.
        private const double DatamineTapCheckSeconds = 4.0;
        /// <summary>NPCDetection_DistanceFactor and NPCDetection_NoiseFactor console variables, both 1.0 by default (0x628190b0).</summary>
        public const float DistanceFactor = 1.0f, NoiseFactor = 1.0f;

        /// <summary>
        /// abilitylib.sneakTest(StealthAwareness, StealthLevel, NoiseLevel, distance), client.dll 0x62513950: with no
        /// stealth level the sneaker is always seen; otherwise seen when
        /// <c>max(0, dist/100 - 3) * DistanceFactor - noise * NoiseFactor + 2 * SL + roll &lt; 2 * SA + 50</c>,
        /// roll = (rand() * 100) &gt;&gt; 15, 0..99. Arguments are bytes in the native call.
        /// </summary>
        public static bool SneakTest(int awareness, int stealthLevel, int noise, float distanceUnits, int roll)
        {
            byte sa = (byte)awareness, sl = (byte)stealthLevel, nl = (byte)noise;
            if (sl == 0) return true;
            float metres = distanceUnits / 100f - 3f;
            if (metres <= 0) metres = 0;
            float left = metres * DistanceFactor - nl * NoiseFactor + 2 * sl + roll;
            return left < 2 * sa + 50;
        }

        /// <summary>The native roll: rand() is 0..32767.</summary>
        public static int Roll(Random random) { lock (random) return random.Next(32768) * 100 >> 15; }

        /// <summary>utility.py: <c>300 + (2000 - 2000 * (min(level, 50) / 50))</c> units.</summary>
        public static double DetectionRangeUnits(int sneakLevel)
        {
            double level = Math.Min(MaxSneakLevel, Math.Max(0, sneakLevel));
            return MinDetectUnits + (MaxDetectUnits - MaxDetectUnits * (level / MaxSneakLevel));
        }

        /// <summary>
        /// utility.py isObjWithinFrust: the target is ahead of the observer (dot &gt; 0) and less than
        /// <paramref name="degrees"/> off its facing (the script compares with the full width, not half). Yaw is the
        /// 256-step byte of <see cref="MobAggro.YawTowards"/>.
        /// </summary>
        public static bool InFrustum(double ox, double oz, byte yaw, double tx, double tz, double degrees = FrustumDegrees)
        {
            double dx = tx - ox, dz = tz - oz, len = Math.Sqrt(dx * dx + dz * dz);
            if (len < 1e-6) return true;
            double angle = yaw / 256.0 * 2 * Math.PI;
            double dot = (dx * Math.Sin(angle) + dz * Math.Cos(angle)) / len;
            if (dot < 0) return false;
            return Math.Acos(Math.Min(1, dot)) * 180 / Math.PI < degrees;
        }

        /// <summary>misc.py InvisibilityGrant_DirectObject: 30 s + 2 s a level + current InvisDuration644.</summary>
        public static double InvisibilitySeconds(int level, int durationBonus = 0) => InvisibilityBaseSeconds + Math.Max(0, level) * 2 + durationBonus;

        // ---- definitions ----

        public enum Kind { Sneak, Invisibility, Imparted, Shadow, Disguise }

        public sealed class Def
        {
            public UInt16 Ability;
            public Kind Kind;
            public UInt16 Bits;
            public UInt32 Flags;
            /// <summary>OnHealthReduceDeactivateAbility on one of its modifiers.</summary>
            public bool BreaksOnDamage;
            /// <summary>SneakUpdate / ConcealUpdate: Utility.SneakTest every 5 s.</summary>
            public bool Periodic;
            public bool Toggle;
        }

        public static readonly Dictionary<UInt16, Def> Defs = new Dictionary<UInt16, Def>
        {
            { AbilityDisguise.Ability, new Def { Ability = AbilityDisguise.Ability, Kind = Kind.Disguise,
                Bits = Disguised, Flags = StealthedFlag, Toggle = true } },
            // Sneak: Stealth (fn 2), Noise +10, StealthState, Movement Speed -200; SneakInit activateSneak (kSneak)
            { SneakGrantAbility, new Def { Ability = SneakGrantAbility, Kind = Kind.Sneak, Bits = Sneak, Flags = StealthedFlag, BreaksOnDamage = true, Periodic = true, Toggle = true } },
            // Improved Sneak: a toggle with no stored modifier; our choice is Sneak's behaviour under its own id
            { ImprovedSneakAbility, new Def { Ability = ImprovedSneakAbility, Kind = Kind.Sneak, Bits = Sneak, Flags = StealthedFlag, BreaksOnDamage = true, Periodic = true, Toggle = true } },
            // Escape and Evasion: activateSneak, Sneak Movement 25, Stealth (fn 3), StealthState, SneakUpdate
            { EscapeAndEvasionAbility, new Def { Ability = EscapeAndEvasionAbility, Kind = Kind.Sneak, Bits = Sneak, Flags = StealthedFlag, BreaksOnDamage = true, Periodic = true, Toggle = true } },
            // Concealment: addDissemblingType(kSneak), Stealth (fn 2), Concealed + StealthState, ConcealUpdate
            { ConcealmentGrantAbility, new Def { Ability = ConcealmentGrantAbility, Kind = Kind.Sneak, Bits = Sneak, Flags = StealthedFlag | ConcealmentFlag, BreaksOnDamage = true, Periodic = true, Toggle = true } },
            // Invisibility: kInvisible, MovementSpeed -300 and StealthState for 30 + 2 x level s; no health callback
            { InvisibilityGrantAbility, new Def { Ability = InvisibilityGrantAbility, Kind = Kind.Invisibility, Bits = Invisible, Flags = StealthedFlag, Toggle = true } },
            // Imparted: kInvisible for 120 s, nothing else
            { InvisibilityImpartedAbility, new Def { Ability = InvisibilityImpartedAbility, Kind = Kind.Imparted, Bits = Invisible, Toggle = true } },
            // Master Shadow: kShadowObject, evade state, 180 s with the 25 IS drain every 5 s
            { MasterShadowAbility, new Def { Ability = MasterShadowAbility, Kind = Kind.Shadow, Bits = ShadowObject, Flags = EvasionShield.StateFlag, Toggle = true } },
        };

        /// <summary>Abilities this module runs (the states above plus Impart Invisibility and Vanish, which put them on).</summary>
        public static bool Handles(UInt16 id) => Defs.ContainsKey(id) || id == ImpartInvisibilityAbility || id == VanishAbility;

        // SneakInit, ConcealInit, InvisibilityInit and EscapeandEvasion_DirectObject select these stances.
        internal static byte MovementStance(ushort ability) => ability switch
        {
            EscapeAndEvasionAbility => AnimationPackets.StanceSneaking,
            SneakGrantAbility => AnimationPackets.StanceSneaking,
            ImprovedSneakAbility => AnimationPackets.StanceSneaking,
            ConcealmentGrantAbility => AnimationPackets.StanceInvisible,
            InvisibilityGrantAbility => AnimationPackets.StanceInvisible,
            _ => AnimationPackets.StanceStanding
        };

        // ---- per-player state ----

        public sealed class State
        {
            public Def Def;
            public int Level;
            public int Generation;
            public double Started, Expires;
            public List<AbilityBuffs.Modifier> Mods = new List<AbilityBuffs.Modifier>();
            public byte[] OriginalDescription, OriginalUseRsi, OriginalTitle;
            public uint DisguiseModel;
            public UInt16[] RecordIds = new UInt16[0];
            public float Seconds;
            public double NextNpcCheck;
            public int StealthLevel => Mods.Where(m => m.Stat == StealthAbility).Sum(m => m.Value);
        }

        private sealed class Holder { public State Current; public int Generation; }

        private static readonly ConditionalWeakTable<WorldClient, Holder> holders = new ConditionalWeakTable<WorldClient, Holder>();
        private static Holder HolderOf(WorldClient c) => holders.GetValue(c, _ => new Holder());
        private static readonly Random random = new Random();

        public static State Current(WorldClient client)
        {
            Holder h = HolderOf(client);
            lock (h) return h.Current;
        }

        internal static int Version(WorldClient client) { var h=HolderOf(client);lock(h)return h.Generation; }

        public static UInt16 BitsOf(WorldClient client) => Current(client)?.Def.Bits ?? 0;
        public static bool IsOn(WorldClient client, UInt16 ability) => Current(client)?.Def.Ability == ability;
        /// <summary>Sneaking or invisible: kept out of enemies' sight and ignored by NPCs.</summary>
        public static bool IsHidden(WorldClient client) => (BitsOf(client) & (Sneak | Invisible)) != 0;

        /// <summary>
        /// Whether <paramref name="observer"/> is kept from seeing <paramref name="target"/>: the target is sneaking or
        /// invisible and the observer could attack them. Others (team, unflagged, same side) keep the view and see the
        /// client's own invisibility effect. Our choice: the scripts only ever reveal a sneaker to everyone at once
        /// (SneakUpdate turns the ability off), so there is no per-observer partial detection to model.
        /// </summary>
        public static bool HiddenFrom(WorldClient observer, WorldClient target)
        {
            if (observer == null || target == null || observer == target || !IsHidden(target)) return false;
            try { return PvpCombat.Check(observer, target) == PvpRules.Verdict.Allowed; }
            catch { return false; }
        }

        /// <summary>The stealth level the native test reads: the state's Stealth modifier plus loaded and active Stealth.</summary>
        public static int StealthLevelOf(WorldClient client) => (Current(client)?.StealthLevel ?? 0) + AbilityStats.Player(client, StealthAbility);

        /// <summary>StealthAwareness: the creation value (1, BootingHelper) plus Stealth Detection totals (Awakened, Stealth Awareness).</summary>
        public static int AwarenessOf(WorldClient client)
        {
            byte[] raw = client.playerInstance.StealthAwareness.getValue();
            int baseline = raw != null && raw.Length > 0 ? raw[0] : 0;
            return Math.Clamp(baseline + AbilityStats.Player(client, StealthDetectionAbility), 0, byte.MaxValue);
        }

        /// <summary>Use the recorded NPC_BASE byte when available; synthetic NPCs retain the level fallback.</summary>
        public static int AwarenessOf(Mob mob) => Math.Clamp((mob.CapturedStealthAwareness ?? mob.getLevel()) +
            AbilityStats.Npc(mob, StealthDetectionAbility), 0, byte.MaxValue);

        private static int NoiseOf(WorldClient client) => client.playerInstance.NoiseLevel.getValue()[0];

        public static int AbilityLevel(WorldClient client, UInt16 ability)
        {
            int level = AbilityPassives.Level(client, ability);
            if (level <= 0) level = client.playerInstance.Level.getValue()[0];
            return Math.Max(1, level);
        }

        internal static int LoadedImprovedSneakRank(WorldClient client)
        {
            const ushort sneakMasteryPrerequisiteRank = 25;
            var passives = client.playerData.passives;
            lock (passives)
                return passives.Loaded.ContainsKey(ImprovedSneakAbility) &&
                    passives.Loaded.TryGetValue(SneakGrantAbility, out ushort inheritedRank) &&
                    inheritedRank >= sneakMasteryPrerequisiteRank ? inheritedRank : 0;
        }

        /// <summary>The records a state sends, from the catalog's stored modifiers at this ability and character level.</summary>
        public static List<AbilityBuffs.Modifier> ModifiersFor(Def def, int abilityLevel, int characterLevel)
        {
            var mods = new List<AbilityBuffs.Modifier>();
            switch (def.Ability)
            {
                case AbilityDisguise.Ability:
                    mods.Add(new AbilityBuffs.Modifier(AbilityBuffs.KindState, StealthStateAbility, 0));
                    return mods;
                case InvisibilityGrantAbility:
                    // misc.py: addTempMod(.., MovementSpeedAbility, -300, duration), addStateMod(.., StealthStateAbility)
                    mods.Add(new AbilityBuffs.Modifier(AbilityBuffs.KindStat, MovementSpeedAbility, -300));
                    mods.Add(new AbilityBuffs.Modifier(AbilityBuffs.KindState, StealthStateAbility, 0));
                    return mods;
                case InvisibilityImpartedAbility:
                    return mods;
                case MasterShadowAbility:
                    mods.Add(new AbilityBuffs.Modifier(AbilityBuffs.KindStat, ISDrainTargetAbility, ShadowDrain));
                    return mods;
            }
            var entry = AbilityCatalog.Find(def.Ability == ImprovedSneakAbility ? SneakGrantAbility : def.Ability);
            if (entry == null) return mods;
            foreach (var m in entry.Modifiers)
            {
                if (m.State != 0) { mods.Add(new AbilityBuffs.Modifier(AbilityBuffs.KindState, m.State, 0)); continue; }
                if (m.Target == 0) continue;
                if (!AbilityValues.TryValue(m, abilityLevel, characterLevel, out int value)) continue;
                mods.Add(new AbilityBuffs.Modifier(AbilityBuffs.KindStat, m.Target, value));
            }
            return mods;
        }

        // ---- using the abilities ----

        /// <summary>Why the ability can't be used now (the script's _Test), or null.</summary>
        /// <summary>Refusal's full-buffer result: the handler answers it with the stock buffer line, not server text.</summary>
        internal static readonly string BufferFullRefusal = "Your upgrade buffer is full.";

        public static string Refusal(WorldClient client, UInt16 id, UInt16 targetView, out uint reason) =>
            Refusal(client, id, targetView, out reason, out _);

        public static string Refusal(WorldClient client, UInt16 id, UInt16 targetView, out uint reason, out byte[] abilityMessage)
        {
            reason = AbilityRefusals.LegacyAmbiguous;
            abilityMessage = null;
            bool masterShadow = id == MasterShadowAbility;
            if (masterShadow || id == InvisibilityGrantAbility)
            {
                if (!AbilityPassives.IsLoaded(client, id))
                {
                    reason = AbilityRefusals.NotLoaded;
                    return masterShadow ? "Load Master Shadow before using it." : "Load Invisibility before using the Belt.";
                }
                var combat = CombatManager.GetHandler(client);
                if (combat.isCombatRunning || combat.HasActiveInterlock)
                {
                    reason = AbilityRefusals.MustBeOutsideCombat;
                    return masterShadow ? "You cannot use Master Shadow in combat." : "You cannot become invisible in combat.";
                }
            }
            if (id == EscapeAndEvasionAbility)
            {
                if (!AbilityPassives.IsLoaded(client, id))
                {
                    reason = AbilityRefusals.NotLoaded;
                    return "Load Escape and Evasion before using it.";
                }

                var combat = CombatManager.GetHandler(client);
                if (combat.isCombatRunning || combat.HasActiveInterlock)
                {
                    reason = AbilityRefusals.MustBeOutsideCombat;
                    return "You cannot use Escape and Evasion while in combat.";
                }
            }
            if (id == ConcealmentGrantAbility)
            {
                var combat = CombatManager.GetHandler(client);
                if (combat.isCombatRunning || combat.HasActiveInterlock)
                {
                    reason = AbilityRefusals.MustBeOutsideCombat;
                    return "You cannot use Concealment while in combat.";
                }
                if (CombatStyles.Active(client) != CombatStyles.RequiredStyle(id))
                {
                    reason = AbilityRefusals.WrongStyle;
                    return "Concealment requires the Rifles style.";
                }
            }
            if(id==SneakGrantAbility && StealthShieldAbilities.PendingRestealth(client))return "Sneak is waiting for Disable Evasion's restealth callback.";
            if (id == ImpartInvisibilityAbility)
            {
                // ImpartInvisibility_Test (no self target), CastValidTarget == 4 (team member), and
                // ImpartInvisibilityInit (recipient not interlocked, not already carrying 1116/629).
                // The stored selector is 8 m with ordinary sight.
                WorldClient target = AbilitySupport.PlayerInView(client, targetView);
                if (target == client)
                {
                    reason = AbilityRefusals.NoClientMessage;
                    abilityMessage = AbilityMessages.AboutAbility(AbilityMessages.ImpartInvisibilitySelfFail, true, 0,
                        TimedEffects.PlayerName(client), "", 0);
                    return "You cannot impart invisibility on yourself.";
                }
                if (target == null)
                {
                    reason = AbilityRefusals.InvalidTarget;
                    return "You cannot impart invisibility on yourself.";
                }
                var team = SocialGroups.Instance.FindTeamOf(client.playerData.getCharID());
                if (team?.HasMember(target.playerData.getCharID()) != true)
                {
                    reason = AbilityRefusals.NotGroupTarget;
                    return "Your target is not a member of your team.";
                }
                if (target.playerData.isDead || target.playerData.duelDeath)
                {
                    reason = AbilityRefusals.InvalidTarget;
                    return "Your target is dead.";
                }
                if (!AbilityTargets.WithinSelectionRange(client, id, targetView))
                {
                    reason = AbilityRefusals.TargetOutOfRange;
                    return "Your target is out of range.";
                }
                if (!AbilityTargets.HasSelectionSight(client, AbilityCatalog.Find(id), targetView))
                {
                    reason = AbilityRefusals.TargetNotInSight;
                    return "You cannot see your target.";
                }
                var targetCombat = CombatManager.GetHandler(target);
                if (targetCombat.isCombatRunning || targetCombat.HasActiveInterlock)
                {
                    reason = AbilityRefusals.NoClientMessage;
                    abilityMessage = AbilityMessages.AboutAbility(AbilityMessages.ImpartInvisibilityTargetInInterlock, true,
                        InvisibilityImpartedAbility, TimedEffects.PlayerName(client), TimedEffects.PlayerName(target), 0);
                    return "Your target is in combat.";
                }
                if ((BitsOf(target) & Invisible) != 0)
                {
                    reason = AbilityRefusals.NoClientMessage;
                    abilityMessage = AbilityMessages.AboutAbility(AbilityMessages.ImpartInvisibilityAlreadyInvisible, true,
                        InvisibilityImpartedAbility, TimedEffects.PlayerName(client), TimedEffects.PlayerName(target), 0);
                    return "Your target is already invisible.";
                }
                return null;
            }
            if (id == InvisibilityImpartedAbility)
            {
                if (!AbilityPassives.IsLoaded(client, id))
                {
                    reason = AbilityRefusals.NotLoaded;
                    return "Load Impart Invisibility before using it.";
                }
                var combat = CombatManager.GetHandler(client);
                if (combat.isCombatRunning || combat.HasActiveInterlock)
                {
                    reason = AbilityRefusals.MustBeOutsideCombat;
                    return "You cannot use Impart Invisibility in combat.";
                }
                if ((BitsOf(client) & Invisible) != 0)
                {
                    reason = AbilityRefusals.NoClientMessage;
                    return "You are already invisible.";
                }
            }
            if (id == ImprovedSneakAbility)
            {
                if (LoadedImprovedSneakRank(client) == 0)
                {
                    reason = AbilityRefusals.NotLoaded;
                    return "Load Improved Sneak and its Sneak prerequisite.";
                }

                var combat = CombatManager.GetHandler(client);
                if (combat.isCombatRunning || combat.HasActiveInterlock)
                {
                    reason = AbilityRefusals.MustBeOutsideCombat;
                    return "You cannot start Improved Sneak while in combat.";
                }
            }
            if (!AbilityBuffBuffer.CanApply(client,id))
            {
                reason = AbilityRefusals.NoClientMessage;
                return BufferFullRefusal;
            }
            if (id == VanishAbility) return null; // "Vanish Prox Override": no enemy test
            if (!Defs.TryGetValue(id, out Def def)) return null;
            if (def.Kind == Kind.Sneak && EnemyWatching(client, id == ConcealmentGrantAbility ? ConcealmentWatchingRange(client) :
                DetectionRangeUnits(AbilityLevel(client, SneakGrantAbility))))
            {
                if (id == EscapeAndEvasionAbility)
                {
                    reason = AbilityRefusals.NoClientMessage;
                    return "You cannot use Escape and Evasion while an enemy is watching.";
                }

                if (id == ConcealmentGrantAbility)
                {
                    reason = AbilityRefusals.NoClientMessage;
                    return "You cannot use Concealment while an enemy is watching.";
                }

                return "You cannot sneak while an enemy is watching."; // InitialSneakTest
            }
            if (def.Kind == Kind.Disguise && NearbyStealthWatcher(client, ignoreBlinded: false) is string watcher)
            {
                reason = AbilityRefusals.NoClientMessage;
                abilityMessage = AbilityMessages.AboutAbility(AbilityMessages.CantDisguiseNearEnemies, true, 0,
                    TimedEffects.PlayerName(client), watcher, 0);
                Output.WriteDebugLog($"[STEALTH] Disguise watcher {watcher} refuses {TimedEffects.PlayerName(client)}");
                return "You cannot disguise while an enemy is watching.";
            }
            if (def.Kind == Kind.Invisibility && NearbyStealthWatcher(client, ignoreBlinded: true) is string invisibleWatcher)
            {
                // InvisibilityGrant_Test supplies the proximity message itself. Keep the 80 ba response silent.
                reason = AbilityRefusals.NoClientMessage;
                abilityMessage = AbilityMessages.AboutAbility(AbilityMessages.CantInvisibleNearEnemies, true, 0,
                    TimedEffects.PlayerName(client), invisibleWatcher, 0);
                Output.WriteDebugLog($"[STEALTH] Belt watcher {invisibleWatcher} refuses {TimedEffects.PlayerName(client)}");
                return "You cannot become invisible near enemies.";
            }
            return null;
        }

        /// <summary>The cast finished: the state goes on (or, for Impart and Vanish, the state they give).</summary>
        public static void Land(WorldClient client, UInt16 id, UInt16 targetView, ushort? toolSlot = null)
        {
            if (id == EscapeAndEvasionAbility && Refusal(client, id, targetView, out _) != null) return;
            if (id == AbilityDisguise.Ability)
            {
                uint model = AbilityDisguise.ModelFor(client, toolSlot);
                if (model != 0)
                {
                    if (Refusal(client, id, targetView, out _, out byte[] lateMessage) == null)
                    {
                        if (Begin(client, Defs[id], AbilityLevel(client, id), model) != null)
                            StopStealthAuras(client);
                    }
                    else if (lateMessage != null && client.messageQueue != null)
                    {
                        client.messageQueue.addRpcMessage(lateMessage);
                        client.FlushQueue();
                    }
                }
                return;
            }
            if (id == ImpartInvisibilityAbility)
            {
                WorldClient target = AbilitySupport.PlayerInView(client, targetView);
                if (target == null) return;
                if (Refusal(client, id, targetView, out _, out byte[] lateMessage) != null)
                {
                    if (lateMessage != null && client.messageQueue != null)
                    {
                        client.messageQueue.addRpcMessage(lateMessage);
                        client.FlushQueue();
                    }
                    return;
                }
                if (Begin(target, Defs[InvisibilityImpartedAbility], AbilityLevel(client, id)) != null)
                {
                    AbilityMessages.TellImpartInvisibility(client, target);
                }
                return;
            }
            if (id == ImprovedSneakAbility)
            {
                // The existing mastery borrows the Sneak grant's modifiers. ValueFunction 2
                // uses the rank of that loaded grant, rather than the mastery item's rank.
                int rank = LoadedImprovedSneakRank(client);
                if (rank != 0 && Refusal(client, id, targetView, out _) == null)
                    Begin(client, Defs[id], rank);
                return;
            }
            if ((id == InvisibilityImpartedAbility || id == MasterShadowAbility) &&
                Refusal(client, id, targetView, out _) != null) return;
            if (Defs.TryGetValue(id, out Def def)) Begin(client, def, AbilityLevel(client, id));
        }

        /// <summary>The authored two-second term callback of a successful withdrawal.</summary>
        internal static void ScheduleVanish(WorldClient client, Func<WorldClient, bool> ownsBelt = null)
        {
            ClientData owner = client.playerData;
            PlayerCharacter avatar = client.playerInstance;
            int world = owner.worldGeneration, life = owner.lifeGeneration;
            long transport = client.TransportFence.Capture();
            Output.WriteDebugLog($"[VANISH] {TimedEffects.PlayerName(client)} won withdrawal, {VanishDelaySeconds:R} s to callback");
            DelayedActions.AfterFor(client, VanishDelaySeconds, () =>
            {
                if (!client.TransportFence.IsCurrent(transport) || !client.Alive ||
                    !ReferenceEquals(client.playerData, owner) || !ReferenceEquals(client.playerInstance, avatar) ||
                    owner.worldGeneration != world || owner.lifeGeneration != life || !owner.getOnWorld() ||
                    owner.worldChangePending || owner.isDead || owner.duelDeath ||
                    CombatManager.GetHandler(client).HasActiveInterlock) return;
                if (!(ownsBelt ?? SpyGroundBombs.HasInvisibilityBelt)(client))
                {
                    Output.WriteDebugLog($"[VANISH] {TimedEffects.PlayerName(client)} has no carried Invisibility Belt");
                    if (client.messageQueue != null)
                    {
                        string name = TimedEffects.PlayerName(client);
                        client.messageQueue.addRpcMessage(AbilityMessages.AboutAbility(
                            AbilityMessages.SmokeBombMissingBelt, true, VanishAbility, name, name, 0));
                        client.FlushQueue();
                    }
                    return;
                }

                // VanishInit reapplies the ordinary Belt state with the one-use proximity override.
                Begin(client, Defs[InvisibilityGrantAbility], AbilityLevel(client, InvisibilityGrantAbility));
            });
        }

        /// <summary>Puts a stealth state on the player (replacing any other: every one of them is AbilityIsExclusive).</summary>
        public static State Begin(WorldClient client, Def def, int abilityLevel, uint disguiseModel = 0, float? durationOverride = null)
        {
            lock(client.playerData.upgradeSync) return BeginCore(client,def,abilityLevel,disguiseModel,durationOverride);
        }

        private static State BeginCore(WorldClient client, Def def, int abilityLevel, uint disguiseModel,float? durationOverride)
        {
            if (!AbilityBuffBuffer.CanApply(client,def.Ability)) return null;
            End(client, "replaced", false);
            if (def.Ability == SneakGrantAbility || def.Ability == InvisibilityGrantAbility)
                StopStealthAuras(client);
            int characterLevel = client.playerInstance.Level.getValue()[0];
            var state = new State
            {
                Def = def, Level = abilityLevel, Started = TimeUtils.GetSimTimeSeconds(),
                Mods = ModifiersFor(def, abilityLevel, characterLevel),
                // The script snapshots the current duration stat once. Explicit restoration
                // overrides use their original remaining time and never read/add this bonus.
                Seconds = def.Kind == Kind.Invisibility ? durationOverride ?? (float)InvisibilitySeconds(abilityLevel, AbilityStats.Player(client,InvisDurationAbility)) :
                    def.Kind == Kind.Imparted ? (float)ImpartedSeconds : def.Kind == Kind.Shadow ? (float)ShadowSeconds :
                    def.Kind == Kind.Disguise ? (float)AbilityDisguise.Seconds(abilityLevel, AbilityStats.Player(client,639)) : 0f,
            };
            if(durationOverride.HasValue)state.Seconds=Math.Max(.001f,durationOverride.Value);
            if (def.Kind == Kind.Disguise)
            {
                state.OriginalDescription = (byte[])client.playerInstance.Description.getValue().Clone();
                // PlayerCharacter's shipped CharMvt/UseRSIDescription default is1; inactive server fields hold zero.
                state.OriginalUseRsi = client.playerInstance.UseRSIDescription.isActive() ?
                    (byte[])client.playerInstance.UseRSIDescription.getValue().Clone() : new byte[]{1};
                state.OriginalTitle = (byte[])client.playerInstance.TitleAbility.getValue().Clone();
                state.DisguiseModel = disguiseModel;
                PresentModel(client, PlayerViewAttributes.U32(disguiseModel), new byte[]{0}, PlayerViewAttributes.U32(0));
            }
            state.Expires = state.Seconds > 0 ? state.Started + state.Seconds : double.PositiveInfinity;
            state.RecordIds = state.Mods.Select(_ => AbilityBuffs.NextRecordId(client.playerData)).ToArray();
            Holder h = HolderOf(client);
            lock (h) { state.Generation = ++h.Generation; h.Current = state; }

            if (def.Toggle) client.messageQueue.addRpcMessage(AbilityBuffs.BuildExclusive(def.Ability, true));
            PresentModifiers(client, state, remove: false);
            AbilityMessages.TellStealthActivation(client, def.Ability, state.Mods);
            Present(client, def.Bits, def.Flags, true);
            byte stance = MovementStance(def.Ability);
            if (stance != AnimationPackets.StanceStanding)
                EmoteHandler.SetStance(client, stance, respectStealth: true);
            // The two DirectObject callbacks turn off listed auras after applying the stealth state.
            if (def.Ability == EscapeAndEvasionAbility || def.Ability == ConcealmentGrantAbility ||
                def.Ability == InvisibilityImpartedAbility || def.Ability == MasterShadowAbility)
                StopStealthAuras(client);
            AbilityBuffBuffer.Publish(client); // Evade Combat's BufferSize 1: retail's meter 0/200 -> 1/200
            Output.WriteDebugLog("[STEALTH] " + TimedEffects.PlayerName(client) + " " + def.Ability + " on (bits " + def.Bits +
                ", SL " + state.StealthLevel + (state.Seconds > 0 ? ", " + state.Seconds + " s" : "") + ")" + HiddenFromList(client));

            int generation = state.Generation;
            if (state.Seconds > 0)
                DelayedActions.AfterFor(client, state.Seconds, () => End(client, "expired", true, generation));
            if (def.Periodic) Schedule(client, generation, UpdateSeconds, Update);
            if (def.Kind == Kind.Shadow)
            {
                Schedule(client, generation, DatamineTapCheckSeconds, CheckDatamineTap);
                Schedule(client, generation, ShadowDrainSeconds, Drain);
            }
            return state;
        }

        // utility.turnOffAuras lists these parents. Leave unrelated auras alone.
        internal static void StopStealthAuras(WorldClient client)
        {
            foreach (ushort id in AbilityAuras.Active(client))
                if (id == 42 || id == 485 || id == 378 || id == 380 || id == 61 || id == 89 ||
                    id == 35 || id == ProxyTechnician.Ability || DaemonBoost.Handles(id))
                    AbilityAuras.Stop(client, id);
        }

        /// <summary>For the log: who in the district loses sight of the player (enemies), so a QA run shows it.</summary>
        private static string HiddenFromList(WorldClient client)
        {
            if ((client.playerInstance.DissemblingType.getValue() is byte[] b && b.Length > 0 ? b[0] : 0) == 0) return "";
            try
            {
                var names = SocialHandler.OnlineWhere(c => c != client && !c.playerData.isBot &&
                        c.playerData.getDistrictId() == client.playerData.getDistrictId())
                    .Select(c => TimedEffects.PlayerName(c) + (HiddenFrom(c, client) ? " hidden" : " sees (not an enemy)")).ToList();
                return names.Count == 0 ? "" : "; " + string.Join(", ", names);
            }
            catch (Exception) { return ""; }
        }

        private static void Schedule(WorldClient client, int generation, double seconds, Action<WorldClient, State> step)
        {
            DelayedActions.AfterFor(client, seconds, () =>
            {
                State s = Current(client);
                if (s == null || s.Generation != generation || !client.Alive) return;
                step(client, s);
                if (Current(client)?.Generation == generation) Schedule(client, generation, seconds, step);
            });
        }

        /// <summary>SneakUpdate: an enemy player in range, facing the sneaker, who passes sneakTest reveals them.</summary>
        private static void Update(WorldClient client, State state)
        {
            if (state.Def.Ability == ConcealmentGrantAbility)
            {
                lock (client.playerData.upgradeSync)
                {
                    if (Current(client)?.Generation != state.Generation) return;
                    if (EmoteHandler.Stance(client) != AnimationPackets.StanceInvisible)
                        EmoteHandler.SetStance(client, AnimationPackets.StanceInvisible, respectStealth: true);
                }
            }
            if (DetectedByPlayer(client, state)) End(client, "revealed", true, state.Generation);
        }

        private static void CheckDatamineTap(WorldClient client, State state)
        {
            var data = client.playerData;
            if (!data.getOnWorld() || data.worldChangePending || data.isDead || data.duelDeath) return;

            bool hasTap;
            try
            {
                hasTap = databases.WorldLuggablesDb.HasDatamineTap(data.getCharID());
            }
            catch (System.Data.Common.DbException ex)
            {
                Output.WriteDebugLog($"[STEALTH] Datamine tap check failed for char={data.getCharID()}: {ex.Message}");
                return;
            }
            if (hasTap) End(client, "carrying a Datamine tap", true, state.Generation);
        }

        /// <summary>ISDrainWithAbilityDeactivation: take the value; when there isn't enough Inner Strength the ability ends.</summary>
        private static void Drain(WorldClient client, State state)
        {
            lock (client.playerData.upgradeSync)
            {
                if (Current(client)?.Generation != state.Generation) return;
                ushort before = AbilityHandler.CurrentInnerStrength(client);
                if (before < ShadowDrain)
                {
                    string name = TimedEffects.PlayerName(client);
                    if (client.messageQueue != null)
                        client.messageQueue.addRpcMessage(AbilityMessages.AboutAbility(
                            AbilityAuras.DrainDeactivated, true, state.Def.Ability, name, name, ShadowDrain - before));
                    EndCore(client, "out of Inner Strength", true, state.Generation);
                    return;
                }
                ushort left = AbilityHandler.SpendInnerStrength(client, ShadowDrain);
                new ServerPackets().sendISCurrent(client, left);
                Output.WriteDebugLog($"[SHADOW DRAIN] {TimedEffects.PlayerName(client)} {before}->{left}");
            }
        }

        /// <summary>Takes the state off: records off, toggle off, DissemblingType and flags cleared for everyone.</summary>
        public static bool End(WorldClient client, string why, bool flush = true, int generation = -1)
        {
            lock (client.playerData.upgradeSync) return EndCore(client, why, flush, generation);
        }

        internal static void ConcealmentGrantRemoved(WorldClient client)
        {
            // Reuse the 1137 deactivation flow when removing its loaded grant.
            lock (client.playerData.upgradeSync)
            {
                var active = Current(client);
                if (active?.Def.Ability == ConcealmentGrantAbility && !AbilityPassives.IsLoaded(client, ConcealmentGrantAbility))
                    EndCore(client, "grant unloaded", true, active.Generation);
            }
        }

        internal static void ImprovedSneakLoadoutChanged(WorldClient client)
        {
            if (LoadedImprovedSneakRank(client) != 0) return;
            AbilityCastInterrupts.CancelPending(client, ImprovedSneakAbility);
            lock (client.playerData.upgradeSync)
            {
                var active = Current(client);
                if (active?.Def.Ability == ImprovedSneakAbility && LoadedImprovedSneakRank(client) == 0)
                    EndCore(client, "mastery or prerequisite unloaded", true, active.Generation);
            }
        }

        internal static void StopPredictedConcealment(WorldClient client)
        {
            // The Archive interaction interrupted a cast whose stance the owner predicted locally.
            const byte interruptedByInteraction = 4;
            client.messageQueue.addRpcMessage(AbilityCastInterrupts.CancelPacket(ConcealmentGrantAbility, interruptedByInteraction));
            client.messageQueue.addRpcMessage(AbilityBuffs.BuildExclusive(ConcealmentGrantAbility, false));
            ushort bits = (ushort)(BitsOf(client) | AbilityBuffs.DissemblingBits(client));
            QueueOwnerState(client, bits, PvpFlag.FlagsOf(client));
            EmoteHandler.RepublishOwnStance(client);
        }

        private static bool EndCore(WorldClient client, string why, bool flush, int generation)
        {
            Holder h = HolderOf(client);
            State state;
            lock (h)
            {
                state = h.Current;
                if (state == null || generation >= 0 && state.Generation != generation) return false;
                h.Current = null;
            }
            PresentModifiers(client, state, remove: true);
            if (state.Def.Toggle) client.messageQueue.addRpcMessage(AbilityBuffs.BuildExclusive(state.Def.Ability, false));
            if (state.Def.Kind == Kind.Disguise)
                PresentModel(client, state.OriginalDescription, state.OriginalUseRsi, state.OriginalTitle);
            Present(client, 0, state.Def.Flags, false);
            byte stance = MovementStance(state.Def.Ability);
            byte currentStance = EmoteHandler.Stance(client);
            if (currentStance != AnimationPackets.StanceStanding &&
                (currentStance == stance || state.Def.Ability == InvisibilityImpartedAbility))
            {
                var data = client.playerData;
                if (client.Alive && data.getOnWorld() && !data.worldChangePending && !data.isDead && !data.duelDeath)
                    EmoteHandler.SetStance(client, AnimationPackets.StanceStanding, respectStealth: true);
                else
                    data.stance = AnimationPackets.StanceStanding;
            }
            if (state.Def.Kind == Kind.Shadow)
            {
                AbilityCooldowns.Start(client, state.Def.Ability, TimeUtils.GetSimTimeSeconds()); // AddRecastTimer on term
                if (client.Alive && client.playerData.getOnWorld() && !client.playerData.worldChangePending &&
                    !client.playerData.isDead && !client.playerData.duelDeath)
                    ServerPackets.SendPlayerAbilityEffect(client, (uint)FXList.FX_CHARACTER_SHADOW_OBJECT_RAMP_DOWN);
            }
            AbilityBuffBuffer.Publish(client);
            Output.WriteDebugLog("[STEALTH] " + TimedEffects.PlayerName(client) + " " + state.Def.Ability + " off (" + why + ")");
            if (flush) client.FlushQueue();
            return true;
        }

        private static void PresentModifiers(WorldClient client, State state, bool remove)
        {
            for (int i = 0; i < state.Mods.Count; i++)
            {
                var modifier = state.Mods[i];
                client.messageQueue.addRpcMessage(AbilityBuffs.BuildModifier(modifier.Kind, state.RecordIds[i], state.Def.Ability,
                    modifier.Stat, modifier.Value, remove, state.Seconds));
                if (state.Def.Ability == ImprovedSneakAbility || state.Def.Ability == ConcealmentGrantAbility)
                    Output.WriteDebugLog(FormattableString.Invariant(
                        $"[MODIFIER] char={client.playerData.getCharID()} source={state.Def.Ability} stat={modifier.Stat} {(remove ? "remove" : "add")} value={modifier.Value:+0;-0;0} duration={state.Seconds:G}s"));
            }
        }

        private static void PresentModel(WorldClient client, byte[] description, byte[] useRsi, byte[] title)
        {
            description = description?.Length == 4 ? description : PlayerViewAttributes.U32(0);
            useRsi = useRsi?.Length == 1 ? useRsi : new byte[]{1};
            title = title?.Length == 4 ? title : PlayerViewAttributes.U32(0);
            client.playerInstance.Description.setValue(description);
            client.playerInstance.UseRSIDescription.setValue(useRsi);
            client.playerInstance.TitleAbility.setValue(title);
            client.messageQueue.addObjectMessage(PlayerViewAttributes.BuildSelf((0,useRsi),(1,title),(37,description)),false);
            PvpFlag.ToWatchers(client,PlayerViewAttributes.Build((0,useRsi),(1,title),(28,description)));
        }

        /// <summary>DissemblingType and ConditionStateFlags to the own view and to everyone who has a view of the player.</summary>
        private static void Present(WorldClient client, UInt16 bits, UInt32 flags, bool on)
        {
            bits |= AbilityBuffs.DissemblingBits(client);
            client.playerInstance.DissemblingType.setValue(bits);
            if (!on && (flags & EvasionShield.StateFlag) != 0 && EvasionShield.HasState(client))
                flags &= ~EvasionShield.StateFlag;
            lock (client.playerData.conditionTokens)
            {
                if (on) client.playerData.conditionStateFlags |= flags;
                else client.playerData.conditionStateFlags &= ~flags;
            }
            UInt32 all = PvpFlag.FlagsOf(client);
            client.playerInstance.ConditionStateFlags.setValue(all);
            QueueOwnerState(client, bits, all);
            AbilityBuffs.PresentCurrentMovementScale(client);
            client.FlushQueue();
            PvpFlag.ToWatchers(client, BuildOther(bits, all));
        }

        private static void QueueOwnerState(WorldClient client, UInt16 bits, UInt32 flags) =>
            client.messageQueue.addObjectMessage(BuildSelf(bits, flags), false);

        /// <summary>Own view: DissemblingType (36) and ConditionStateFlags (42): <c>02 00 02 80 80 80 80 80 82 &lt;u16&gt; 01 &lt;u32&gt;</c>.</summary>
        public static byte[] BuildSelf(UInt16 bits, UInt32 flags) => PlayerViewAttributes.BuildSelf(
            (36, PlayerViewAttributes.U16(bits)), (PlayerViewAttributes.SelfConditionStateFlags, PlayerViewAttributes.U32(flags)));

        /// <summary>Another player's view: DissemblingType (27) and ConditionStateFlags (30): <c>02 80 80 80 c0 &lt;u16&gt; 04 &lt;u32&gt;</c>.</summary>
        public static byte[] BuildOther(UInt16 bits, UInt32 flags) => PlayerViewAttributes.Build(
            (27, PlayerViewAttributes.U16(bits)), (PlayerViewAttributes.OtherConditionStateFlags, PlayerViewAttributes.U32(flags)));

        /// <summary>A view of the player was just created: give it the stealth state the creation record doesn't carry.</summary>
        public static void AfterSpawn(WorldClient observer, WorldClient target, UInt16 viewId)
        {
            if (HiddenFrom(observer, target)) return;
            State state = Current(target);
            UInt16 bits = (ushort)((state?.Def.Bits ?? 0) | AbilityBuffs.DissemblingBits(target));
            if (bits == 0) return;
            observer.messageQueue.addObjectMessage(WorldServer.BuildViewUpdate(viewId, BuildOther(bits, PvpFlag.FlagsOf(target))), false);
            byte stance = MovementStance(state?.Def.Ability ?? 0);
            if (stance != AnimationPackets.StanceStanding && EmoteHandler.Stance(target) == stance)
                observer.messageQueue.addObjectMessage(WorldServer.BuildViewUpdate(viewId, EmoteHandler.CurrentStanceUpdate(target)), false);
            observer.FlushQueue();
        }

        // ---- what breaks it ----

        /// <summary>OnHealthReduceDeactivateAbility: damage taken while below maximum health ends Sneak, E&amp;E and Concealment.</summary>
        public static void HealthChanged(WorldClient client, int damageTaken, bool belowMaximum)
        {
            State s = Current(client);
            if (s != null && s.Def.BreaksOnDamage && damageTaken > 0 && belowMaximum) End(client, "damaged");
        }

        /// <summary>
        /// The player attacks or uses another ability. Our choice (no script names the rule; the abilities are all
        /// AbilityIsExclusive and serverrules.py BreakExclusiveAbility ends the exclusive ability on interactions):
        /// any attack or non-stealth ability ends the state.
        /// </summary>
        public static void BreakForAction(WorldClient client, string why)
        {
            StealthShieldAbilities.ActionTaken(client);
            if (Current(client) != null) End(client, why);
        }

        /// <summary>Death takes every state off (as AbilityBuffs.RemoveAll does buffs).</summary>
        public static void Cleared(WorldClient client) { StealthShieldAbilities.ActionTaken(client); EvasionShield.Cleared(client); End(client, "cleared", false); }

        // ---- detection ----

        // The shipped GetSneakLevel reads the ordinary 1111 grant, not the Concealment rank.
        internal static double ConcealmentWatchingRange(WorldClient client) => DetectionRangeUnits(AbilityPassives.Level(client, SneakGrantAbility));

        private static double PeriodicDetectionRange(WorldClient client, State state)
        {
            if (state.Def.Ability == ConcealmentGrantAbility) return ConcealmentWatchingRange(client);
            // GetSneakLevel reads the current grant. Developer fixtures can create a state without a loaded grant.
            int learned = AbilityPassives.Level(client, SneakGrantAbility);
            return DetectionRangeUnits(learned > 0 ? learned : state.Level);
        }

        private static bool Enemy(WorldClient sneaker, WorldClient other)
        {
            // utility.py: getEnemiesInRadius and CanFight(subject, opponent)
            try { return PvpCombat.Check(other, sneaker) == PvpRules.Verdict.Allowed || PvpCombat.Check(sneaker, other) == PvpRules.Verdict.Allowed; }
            catch { return false; }
        }

        private static void Position(WorldClient c, out double x, out double y, out double z)
        {
            x = y = z = 0;
            NumericalUtils.LtVector3dToDoubles(c.playerInstance.Position.getValue(), ref x, ref y, ref z);
        }

        private static IEnumerable<(WorldClient Other, double Distance)> EnemiesFacing(WorldClient client, double range, bool ignoreBlinded)
        {
            Position(client, out double x, out double y, out double z);
            foreach (WorldClient other in SocialHandler.OnlineWhere(c => c != client && c.playerData.getDistrictId() == client.playerData.getDistrictId()
                && !c.playerData.isDead && c.playerData.getOnWorld()))
            {
                if (ignoreBlinded && TimedEffects.ForPlayer(other).Effects.HasAt(TempMods.BlindAbility, TimeUtils.GetSimTimeSeconds())) continue;
                Position(other, out double ox, out double oy, out double oz);
                double d = Math.Sqrt((ox - x) * (ox - x) + (oz - z) * (oz - z));
                if (d > range || !MobAggro.SameFloor(oy, y) || !Enemy(client, other)) continue;
                if (!InFrustum(ox, oz, other.playerInstance.YawInterval.getValue()[0], x, z)) continue;
                if (!CombatSight.Line((ushort)client.playerData.getDistrictId(), ox, oy, oz, x, y, z)) continue;
                yield return (other, d);
            }
        }

        /// <summary>InitialSneakTest / InvisibilityGrant_Test: an enemy in range, facing the player (floor-mesh sight approximation; see NavMesh.HasSightPath).</summary>
        public static bool EnemyWatching(WorldClient client, double range, bool ignoreBlinded = false) => EnemiesFacing(client, range, ignoreBlinded).Any();

        private static string NearbyStealthWatcher(WorldClient client, bool ignoreBlinded)
        {
            foreach (var (other, _) in EnemiesFacing(client, InvisibilityProximityUnits, ignoreBlinded))
                return TimedEffects.PlayerName(other);

            Position(client, out double x, out double y, out double z);
            ushort district = (ushort)client.playerData.getDistrictId();
            int level = client.playerInstance.Level.getValue()[0];
            Mob[] candidates;
            lock (WorldServer.mobs.SyncRoot)
                candidates = WorldServer.mobs.Cast<Mob>().Where(mob => mob.getDistrict() == district &&
                    !mob.isFriendly && !mob.PassiveTarget && !mob.getIsDead() && mob.getIsSpawned() &&
                    MobBehaviour.WillingAtLevels(mob.aggroKind, mob.getLevel(), level)).ToArray();

            foreach (var mob in candidates)
            {
                if (mob.missionInstance != 0 &&
                    !ReferenceEquals(MissionRuntime.FindMissionMob(client.playerData, mob.getEntityId()), mob))
                    continue;
                if (ignoreBlinded && TimedEffects.ForMob(mob).Effects.HasAt(TempMods.BlindAbility, TimeUtils.GetSimTimeSeconds()))
                    continue;
                if (WatcherGeometry(district, mob.getXPos(), mob.getYPos(), mob.getZPos(),
                    (byte)mob.getRotation(), x, y, z))
                    return mob.getName();
            }
            return null;
        }

        private static bool WatcherGeometry(ushort district, double ox, double oy, double oz, byte yaw,
            double x, double y, double z)
        {
            double dx = ox - x, dz = oz - z;
            return dx * dx + dz * dz <= InvisibilityProximityUnits * InvisibilityProximityUnits &&
                MobAggro.SameFloor(oy, y) && InFrustum(ox, oz, yaw, x, z) &&
                CombatSight.Line(district, ox, oy, oz, x, y, z);
        }

        /// <summary>Degrees between the observer's facing (its yaw byte) and the direction to the target, 0..180.</summary>
        public static double DegreesOff(double ox, double oz, byte yaw, double tx, double tz)
        {
            double dx = tx - ox, dz = tz - oz, len = Math.Sqrt(dx * dx + dz * dz);
            if (len < 1e-6) return 0;
            double angle = yaw / 256.0 * 2 * Math.PI;
            double dot = (dx * Math.Sin(angle) + dz * Math.Cos(angle)) / len;
            return Math.Acos(Math.Max(-1, Math.Min(1, dot))) * 180 / Math.PI;
        }

        /// <summary>
        /// One SneakUpdate pass against enemy players. Each enemy in the district gets a debug line saying why it did or
        /// didn't see the sneaker (range, facing with the yaw the server has for it, or the roll), so a native check can
        /// tell a missed roll from a facing the server never heard about: the yaw only changes when the client's own
        /// view update carries it (PlayerCharacter, SelfViewUpdate flag 0x04).
        /// </summary>
        public static bool DetectedByPlayer(WorldClient client, State state)
        {
            double range = PeriodicDetectionRange(client, state);
            int sl = StealthLevelOf(client);
            Position(client, out double x, out double y, out double z);
            string who = TimedEffects.PlayerName(client);
            foreach (WorldClient other in SocialHandler.OnlineWhere(c => c != client && c.playerData.getDistrictId() == client.playerData.getDistrictId()
                && !c.playerData.isDead && c.playerData.getOnWorld()))
            {
                if (!Enemy(client, other)) continue;
                Position(other, out double ox, out double oy, out double oz);
                double distance = Math.Sqrt((ox - x) * (ox - x) + (oz - z) * (oz - z));
                byte yaw = other.playerInstance.YawInterval.getValue()[0];
                double off = DegreesOff(ox, oz, yaw, x, z);
                string seen = TimedEffects.PlayerName(other) + " vs " + who + ": " + (distance / 100).ToString("0.0") + " m (range " +
                    (range / 100).ToString("0") + "), " + off.ToString("0") + " deg off facing (yaw " + yaw + ")";
                if (distance > range || !MobAggro.SameFloor(oy, y)) { Output.WriteDebugLog("[STEALTH] detect " + seen + ": out of range"); continue; }
                if (!InFrustum(ox, oz, yaw, x, z)) { Output.WriteDebugLog("[STEALTH] detect " + seen + ": not facing (needs < 60)"); continue; }
                var sight = CombatSight.Check((ushort)client.playerData.getDistrictId(), ox, oy, oz, x, y, z);
                if (sight != CombatSight.Result.Clear)
                {
                    Output.WriteDebugLog("[STEALTH] detect " + seen + (sight == CombatSight.Result.FloorBlocked
                        ? ": floor-mesh sight blocked" : ": eye-line blocked by world geometry"));
                    continue;
                }
                int sa = AwarenessOf(other), noise = NoiseOf(client);
                bool fixtureRoll = AssassinDetectionQa.Allows(client, other, state.Def.Ability);
                int roll = fixtureRoll ? AssassinDetectionQa.BoundaryRoll : Roll(random);
                if (fixtureRoll)
                    Output.WriteDebugLog($"[ASSASSIN DETECTION QA] {seen}: SA {sa} SL {sl} noise {noise} roll {roll}");
                if (SneakTest(sa, sl, noise, (float)distance, roll))
                {
                    string detectorName = TimedEffects.PlayerName(other);
                    Output.WriteDebugLog("[STEALTH] " + detectorName + " sees " + who +
                        " (SA " + sa + " SL " + sl + " d " + (int)distance + " roll " + roll + ")");
                    AbilityMessages.TellSneakRevealed(other, client, detectorName);
                    return true;
                }
                Output.WriteDebugLog("[STEALTH] detect " + seen + ": roll " + roll + " missed (SA " + sa + " SL " + sl + ")");
            }
            return false;
        }

        /// <summary>
        /// MobAggro asks whether an NPC may attack the player. Invisible and shadowed players are ignored. A sneaker is
        /// tested against willing NPCs facing them once per <see cref="UpdateSeconds"/>, as SneakUpdate does; one that sees
        /// them ends the sneak (and then attacks as usual).
        /// </summary>
        public static bool IgnoredByNpcs(WorldClient client, IEnumerable<(Mob Mob, double Distance)> willing, double now)
        {
            State s = Current(client);
            if (s == null) return false;
            if (!s.Def.Periodic) return true;
            if (now < s.NextNpcCheck) return true;
            s.NextNpcCheck = now + UpdateSeconds;
            Position(client, out double x, out double y, out double z);
            double range = PeriodicDetectionRange(client, s);
            int sl = StealthLevelOf(client);
            foreach (var (mob, distance) in willing)
            {
                if (distance > range || !InFrustum(mob.getXPos(), mob.getZPos(), (byte)mob.getRotation(), x, z)) continue;
                if (!CombatSight.Line((ushort)client.playerData.getDistrictId(), mob.getXPos(), mob.getYPos(), mob.getZPos(), x, y, z)) continue;
                if (SneakTest(AwarenessOf(mob), sl, NoiseOf(client), (float)distance, Roll(random)))
                {
                    if (End(client, mob.getName() + " sees through the sneak", false, s.Generation))
                    {
                        AbilityMessages.TellSneakRevealed(null, client, mob.getName());
                        client.FlushQueue();
                        return false;
                    }
                    return true;
                }
            }
            return true;
        }
    }
}
