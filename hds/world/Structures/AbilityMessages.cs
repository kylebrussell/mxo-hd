using System;
using System.Text;
using hds.shared;

namespace hds
{
    /// <summary>
    /// <c>81 67</c>: an ability's combat-log line (the scripts' SendAbilityOutputToCaster / ToTarget, ability/utility.py).
    /// Layout, from the retail captures (offsets from the 81):
    /// <code>81 67 &lt;17 00&gt; &lt;name2 offset u16&gt; &lt;string id u32&gt; &lt;flag u8&gt; &lt;ability u32&gt; &lt;ability goid u32&gt;
    /// &lt;values offset u16&gt; 00 &lt;08 / 07&gt; &lt;len u16&gt; name1\0 &lt;len u16&gt; name2\0 &lt;count u16&gt; &lt;i32 values&gt;</code>
    /// name1 is the caster (%2s), name2 the target (%3s), %1z the ability: by id with the type byte 08, or for damage
    /// lines by game-object id (0x80000000 | id &lt;&lt; 10) with 0x1000 in the id field and type 07. %4 onwards are the values.
    /// Example, a Plague Zone 2.0 tick (actions_combat 16649): <c>81 67 17 00 27 00 fa 00 00 7c 01 00 10 00 00 00 48 07 80 36 00
    /// 00 07 0e 00 AfterWhoruNeo\0 0d 00 Zombie Lurch\0 02 00 45 00 00 00 02 00 00 00</c> ("Your Plague Zone 2.0 does 69
    /// damage to Zombie Lurch.", 2 resisted).
    /// </summary>
    public static class AbilityMessages
    {
        // String ids (stringtable_client)
        public const UInt32 VirusHit = 0x240000f1;          // ID_CLIENT_ABILITY_VIRUS_HIT "%2s hit %3s with a %1z attack."
        public const UInt32 InfectsCaster = 0xc6000019;     // "Your %1z infects %3s!"
        public const UInt32 InfectsTarget = 0xc600001a;     // "%2s's %1z infects you!"
        public const UInt32 DamageCaster = 0x7c0000fa;      // ID_CLIENT_ABILITY_TAKE_DAMAGE_CASTER "Your %1z does %4I damage to %3s."
        public const UInt32 DamageTarget = 0x7c0000f9;      // ID_CLIENT_ABILITY_TAKE_DAMAGE_TARGET "%2s's %1z does %4I damage to you."
        public const UInt32 HealSelf = 0x7c00000c;          // "Your %1z has restored %4I health to yourself."
        public const UInt32 HealCaster = 0x7c00001c;        // "You restore %4I health to %3s!"
        public const UInt32 HealTarget = 0x7c00001d;        // "%2s restores you for %4I health!"
        public const UInt32 StunCaster = 0xc400001a;        // "Your %1z stuns %3s!"
        public const UInt32 StunTarget = 0xc400001b;        // "%2s's %1z stuns you!"
        public const UInt32 ImmunityCaster = 0xc60020c7;    // "%3s will be immune to stun and pacify for %4I seconds."
        public const UInt32 ImmunityTarget = 0xc60020c8;    // "You will be immune to stun and pacify for %4I seconds."
        public const UInt32 PowerlessCaster = 0x7a00004e;   // ID_CLIENT_STATE_ENABLE_POWERLESS_CASTER
        public const UInt32 PowerlessTarget = 0x7a00004d;   // ID_CLIENT_STATE_ENABLE_POWERLESS_TARGET
        public const UInt32 PacifyCaster = 0xc600000c;      // "Your %1z pacifies %3s!"
        public const UInt32 PacifyTarget = 0xc600000d;      // "%2s's %1z pacifies you!"
        public const UInt32 BlindCaster = 0xc600000a;       // "Your %1z blinds %3s!"
        public const UInt32 BlindTarget = 0x7c0001c0;       // "%2s's %1z blinds you!"
        public const UInt32 ConfuseCaster = 0xc6000199;     // "Your %1z confuses %3s!"
        public const UInt32 EnrageCaster = 0xc60013cf;      // "Your %1z enrages %3s."
        public const UInt32 EnrageTarget = 0xc60013d0;      // "%2s's %1z enrages you!"
        public const UInt32 RootCaster = 0x7c00014d;        // Immobilizing Shot StatModifier/ActivationStringSubject
        public const UInt32 RootTarget = 0x7c000152;        // ID_CLIENT_STATE_ENABLE_ROOT_TARGET "%2s's %1z has locked you in place!"
        public const UInt32 StateEnded = 0x7a00003c;        // ID_CLIENT_STATE_DISABLE_TARGET "You are no longer %4z."
        // A full upgrade buffer refusing a program. No shipped script or client.dll code names these three: they are the
        // native server's lines, in the scripts' %2s caster / %3s target layout.
        public const UInt32 BufferFullCaster = 0x5e00008c;  // ID_BUFFER_OVERFLOW "%3s's buffer is full and cannot accept any more programs."
        public const UInt32 BufferFullTarget = 0x7a00027a;  // ID_BUFFER_OVERFLOW_TARGET "Your buffer is full and cannot accept %2s's program."
        public const UInt32 BufferFullSelf = 0x7a00027d;    // ID_BUFFER_OVERFLOW_TARGET_IS_CASTER "Your buffer is full and cannot accept any more programs."
        public const UInt32 BuffRefreshedSelf = 0x7a00014f;   // "You have refreshed your already running %1z ability."
        public const UInt32 BuffRefreshedTarget = 0x7a000150; // "%2s has refreshed your already running %1z ability."
        public const UInt32 NonCombatAbility = 0xc6002776;    // ID_ABILITY_NONCOMBAT_ABILITY "%1z may not be used while you are affected by the combat state."
        // Spy stealth & disguise lines (ability/spy/misc.py, ability/utility.py, data/ability_catalog.json)
        public const UInt32 SneakActivated = 0x7c00000a;           // ID_CLIENT_ABILITY_SNEAK_ACTIVATION "You begin to sneak."
        public const UInt32 DisguiseActivated = 0x7c000016;        // ID_CLIENT_ABILITY_DISGUISE_ACTIVATION "You assume a disguise!"
        public const UInt32 MasterShadowActivated = 0x7c000020;    // ID_CLIENT_ABILITY_SHADOW_OBJECT_ACTIVATE "Your form fades into a shadow..."
        public const UInt32 InvisibilityActivated = 0xc6000056;    // ID_CLIENT_ABILITY_IMPROVED_INVISIBILITY_ACTIVATION "You become invisible!"
        public const UInt32 CantDisguiseNearEnemies = 0x7a00014a;  // ID_CLIENT_ABILITY_CANT_DISGUISE_NEAR_ENEMIES "You cannot assume a disguise while enemies are watching you."
        public const UInt32 CantInvisibleNearEnemies = 0x5e0000b0; // ID_CLIENT_ABILITY_CANT_INVISIBLE_NEAR_ENEMIES "You can not become Invisible near enemies."
        public const UInt32 ImpartInvisibilitySelfFail = 0xc6001e19; // ID_CLIENT_ABILITY_IMPART_INVIS_FAIL "You may not use Impart Invisibility on yourself."
        public const UInt32 ImpartInvisibilityTargetInInterlock = 0xc6001e1a; // ID_CLIENT_ABILITY_FAIL_TARGET_IN_INTERLOCK "%1z can not be used on %3s while they are in interlock."
        public const UInt32 ImpartInvisibilityAlreadyInvisible = 0xc60020c1;  // ID_CLIENT_ABILITY_IMPART_INVISIBILITY_STACK_CASTER "%3s is already invisible."
        public const UInt32 ImpartInvisibilityCaster = 0xc60001a8;            // ID_CLIENT_ABILITY_IMPART_INVISIBILITY_CASTER "You turn %3s invisible!"
        public const UInt32 ImpartInvisibilityTarget = 0xc60002bd;            // ID_CLIENT_ABILITY_IMPART_INVISIBILITY_TARGET "%2s's %1z turns you invisible!"
        public const UInt32 SmokeBombMissingBelt = 0xc60027fc;                // ID_CLIENT_ABILITY_SMOKE_BOMB_MISSING_ITEM "You need an Invisibility Belt for %1z to trigger your invisibility."
        public const UInt32 SneakerRevealedCaster = 0x7a00012e;    // ID_CLIENT_ABILITY_REVEALER_SNEAKER_REVEALED "You have caught %3s sneaking!"
        public const UInt32 SneakerRevealedTarget = 0x5e00005f;    // ID_CLIENT_ABILITY_SNEAKER_SNEAKER_REVEALED "You have been detected by %2s!"

