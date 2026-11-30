using System.Text.Json;
using hds;

// Inventory the actual executable support, rather than matching source comments or CSV flags.
string output = args.Length > 0 ? args[0] : "artifacts/ability-audit/server_coverage.json";
static string Consumer(ushort stat) => stat switch
{
    1005 when typeof(AbilityCatalog).Assembly.GetType("hds.WithdrawalInput") != null => "Direct contested Withdraw points and shipped withdrawal tactic factors in ordinary RPC 44",
    1045 => "Linked percentage of direct contested Withdraw points in ordinary RPC 44; retail rounding and coefficient unverified",
    1044 => "OURS additive interlock attack-base initiative; health snapshot sourced, retail consumer unresolved",
    519 or 520 or 1048 when typeof(AbilityCatalog).Assembly.GetType("hds.CombatInsightEngagement") != null => "OURS deterministic new PvP interlock entry scores, only against current217;1048 force percent,519/520 direct roles; no retail contest/shield HP",
    1049 => "OURS percent of base evasion in the current Evade Combat entry rule",
    1052 => "Caster's Sweep Bonus points added once to ordinary Negative Condition Sweep and Sweep Party casts; server policy based on the shipped roll callback",
    212 when typeof(AbilityCatalog).Assembly.GetType("hds.PunishingBlows") != null => "OURS current Daze/Stun/OffBalance damage percent (PunishingBlows consumer present)",
    204 => "stealth detection",
    209 => "stealth level",
    106 or 109 or 1056 or 1057 => "maximum vital",
    112 or 114 or 1058 or 1059 => "regeneration",
    526 => "sitting health regeneration percent, out of combat; adds to the captured 671 stance bonus; native recovery retest unresolved",
    117 => "direct Inner Strength cost reduction consumed by ordinary ability admission and spend; retail rounding unresolved",
    1053 => "linked to stat117 for ordinary ability admission and spend",
    163 or 522 or 524 or 996 or 997 => "combat accuracy",
    1032 => "OURS queued-special direct thrown accuracy (native UI selector inference)",
    959 or 1009 or 1010 or 1027 or 1143 => "combat defence",
    1011 or 1029 or 1030 => "typed combat-special defence in interlock",
    572 => "OURS style-scoped physical Aikido special damage influence",
    183 => "typed combat-special defence and PARTIAL modeled free-cast viral defence (NPC neutral tactic)",
    342 => "PARTIAL modeled primary TF2 free-cast viral attack; native base/link totals unresolved",
    1145 when typeof(AbilityStats).GetMethod("ThrownAccuracy") != null => "OURS level-scaled percent to queued TF4 thrown accuracy, once; direct1032 separate; native coefficient unresolved",
    1147 => "OURS level-scaled percentage bonus to normal free-cast and diagnostic viral accuracy; retail coefficient unresolved",
    637 => "PARTIAL modern free-cast viral consistency; native table with OURS settings/64-significand policy",
    144 or 180 or 181 or 1140 or 1144 => "combat resistance",
    1146 or 1148 when typeof(AbilityCatalog).Assembly.GetType("hds.TypedResistanceBonuses") != null => "OURS level-scaled percentage to existing typed viral/thrown resistance points, once;4*level+20 scale; retail coefficient unresolved",
    157 or 1033 => "OURS normalized typed ability health damage/DOT resistance; native caller/base unresolved",
    159 or 171 or 172 or 1031 or 1034 or 1028 or 1139 or 1142 => "damage",
    174 or 1141 => "healing",
    564 => "Concentration cast-through for explicit interruptible templates (partial)",
    1090 => "linked Concentration 564 for explicitly interruptible casts",
    ConcealmentDetection.Detection => "Detection contest against player disguise and invisibility",
    SixthSense.Detection => "one-roll Sixth Sense scan against the shipped 0/50 Stealth threshold",
    177 => "direct UDB0 caster area radius percent (AbilityTargets and reviewed caster-area97/38 NPC/PvP only; linked1055 unresolved)",
    127 => "UBF0 caster area radius percent (group support and friendly944)",
    575 => "Determination duration mitigation (known target totals)",
    1047 when typeof(AbilityCatalog).Assembly.GetType("hds.DeflectCode") != null => "OURS positive percent shortening of new known hostile controls after raw575, total33% floor; retail coefficient unresolved",
    998 => "Linked owner percentage of ordinary run MovementScale (GOB 115 -> 998); retail coefficient unverified",
    995 or 1039 or 1040 or 1041 or 1042 or 1043 => "control duration",
    530 or 652 or 653 or 654 or 655 or 656 or 706 or 707 => "crafting",
    649 or 956 => "ordinary CBB Code Writer contest or Info debit, including reviewed apparel, weapon and tool recipes; [evidence](WRITE-CODE.md)",
    954 => "general native client Compile60 timer for supported consumables and reviewed equipment; OURS server scheduling; [evidence](WRITE-CODE.md)",
    955 => "native client Compile60 consumable-only timer and matched server completion with 955 removed and restored; [evidence](COMPILE-ORDINARY-IC.md)",
    _ => "total only"
};
static string UtilityCoverage(ushort id) => id switch
{
    ConcealmentDetection.Ability => "stock 12 m caster-area Detection; shared strict contest removes hostile ordinary and imparted invisibility or disguise with counter FX; retains allies and Shadow; [evidence](STEALTH.md)",
    SixthSense.Ability => "loaded self cast; 1500-unit 3D scan, target scan/result notices, 10s 80 c5 display; stock map count/marker verified, FX presentation pending; relationship policy OURS; [evidence](ABILITY-PASSIVE-CONSUMERS.md)",
    971 or 972 => "owned AntiStun pill only: exact42763/42764, CanUseWhileStunned;1s cast, stored own900/600s and shared973600s; removes Stun/Mez tuples, halves actual remaining immunity when half>=1s; item/life/world/cast revalidation; [docs/ANTI-STUN-PILLS.md](ANTI-STUN-PILLS.md)",
    345 => "direct stat177 existing captured+21/30s UDB0 target-centred NPC/PvP area radius consumer; linked75/1055 unresolved; [evidence](ABILITY-DEBUFF-RADIUS.md)",
    38 => "Caster-centred hostile area sampled at completion; stock-verified targeting and exact 8m boundary, same-floor opponents in sight; 3s Stun, 8s immunity and ordinary TF2 contest; [evidence](ABILITY-AREA-DISRUPTION.md)",
    52 => "Computer Hack rule 1002 on the authored Camillo terminal checks loaded Hacker and awards mission XP once; numeric Computer Hacking contest follows an unconditional shipped return; shipped abilityMessageToCaster success and ability-failed lines sent as 81 67 for Hacker; hack XP is its own 80 e6 line with reason 30 \"from hacking a computer\" (shipped RST.HACKCOMPUTER); stat 643 feeds the Computer HackUsable activation time (stored 10 s base, 2-20 s, x0.75), whose server-started record and formula are server-only; Camillo movement is mission scripting; [evidence](MISSION-MACHINES-CRITICAL-OPENING.md)",
    74 => "UBF0 caster area radius percent via stat127; group support and friendly944 only; Sweep Bonus consumed by ordinary casts; [evidence](ABILITY-RESIST-DAMAGE.md)",
    CraftingSession.Ability => "tool-bound exclusive Compile UI session, flag1 activation/flag0 close, linked968 and toggle records, canonical60/812e authority and lifecycle cleanup; stored bit/fragment subset, ordinary consumables and three reviewed equipment recipes; completed failed ordinary contest debits Info and preserves the code charge; broader equipment/ability-code economy unresolved; [docs/COMPILE-ITEMS.md](COMPILE-ITEMS.md)",
    CraftingSession.WriterAbility => "tool531-bound exclusive writer session, loaded970 grant from37, flag1 start/flag0 or811a close, linked968, typing stance and interruption cleanup;8131 is inventory-target7 and cannot activate970 target0; stock812e writes supported consumable, reviewed equipment and supported ability codes with selected ingredient depletion and discounted Info debit; wider categories, signal boosts and economy unresolved; [docs/WRITE-CODE.md](WRITE-CODE.md)",
    UtilityAbilities.DownloadMissionMap => "shipped six-tier mission-accept roll; current-floor 80 c5 objective, enemy, locked-door, friendly NPC, entrance and exit markers; team objective/enemy scope and unload cleanup; [evidence](DATA-MINING.md)",
    UtilityAbilities.DisarmTraps => "Disarm Traps on a followed TrappedState object (DisarmTraps_Test contest, lines 0x7600024e/f/0x76000250, Disarmed/Triggered state); trap damage and Detect Traps absent; [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)",
    UtilityAbilities.OpenLocks => "Pick Lock (rule 4000 DoorPickLock): Open Locks loaded + Lock_Pick/Digital_Camera tool, retail lines 0x7a000141/142/145; door or container moves to the script state; mission `locked=\"1\"` objects; [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)",
    UtilityAbilities.HackConstructKey => "Hardline Hack Construct (rule 10024) ability/faction gate lines only; the stock client offers booth use 7 only during a faction war (clientrules.py), and construct hacking is server-native (rshooks/trgs ComputeHackConstructOutcome, rs.claimConstruct) with only its 80 f7 result lines recoverable; [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)",
    UtilityAbilities.DisableSecurityDevices => "Disable Security Devices use (rule 1012 SecurityPBXDisable): ability + DisableDeviceTool, Security Systems vs Difficulty contest, ACCESS GRANTED/ALARM chat, Disabled/Alarming state; no XP, alarm has no effect; [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)",
    UtilityAbilities.RecallTeamMember => "Recall Team Member: team member, same district, not fighting/dead; caster/target lines 0x7a00015b/15a, phase-out FX, teleport to caster; [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)",
    UtilityAbilities.RecallMissionTeam => "Recall Mission Team: every online team member as Recall Team Member; caster line 0x7a000164; [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)",
    UtilityAbilities.SeeLuggables => "goggles search flag highlights same-floor light luggables/carriers within 5 m through shipped luggable-aura FX; exact native white-glow path unverified; [docs/DATA-MINING.md](DATA-MINING.md)",
    UtilityAbilities.DetectLuggables => "handheld search pings nearest same-floor ground luggable through 80 c5 for its sourced10s activation; native waypoint record and distances beyond i8 ping range absent; [docs/DATA-MINING.md](DATA-MINING.md)",
    UtilityAbilities.FindDataNode => "loaded mastery makes the stock 215 tool use free; matched toggle and FX removal; real loaded tool prerequisites, 10s handheld expiry and tool/pickup/death/unload/zone cleanup; [docs/DATA-MINING.md](DATA-MINING.md)",
    UtilityAbilities.LocateDataNode => "base215 search, separate cap5/cost5 and native activation ID; shared sourced search with mastery621; actual loaded tool prerequisites and handheld10s expiry; [docs/DATA-MINING.md](DATA-MINING.md)",
    AbilityEmpBlast.Ability => "script neutral0/5000 gated by explicit NPC1026 grant; caster-radius10, cast1s, reuse30s, NPC HP/death; production grant owners, item consumption, exact eligibility/TestFunction2 and cost default unresolved; [evidence](ABILITY-EMP-BLAST.md)",
    187 or 188 or 189 or 672 or 673 => "owned bag health boost, stored level gate, cast/life/world authority, stat106 timed600s +100/200/300/400 and expiry/currentHP cap; own30s cooldown, no stored shared family; exact casting animation/stack priority remain unverified; [evidence](HEALTH-BOOST-PILLS.md)",
    _ => ""
};
var rows = AbilityCatalog.All.Values.OrderBy(e => e.Id).Select(e =>
{
    bool cooldown = AbilityCooldowns.TryGet(e.Id, out var cd);
    bool buff = AbilityBuffs.TryGet(e.Id, out var b);
    bool timed = TempMods.TryGet(e.Id, out var t);
    bool hit = AbilityTargets.Retail.TryGetValue(e.Id, out var damage) && !damage.UseAttachedDamage;
    return new
    {
        id = e.Id, cost = HealthBoostPills.Handles(e.Id) ? 0 : AbilityCosts.Cost(e.Id), cost_source = HealthBoostPills.Handles(e.Id) ? "owned item path" : CraftingSession.Handles(e.Id) ? "stored tool/UI session" : AbilityCosts.Retail.ContainsKey(e.Id) ? "capture" :
            e.Has("Ability/AbilityInnerStrengthCost") ? "stored" : "fallback",
        cooldown = cooldown ? new { cd.Seconds, cd.Group, cd.GroupSeconds } : null,
        buff_buffer = e.Modifiers.Any(m => m.Text("StatModInitFunc") == "BufferOverflowInit"),
        health_callback = AbilityHealthCallbacks.Describe(e.Id),
        movement_debuff_scale = AbilityBuffs.ProjectsTimedMovementDebuff(e.Id),
        multifighting = e.Id==140 && typeof(AbilityCatalog).Assembly.GetType("hds.MultifightingInterlock")!=null ? "Recovered multi-on-one math; OURS threshold1/current direct PvP links on ordinary/queued attack and defence; native verifies 0/-10/-15 with one/two/three opponents and -5 with 140 loaded against three; arbitrary multi-NPC absent" : null,
        conditional_stun = AbilityConditionalControls.Handles(e.Id),
        sharpshooter = e.Id==148 && typeof(AbilityCatalog).Assembly.GetType("hds.SharpshooterFreeFire")!=null ?
            "OURS ordinary free-fire gun-vs-fists attack modifier; loaded148 removes short-range/into-melee penalties; 3m caller threshold and live-opponent snapshot; ordinary PvP close interlock applies gun-class and live crowd penalties to both rolls; stock single-NPC close interlock verifies pistol/SMG/rifle penalties on both inputs; retail range and wider roll model unresolved" : "",
        registered_grants = AbilityProgression.GrantsOf(e.Id).Where(child=>AbilityGrantRegistration.Handles(e.Id,child)).ToArray(),
        conditional_thrown_damage = ConditionalThrownDamage.Handles(e.Id),
        conditional_powerless = AbilityConditionalControls.HandlesInitial(e.Id),
        tactical_toggle = e.Id == 9 || e.Id == 15,
        buff_source = !buff ? "none" : AbilityBuffs.Retail.ContainsKey(e.Id) ? "capture" :
            e.Id == 1149 || AbilityHealthCallbacks.Template(e.Id) || AbilityBuffs.Scripted.ContainsKey(e.Id) || AbilityScaledBuffs.TryScriptedTimed(e.Id,50,out _) ? "stored scripted" : AbilityScaledBuffs.TryToggle(e.Id,50,out _) ? "stored learned level" : AbilityScaledBuffs.TryGet(e.Id,50,out _) ? "stored character level" : "stored constants",
        buff_drain = buff && b.DrainAmount > 0 ? new { amount=b.DrainAmount, interval=b.DrainSeconds } : null,
        buff_term = buff ? new { refund_is=b.RefundIS, heal=b.TermHeal, bits=b.DissemblingType } : null,
        buff_stats = buff ? b.Modifiers.Select(m => new { stat = m.Stat, value = m.Value, consumer = Consumer(m.Stat) }).ToArray() : null,
        timed = timed ? t.Mods.Select(m => new { state = m.Proc == TempMods.Proc.State ? m.Target : 0,
            stat = m.Proc == TempMods.Proc.Stat ? m.Target : 0, proc = m.Proc.ToString(), seconds = m.Seconds,
            chance = m.Chance, breaks = m.Break.ToString(), break_chance = m.BreakChance, protect_first_health_change = m.ProtectFirstHealthChange }).ToArray() : null,
        damage = hit ? new { min = damage!.MinDamage, max = damage.MaxDamage } : null,
        resurrection = AbilityResurrection.Handles(e.Id), utility = UtilityCoverage(e.Id), stealth = Stealth.Handles(e.Id),
        healing = e.Healing, direct_damage = e.DirectDamage, dot = e.DamageOverTime,
        player_healing = AbilityHealing.PlayerTarget(e),
        heal_base = e.Modifiers.Where(m => m.Number("WhenEnabled", -1) == 2 &&
            (m.Target == 108 && m.Number("DamageType", -1) == 3 || m.Text("StatModUpdateFunc") == "HOT"))
            .Select(m => AbilityValues.TryValue(m, 50, 50, out int value) ? (int?)value : null).ToArray(),
        passives = AbilityPassives.Modifiers(e.Id).Select(m => new { stat = m.Target,
            consumer = m.Target == 1046 && (e.Id is 240 or 245) ? "Desperation health snapshot" : Consumer(m.Target),
            function = (int)m.Number("ValueFunction"),
            level50 = AbilityValues.TryValue(m, Math.Min(50, (int)e.Number("Ability/AbilityLevelCap", 50)), 50, out int value) ? (int?)value : null }).ToArray(),
        grants = AbilityProgression.GrantsOf(e.Id),
        mobius = e.Id == MobiusCode.Ability ? new { chance = TempMods.MobiusImmunityChance, seconds = MobiusCode.Seconds } : null,
        aura = AbilityAuras.Handles(e.Id) ? new { effect = AbilityAuras.EffectOf(e.Id), friendly = AbilityAuras.Friendly(e.Id), drain = AbilityAuras.DrainOf(e.Id), interval = AbilityAuras.IntervalOf(e.Id) } : null,
        sweep = AbilityHostile.IsSweep(e.Id),
        consumable_sweep = ConsumableItems.Items.Any(p => p.Value.AbilityId == e.Id && ConsumableItems.IsUsable(p.Value) &&
            (p.Value.Effect == ConsumableItems.Effect.Cure || p.Value.Effect == ConsumableItems.Effect.ConditionSweep)),
        instant_hostile = AbilityHostile.Lands(e.Id),
        buff_dispel = e.Modifiers.Where(m => m.Number("WhenEnabled", -1) == 2 &&
            (m.Text("StatModInitFunc") == "RemoveRandomBuff" || m.Text("StatModInitFunc") == "UpgradeSweepPulse"))
            .Select(m => new { callback=m.Text("StatModInitFunc"), chance=m.Number("ProcTriggerChance",1) }).ToArray(),
        catalog_debuff = AbilityHostile.Catalog(e.Id) != null,
        // Combat styles: the active style's while-enabled modifiers at level 50 (CombatStyles)
        style = CombatStyles.Modifiers(e.Id).Select(m => new { stat = m.Target, consumer = Consumer(m.Target),
            level50 = AbilityValues.TryValue(m, 50, 50, out int value) ? (int?)value : null }).ToArray(),
        special_move_style = CombatStyles.IsSpecialMove(e.Id) && !CombatSpecials.IsRifleOpener(e.Id)
            ? CombatStyles.RequiredStyle(e.Id) : 0,
        sneak_bonus = SneakAttacks.Bonus(e.Id,true),
        special_animation = CombatAnimations.Special(e.Id,true,CombatTactic.Speed)?.Id,
        special_animation_rule = CombatAnimations.HasAbilityRule(e.Id),
        weapon_style_exchange = CombatStyles.WeaponStyles.Contains(e.Id),
        stealth_shield = StealthShieldAbilities.Describe(e.Id),
        proxy_technician = ProxyTechnician.Describe(e.Id),
        special = CombatSpecials.Describe(e.Id)
    };
});
Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(output))!);
// Optional inventory evidence is emitted only for its actual producers.
File.WriteAllText(output, "[\n" + string.Join(",\n", rows.Select(row => "  " + JsonSerializer.Serialize(
    JsonSerializer.SerializeToElement(row).EnumerateObject()
        .Where(p => p.Name != "mobius" || p.Value.ValueKind != JsonValueKind.Null)
        .Where(p => p.Name != "conditional_stun" || p.Value.GetBoolean())
        .Where(p => p.Name != "movement_debuff_scale" || p.Value.GetBoolean())
        .Where(p => p.Name != "sharpshooter" || p.Value.GetString() != "")
        .Where(p => p.Name != "consumable_sweep" || p.Value.GetBoolean())
        .Where(p => p.Name != "buff_dispel" || p.Value.GetArrayLength() != 0)
        .Where(p => p.Name != "proxy_technician" || p.Value.GetString() != "")
        .ToDictionary(p => p.Name, p => p.Value)))) + "\n]\n");
Console.WriteLine("Wrote " + output);