        /// <summary>The ability id field of a line that names the ability by game-object id (damage lines).</summary>
        public const UInt32 ByGameObject = 0x1000;

        public const byte TypeRefresh = 0x00, TypeAbility = 0x08, TypeGameObject = 0x07;
        private const UInt32 BlankString = 0x01000003;

        /// <summary>Game-object id of an ability (abilityIDs.csv GOID: 1 -&gt; 0x80000400, 474 -&gt; 0x80076800).</summary>
        public static UInt32 AbilityGameObject(UInt16 abilityId)
        {
            return 0x80000000u | ((UInt32)abilityId << 10);
        }

        public static byte[] Build(UInt32 stringId, bool flag, UInt32 ability, UInt32 abilityObject, byte type,
            string caster, string target, params Int32[] values)
        {
            byte[] n1 = Encoding.ASCII.GetBytes(caster ?? "");
            byte[] n2 = Encoding.ASCII.GetBytes(target ?? "");
            UInt16 name1At = 0x17;
            UInt16 name2At = (UInt16)(name1At + 2 + n1.Length + 1);
            UInt16 valuesAt = (UInt16)(name2At + 2 + n2.Length + 1);

            PacketContent pak = new PacketContent();
            pak.AddHexBytes("8167");
            pak.AddUint16(name1At, 1);
            pak.AddUint16(name2At, 1);
            pak.AddUint32(stringId, 1);
            pak.AddByte(flag ? (byte)0x01 : (byte)0x00);
            pak.AddUint32(ability, 1);
            pak.AddUint32(abilityObject, 1);
            pak.AddUint16(valuesAt, 1);
            pak.AddByte(0x00);
            pak.AddByte(type);
            pak.AddUint16((UInt16)(n1.Length + 1), 1);
            pak.AddByteArray(n1);
            pak.AddByte(0x00);
            pak.AddUint16((UInt16)(n2.Length + 1), 1);
            pak.AddByteArray(n2);
            pak.AddByte(0x00);
            pak.AddUint16((UInt16)values.Length, 1);
            foreach (Int32 v in values)
            {
                pak.AddUint32(unchecked((UInt32)v), 1);
            }
            return pak.ReturnFinalPacket();
        }

        /// <summary>A line naming the ability by id (type 08): infections, states, hits.</summary>
        public static byte[] AboutAbility(UInt32 stringId, bool toCaster, UInt16 ability, string caster, string target,
            params Int32[] values)
        {
            return Build(stringId, toCaster, ability, 0, TypeAbility, caster, target, values);
        }

        /// <summary>generic_free_attacks.AbilityOutOfCombat (TestFunction 5): "%1z may not be used while you are affected by the combat state." with [0, 0, 0, 0].</summary>
        public static byte[] NonCombatDeflected(UInt16 ability, string caster)
        {
            return AboutAbility(NonCombatAbility, true, AbilityCatalog.Canonical(ability), caster, caster, 0, 0, 0, 0);
        }

        // Vector26 SSEQ42 sends the break chance as the first argument. Both shots use
        // EnableRootWithChance and the same authored activation strings.
        internal static byte[] RootWithBreakChance(TimedEffects.Active state, bool toCaster, string caster, string target)
        {
            if ((state.Parent != 176 && state.Parent != 254) || state.Target != TempMods.RootedAbility || state.Break != TempMods.BreakRule.Chance)
                return null;
            return AboutAbility(toCaster ? RootCaster : RootTarget, toCaster, state.Parent, caster, target, state.BreakChance, 0);
        }

        /// <summary>A damage line (type 07): "Your %1z does %4I damage to %3s." with [done, raw - done].</summary>
        public static byte[] Damage(bool toCaster, UInt16 ability, string caster, string target, int done, int resisted)
        {
            return Build(toCaster ? DamageCaster : DamageTarget, toCaster, ByGameObject, AbilityGameObject(ability),
                TypeGameObject, caster, target, done, resisted);
        }

        /// <summary>
        /// A heal line (type 07): self (0x7c00000c), caster on another (0x7c00001c), or target from another (0x7c00001d),
        /// with [amount, 0], matching retail Repair RSI / Patcher / Group Repairs / Restore Group / Mobius Code captures.
        /// </summary>
        public static byte[] Heal(UInt32 stringId, bool toCaster, UInt16 ability, string caster, string target, int amount)
        {
            return Build(stringId, toCaster, ByGameObject, AbilityGameObject(AbilityCatalog.Canonical(ability)),
                TypeGameObject, caster, target, amount, 0);
        }

        /// <summary>
        /// Sends the stock heal combat-log lines for a player heal or HOT tick. Self-heals send 0x7c00000c only;
        /// heals on another player send 0x7c00001c to the caster (and flush) and 0x7c00001d to the target (caller flushes target).
        /// </summary>
        public static void TellHeal(WorldClient caster, WorldClient target, UInt16 ability, int amount, string casterName = null)
        {
            if (amount <= 0 || target == null) return;
            string targetName = TimedEffects.PlayerName(target);
            bool self = ReferenceEquals(caster, target) ||
                (caster == null && (string.IsNullOrEmpty(casterName) || casterName == targetName));
            if (self)
            {
                if (target.messageQueue != null)
                    target.messageQueue.addRpcMessage(Heal(HealSelf, true, ability, targetName, targetName, amount));
                return;
            }
            string from = !string.IsNullOrEmpty(casterName) ? casterName : (caster != null ? TimedEffects.PlayerName(caster) : "");
            if (caster?.messageQueue != null)
            {
                caster.messageQueue.addRpcMessage(Heal(HealCaster, true, ability, from, targetName, amount));
                caster.FlushQueue();
            }
            if (target.messageQueue != null)
                target.messageQueue.addRpcMessage(Heal(HealTarget, false, ability, from, targetName, amount));
        }

        /// <summary>"You are no longer %4z." (a state ending on the player, no caster name, ability 0).</summary>
        public static byte[] StateEnd(UInt16 state, string target)
        {
            return Build(StateEnded, true, 0, 0, TypeAbility, "", target, unchecked((Int32)TempMods.StateNameId(state)));
        }

        /// <summary>
        /// Buff refresh/replacement notice (<c>0x7a00014f</c> self, <c>0x7a000150</c> from another caster):
        /// type <c>0x00</c> carrying the new ability id and a single <c>i32</c> value holding the replaced
        /// ability's <c>Info/InfoID</c> (retail captures: 9 packets across 12, 927, 1004, 1089, 1099, 1100, 1101).
        /// </summary>
        public static byte[] BuffRefresh(bool selfCast, UInt16 ability, UInt32 replacedInfoId, string caster, string target)
        {
            return Build(selfCast ? BuffRefreshedSelf : BuffRefreshedTarget, selfCast, AbilityCatalog.Canonical(ability),
                0, TypeRefresh, caster, target, unchecked((Int32)replacedInfoId));
        }

        /// <summary>
        /// Queues the stock refresh line before removing a replaced buff. Area/group abilities
        /// (<c>CastDirectObjects == 9</c>, e.g. Resist Combat 72 and aura pulses 693/695) do not emit it in retail.
        /// </summary>
        public static void TellBuffRefresh(WorldClient caster, WorldClient target, UInt16 ability, UInt16 replacedAbility)
        {
            if (target?.messageQueue == null) return;
            AbilityCatalog.Entry entry = AbilityCatalog.Find(ability);
            if (entry == null || entry.Number("Ability/CastDirectObjects") == 9) return;
            UInt32 replacedInfo = (UInt32)(AbilityCatalog.Find(replacedAbility)?.Number("Info/InfoID") ?? 0);
            if (replacedInfo == 0 || replacedInfo == BlankString) return;

            bool selfCast = caster == null || ReferenceEquals(caster, target);
            string targetName = TimedEffects.PlayerName(target);
            string casterName = selfCast ? targetName : TimedEffects.PlayerName(caster);
            target.messageQueue.addRpcMessage(BuffRefresh(selfCast, entry.Id, replacedInfo, casterName, targetName));
        }

        /// <summary>
        /// Queues per-modifier activation lines from <c>data/ability_catalog.json</c>
        /// (<c>ActivationStringOnSelf</c> for self-casts, <c>ActivationStringSubject</c>/<c>Target</c> when cast on
        /// another player), with each modifier's applied stat value <c>[value, 0]</c> matching retail captures
        /// (Hyper-Speed 12, Hyper-Sprint 184, Upgrade Attacks 314, Combat Hacking 344, Range Booster 345,
        /// Force Enhancer 383, Corrupt Code 2 992, Hyper-Block/Deflect/Dodge/Sense 1099/1100/10/1101).
        /// </summary>
        public static void TellBuffActivation(WorldClient caster, WorldClient target, UInt16 ability, AbilityBuffs.Buff buff)
        {
            if (target?.messageQueue == null || buff == null || buff.EvadeShield) return;
            AbilityCatalog.Entry entry = AbilityCatalog.Find(ability);
            if (entry == null) return;

            bool selfCast = caster == null || ReferenceEquals(caster, target);
            string targetName = TimedEffects.PlayerName(target);
            string casterName = selfCast ? targetName : TimedEffects.PlayerName(caster);

            var modifiers = new System.Collections.Generic.List<(int Order, AbilityCatalog.Modifier Mod)>();
            int index = 0;
            foreach (AbilityCatalog.Modifier m in entry.Modifiers)
            {
                if (m.Number("WhenEnabled", -1) != 2) continue;
                int appliedIndex = -1;
                if (m.Target != 0 && buff.Modifiers != null)
                {
                    for (int i = 0; i < buff.Modifiers.Length; i++)
                    {
                        if (buff.Modifiers[i].Stat == m.Target)
                        {
                            appliedIndex = i;
                            break;
                        }
                    }
                }
                modifiers.Add((appliedIndex >= 0 ? appliedIndex : int.MaxValue - 1000 + index, m));
                index++;
            }
            modifiers.Sort((a, b) => a.Order.CompareTo(b.Order));

            foreach (var (_, m) in modifiers)
            {
                int value = (int)m.Number("MinValue");
                if (m.Target != 0 && buff.Modifiers != null)
                {
                    for (int i = 0; i < buff.Modifiers.Length; i++)
                    {
                        if (buff.Modifiers[i].Stat == m.Target)
                        {
                            value = buff.Modifiers[i].Value;
                            break;
                        }
                    }
                }

                if (selfCast)
                {
                    UInt32 onSelf = (UInt32)m.Number("ActivationStringOnSelf");
                    if (onSelf != 0 && onSelf != BlankString)
                    {
                        target.messageQueue.addRpcMessage(AboutAbility(onSelf, true, entry.Id, targetName, targetName, value, 0));
                    }
                }
                else
                {
                    UInt32 subj = (UInt32)m.Number("ActivationStringSubject");
                    if (subj != 0 && subj != BlankString && caster.messageQueue != null)
                    {
                        caster.messageQueue.addRpcMessage(AboutAbility(subj, true, entry.Id, casterName, targetName, value, 0));
                    }
                    UInt32 targ = (UInt32)m.Number("ActivationStringTarget");
                    if (targ != 0 && targ != BlankString)
                    {
                        target.messageQueue.addRpcMessage(AboutAbility(targ, false, entry.Id, casterName, targetName, value, 0));
                    }
                }
            }
        }

        /// <summary>
        /// Queues the stock <c>81 67</c> activation line for Spy stealth states: Disguise (<c>1114</c>, <c>0x7c000016</c>
        /// <c>[0]</c> per <c>misc.py:268</c> &amp; 7 retail captures), Invisibility (<c>1116</c>, <c>0xc6000056</c>
        /// <c>[0]</c> per <c>misc.py:319</c>), and catalog <c>WhenEnabled == 2</c> <c>ActivationStringOnSelf</c>
        /// modifiers (Sneak <c>1111</c> <c>0x7c00000a</c> and Master Shadow <c>1118</c> <c>0x7c000020</c>, <c>[val, 0]</c>).
        /// Abilities using <c>Ability/StringInit</c> (<c>507</c>/<c>1137</c>) or silent scripts (<c>629</c>) emit none.
        /// </summary>
        public static void TellStealthActivation(WorldClient client, UInt16 ability,
            System.Collections.Generic.IReadOnlyList<AbilityBuffs.Modifier> appliedMods)
        {
            if (client?.messageQueue == null) return;
            string name = TimedEffects.PlayerName(client);
            if (ability == AbilityDisguise.Ability)
            {
                client.messageQueue.addRpcMessage(AboutAbility(DisguiseActivated, true, ability, name, name, 0));
                return;
            }
            if (ability == Stealth.InvisibilityGrantAbility)
            {
                client.messageQueue.addRpcMessage(AboutAbility(InvisibilityActivated, true, ability, name, name, 0));
                return;
            }
            AbilityCatalog.Entry entry = AbilityCatalog.Find(ability);
            if (entry == null) return;
            foreach (AbilityCatalog.Modifier m in entry.Modifiers)
            {
                if (m.Number("WhenEnabled", -1) != 2) continue;
                UInt32 onSelf = (UInt32)m.Number("ActivationStringOnSelf");
                if (onSelf == 0 || onSelf == BlankString) continue;
                int value = (int)m.Number("MinValue");
                if (m.Target != 0 && appliedMods != null)
                {
                    for (int i = 0; i < appliedMods.Count; i++)
                    {
                        if (appliedMods[i].Stat == m.Target)
                        {
                            value = appliedMods[i].Value;
                            break;
                        }
                    }
                }
                client.messageQueue.addRpcMessage(AboutAbility(onSelf, true, entry.Id, name, name, value, 0));
            }
        }

        /// <summary>
        /// Queues the stock <c>81 67</c> reveal lines from <c>ability/utility.py SneakTest</c>:
        /// <c>0x7a00012e</c> ("You have caught %3s sneaking!") to a player detector (flushed immediately) and
        /// <c>0x5e00005f</c> ("You have been detected by %2s!") to the revealed sneaker.
        /// </summary>
        public static void TellSneakRevealed(WorldClient detector, WorldClient sneaker, string detectorName = null)
        {
            string sneakerName = sneaker != null ? TimedEffects.PlayerName(sneaker) : "";
            string who = !string.IsNullOrEmpty(detectorName) ? detectorName : (detector != null ? TimedEffects.PlayerName(detector) : "");
            if (detector?.messageQueue != null)
            {
                detector.messageQueue.addRpcMessage(AboutAbility(SneakerRevealedCaster, true, 0, who, sneakerName, 0));
                detector.FlushQueue();
            }
            if (sneaker?.messageQueue != null)
            {
                sneaker.messageQueue.addRpcMessage(AboutAbility(SneakerRevealedTarget, false, 0, who, sneakerName, 0));
            }
        }

        /// <summary>
        /// Queues and flushes the stock <c>81 67</c> Impart Invisibility success lines from
        /// <c>tempmods.py ImpartInvisibilityInit</c>: <c>0xc60001a8</c> ("You turn %3s invisible!") to the caster and
        /// <c>0xc60002bd</c> ("%2s's %1z turns you invisible!") to the recipient, both naming ability <c>629</c>.
        /// </summary>
        public static void TellImpartInvisibility(WorldClient caster, WorldClient target)
        {
            if (caster == null || target == null) return;
            string casterName = TimedEffects.PlayerName(caster);
            string targetName = TimedEffects.PlayerName(target);
            if (caster.messageQueue != null)
            {
                caster.messageQueue.addRpcMessage(AboutAbility(ImpartInvisibilityCaster, true,
                    Stealth.InvisibilityImpartedAbility, casterName, targetName, 0));
                caster.FlushQueue();
            }
            if (target.messageQueue != null)
            {
                target.messageQueue.addRpcMessage(AboutAbility(ImpartInvisibilityTarget, false,
                    Stealth.InvisibilityImpartedAbility, casterName, targetName, 0));
                target.FlushQueue();
            }
        }

        /// <summary>The caster's line when a state lands, with its values as retail sent them (null: no line).</summary>
        public static UInt32 CasterStateLine(UInt16 state, out Int32[] values)
        {
            switch (state)
            {
                case TempMods.StunAbility:
                    values = new Int32[] { 0 };          // RajkoHaxor's stun on Zombie Lurch (Rajko SomethingMaraC 54689): [0]
                    return StunCaster;
                case TempMods.PowerlessAbility:
                    values = new Int32[] { 0, 0 };       // entilsar lastday2 14846: [0, 0]
                    return PowerlessCaster;
                case TempMods.BlindAbility:
                    values = new Int32[] { 0, 0 };       // entilsar lastday2 29430: [0, 0]
                    return BlindCaster;
                case TempMods.ConfuseAbility:
                    values = new Int32[] { 0, 0 };       // Rajko AgentsAndIntPorting 24937: [0, 0]
                    return ConfuseCaster;
                case TempMods.MezAbility:
                    values = new Int32[] { 0, 0 };       // the target's line (Rajko MaraCThenTimeDOut 61030) had [0, 0]
                    return PacifyCaster;
                case TempMods.EnrageAbility:
                    values = new Int32[] { 0, 0 };       // the target's line (crashover2k_008 38417) had [0, 0]
                    return EnrageCaster;
                default:
                    values = null;
                    return 0;
            }
        }

        /// <summary>
        /// The target's line when a state lands on a player, and its flag byte (retail's stun line had 01, the others 00).
        /// </summary>
        public static UInt32 TargetStateLine(UInt16 state, out Int32[] values, out bool flag)
        {
            flag = false;
            switch (state)
            {
                case TempMods.StunAbility:
                    values = new Int32[] { 0 };          // crashover2k proxy_003 8687: flag 01, [0]
                    flag = true;
                    return StunTarget;
                case TempMods.PowerlessAbility:
                    values = new Int32[] { 0, 0 };       // entilsar lastday2 143646
                    return PowerlessTarget;
                case TempMods.BlindAbility:
                    values = new Int32[] { 0, 0 };       // proxy_020 143154
                    return BlindTarget;
                case TempMods.MezAbility:
                    values = new Int32[] { 0, 0 };       // Rajko MaraCThenTimeDOut 61030
                    return PacifyTarget;
                case TempMods.EnrageAbility:
                    values = new Int32[] { 0, 0 };       // crashover2k_008 38417
                    return EnrageTarget;
                case TempMods.RootedAbility:
                    values = new Int32[] { 0, 0 };       // Rajko MaraCCyphs 51874
                    return RootTarget;
                default:
                    values = null;
                    return 0;
            }
        }
    }
}
