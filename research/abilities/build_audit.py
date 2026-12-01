"""Build the per-ability audit from the shipped catalog and executable server coverage inventory.

dotnet run --project tools/AbilityAudit
python research/abilities/build_audit.py
"""
from audit_links import rebase_links
from parity_progress import Evidence, summarize
import argparse
import collections
import csv
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output-dir', type=Path, help='Write the current Markdown, CSV and coverage review bundle here')
parser.add_argument('--source-base-url', help='Pinned HTTPS repository blob URL for portable artifact evidence links')
parser.add_argument('--coverage', type=Path, help='Executable AbilityAudit JSON inventory (default: ignored artifacts/ability-audit/server_coverage.json)')
parser.add_argument('--baseline', type=Path, help='Prior generated CSV for status transitions and remaining-item changes')
parser.add_argument('--update-markdown-snapshot', action='store_true', help='Explicit docs-only historical snapshot refresh')
args=parser.parse_args()
baseline = args.baseline.read_text(encoding='utf-8-sig') if args.baseline else None
if args.output_dir and args.update_markdown_snapshot:
    parser.error('--output-dir and --update-markdown-snapshot are separate workflows')
artifact_dir=args.output_dir or ROOT / 'artifacts/ability-audit'
coverage_path = args.coverage or ROOT / 'artifacts/ability-audit/server_coverage.json'
if not coverage_path.is_file():
    parser.error(f'Executable coverage not found: {coverage_path}. Run dotnet run --project tools/AbilityAudit first, or pass --coverage with a freshly generated inventory. The tracked historical inventory is not a current fallback.')
artifact_dir.mkdir(parents=True,exist_ok=True)

catalog = json.loads((ROOT / 'data/ability_catalog.json').read_text())
abilities = {r['id']: r for r in catalog['abilities']}
coverage = {r['id']: r for r in json.loads(coverage_path.read_text())}
assert set(coverage) == set(abilities)


def goid(value):
    return (int(value) & 0x7fffffff) >> 10 if int(value) & 0x80000000 else 0


names = {}
with (ROOT / 'research/community-data/abilities.txt').open() as stream:
    for row in csv.reader(stream):
        if len(row) >= 3:
            names[goid(row[0])] = row[2]


def name(i):
    return names.get(i, abilities.get(i, {}).get('name', str(i)).removesuffix('Ability'))


def fields(i):
    return abilities[i]['fields']


def mods(i):
    return [{k.split('/', 1)[1]: v for k, v in fields(i).items() if k.startswith(c['name'] + '/')}
            for c in abilities[i]['components'] if c['type'] == 41]


def dependencies(i):
    return {goid(v) for k, v in fields(i).items() if k == 'Ability/DisciplineBelongsTo' or k.endswith('/ReqAbilityID')} - {0, i}


def ancestors(i):
    seen, queue = {}, [(i, 0)]
    while queue:
        current, distance = queue.pop(0)
        if current in seen or current not in abilities:
            continue
        seen[current] = distance
        queue.extend((p, distance + 1) for p in sorted(dependencies(current)))
    return seen


def category(i):
    return int(fields(i).get('InvItem/GOCategoryID', 0)).to_bytes(4, 'little')[:3].decode('ascii', 'replace')


def role(i):
    chain = ancestors(i)
    roles = {137: 'Martial Artist', 128: 'Gunman', 155: 'Operative / Spy', 52: 'Hacker', 18: 'Coder', 397: 'Game Master'}
    matches = [(chain[p], text) for p, text in roles.items() if p in chain]
    if matches:
        return min(matches)[1]
    return {'C': 'Coder', 'H': 'Hacker', 'O': 'Operative', 'A': 'Awakened', 'W': 'Legacy / special weapon', 'G': 'Generic combat'}.get(category(i)[1:2], 'Shared / unassigned')


def tree(i):
    parent = goid(fields(i).get('Ability/DisciplineBelongsTo', 0))
    if parent:
        return name(parent)
    if fields(i).get('Ability/IsDiscipline'):
        return name(i)
    candidates = [(d, p) for p, d in ancestors(i).items() if p != i and fields(p).get('Ability/IsDiscipline')]
    return name(min(candidates)[1]) if candidates else 'Shared / no stored parent'


functions = collections.defaultdict(list)
for path in sorted((ROOT / 'research/client-scripts').rglob('*.py')):
    for line, text in enumerate(path.read_text(errors='replace').splitlines(), 1):
        match = re.match(r'^def (\w+)\(', text)
        if match:
            functions[match[1]].append((path.relative_to(ROOT).as_posix(), line))


LEGACY_SOLDIER_MODULES = 'research/client-scripts/ability/soldier/old_sm_'


def callbacks(i, *, include_legacy=False):
    explicit = {v for m in mods(i) for k, v in m.items() if k.endswith('Func') and isinstance(v, str) and v}
    stem = abilities[i]['name'].removesuffix('Ability')
    # abilities.GetImportObjects omits old_sm_* from the normal server startup.
    explicit.update(f for f, matches in functions.items() if f.startswith(stem + '_')
                    and (include_legacy or any(not path.startswith(LEGACY_SOLDIER_MODULES) for path, _ in matches)))
    if i == 85:
        explicit.add('MezzingInit')
    return sorted(explicit)


def source_links(i):
    links = []
    active = set(callbacks(i))
    for f in callbacks(i, include_legacy=True):
        matches = functions.get(f)
        if matches:
            path, line = next((match for match in matches if not match[0].startswith(LEGACY_SOLDIER_MODULES)), matches[0])
            link = f'[{f}](../{path}#L{line})'
            links.append(link if f in active else f'{link} (legacy module omitted at startup)')
        else:
            links.append(f'`{f}` (native/unresolved)')
    return ', '.join(links)


damage_types = {0: 'physical', 1: 'ballistic', 2: 'viral', 3: 'heal', 7: 'thrown'}


def expected(i):
    result = []
    for m in mods(i):
        target, state = goid(m.get('TargetAttribute', 0)), goid(m.get('TargetState', 0))
        value = str(m.get('MinValue', '?'))
        if m.get('MaxValue') != m.get('MinValue'):
            value += '..' + str(m.get('MaxValue', '?'))
        duration = f"{m.get('Duration', '?'):}s" if m.get('DurationType') == 0 else 'instant' if m.get('DurationType') == 1 else 'while enabled' if m.get('DurationType') == 2 else 'native duration'
        proc = m.get('StatModUpdateFunc', '')
        if target == 108:
            result.append(f"{damage_types.get(m.get('DamageType'), 'health effect')} raw {value} ({duration})")
        elif proc == 'HOT' or str(proc).endswith('DOT'):
            result.append(f'{proc} raw total {value} ({duration})')
        elif state:
            result.append(f'{name(state)} ({duration})' + (f", {m['ProcTriggerChance'] * 100:g}% proc" if 'ProcTriggerChance' in m else ''))
        elif target == 968 and i in (969, 970):
            result.append(f"{abilities[target]['name']} [{target}] UI session link ({duration})")
        elif target:
            scaling = f" × native function {m['ValueFunction']}" if m.get('ValueFunction', 0) else ''
            if 'ValueScale' in m:
                scaling += f" / scale {m['ValueScale']}"
            result.append(f'{name(target)} raw {value}{scaling} ({duration})')
        grant = goid(m.get('TargetAbilityGrant', 0))
        if grant:
            result.append(f'grant {name(grant)} [{grant}]')
    if i == 967:
        result.append('heal 10% max health; 1% chance of 10s ability immunity')
    if 'HyperJump' in abilities[i]['name']:
        result.append('hyperjump movement / rank-dependent range')
    sources = source_links(i)
    if sources:
        result.append(sources)
    return '; '.join(dict.fromkeys(result)) or 'Native action / passive metadata; no decoded stored modifier'


UTILITY_NOTES = {538: 'presentation only; no effect executor; prerequisite tier only (no script references it); see [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)', 539: 'presentation only; no effect executor; prerequisite tier only (no script references it); see [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)', 540: 'presentation only; no effect executor; flag read by Find Data Node goggles (luggable glow); needs the visual locate record; see [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)', 541: 'presentation only; no effect executor; flag read by Find Data Node handheld (nearest luggable); needs requestLuggableLocation; see [docs/UTILITY-ABILITIES.md](UTILITY-ABILITIES.md)'}

# Data-mining overrides; all other executors retain their runtime inventory and sourced notes.
DATA_MINING = {
    345: ('direct stat177 existing captured+21/30s UDB0 target-centred NPC/PvP radius; native owner/UI formula, server landing policy follows74; linked75/1055 unresolved; [evidence](ABILITY-DEBUFF-RADIUS.md)', 'partial'),
    215: ('base215 search, separate cap5/cost5 and native activation ID; shared sourced search with mastery621; actual loaded tool prerequisites and handheld10s expiry; [docs/DATA-MINING.md](DATA-MINING.md)', 'partial'),
    44: ('shipped mission-accept roll and six cumulative flags; stock 80 c5 marker policy for objects, hostiles, locked doors, friendly NPCs, entrances and exits; same-floor pings and leader objective/hostile sharing; unload ends the reveal, with no restart on reload in the same mission; [docs/DATA-MINING.md](DATA-MINING.md)', 'partial'),
    538: ('metadata only: GOB prerequisite tier of 537/539 (requires621@20); no modifier, grant, tool or script reader; the locator flag the scripts read is540; loading publishes no stat; [evidence](ABILITY-COSMETIC-ROWS.md)', 'partial'),
    539: ('metadata only: GOB prerequisite tier (requires621@22 and538, no dependent); no modifier, grant, tool or script reader; the tap flag the scripts read is541; loading publishes no stat; [evidence](ABILITY-COSMETIC-ROWS.md)', 'partial'),
    540: ('goggles search flag highlights same-floor light luggables/carriers within 5 m through shipped luggable-aura FX; exact native white-glow path unverified; [docs/DATA-MINING.md](DATA-MINING.md)', 'partial'),
    541: ('handheld search pings nearest same-floor ground luggable through 80 c5 for its sourced10s activation; native waypoint record and distances beyond i8 ping range absent; [docs/DATA-MINING.md](DATA-MINING.md)', 'partial'),
    621: ('distinct215/base and621/mastery locator searches, real loaded tool prerequisites,10s handheld expiry, native 80 cd/cb/ce FX and own-ID 80 bd activation; tool/pickup/death/unload/zone cleanup; no sourced ambient coordinates or tapping economy; [docs/DATA-MINING.md](DATA-MINING.md)', 'partial'),
}

# Coder simulacra executors (hds/world/Structures/CoderPets.cs; evidence and choices in docs/CODER-PETS.md)
_summon = 'NPC_BASE_SIMULACRA spawn (retail creation layout), owned; native8176/77/78 window registration/removal/status; follow/assist/orders 81 7a-7c; dies; dismiss/resummon/logout/zone removal; level sim_clamp {}-{}; HP retail 337@7/1950@50, interpolated; damage = NPC round model (choice)'
PETS = {
    25: 'own live pet within 10 m out of combat; 50 IS/4 s/8 s; 300 s caster-level x0.5 Melee 159 and Ballistic 171 influence on Proxy damage, fixed Force Combat 519 +40 in modeled melee entry against the captured NPC Evade shield; stock Attack, Aggressive, Passive and expiry verified',
    26: 'loaded, outside combat; live opposing player pet in sight within 16m through its owner; fixed 13000 type5, ordered lethal impact and ordinary pet death',
    **{a: _summon.format(lo, hi) + '; configured Remote Proxy sheet or random stock pool' for a, lo, hi in ((27, 1, 4), (29, 8, 17), (586, 18, 34), (594, 35, 50))},
    28: _summon.format(4, 7) + '; configured Remote Proxy sheet or random stock pool; prepares the replacement before retiring the previous summon and publishes one replacement; stock Deactivate removes the current proxy',
    **{a: _summon.format(lo, hi) + '; Nuker sheet' for a, lo, hi in ((22, 4, 7), (601, 8, 17), (611, 18, 34), (616, 35, 50))},
    **{a: _summon.format(lo, hi) + '; Healer sheet heals owner (amount a choice)' for a, lo, hi in ((602, 12, 22), (612, 23, 43), (617, 44, 50))},
    20: 'own simulacrum only; Max Health +level x15 and four resistance ratings +level x2 for 600s; NPC melee retaliation consumes the Fortify rating using the shipped armor curve normalized to ordinary pet damage (OURS pet caller)',
    603: 'own simulacrum only; sourced 50m range scaled by selection-range debuff at admission and landing; stock brackets the 10m reduced range; 600s IS cost -20%/regen +50%; base pool/cost/regen OURS',
    34: 'own simulacrum only; pet-centred 8m blast on NPCs and eligible hostile players; DetonateProxyProc internal viral child 1109 uses pet-level typed resistance; owner receives normal credit; pet takes 13000 after 0.5s',
    19: 'own simulacrum only; stored 8000 type-5 hit and +50 caster IS verified on a surviving fortified Proxy; DecoyDuration 60s unresolved',
    609: 'toggle; 5 IS/5s drain with deactivation; 699 typed Viral Damage172/Healing174 influence +level x0.5 within20m; Nuker hit/Healer heal percentage scaling; no Proxy damage',
    619: 'toggle; initial 700 pulse within10m to live friendly simulacra; 5 IS/5s refresh with no debit on shortfall; unload and source termination stop further pulses; last child expires independently',
    699: 'Daemon Boost 1.0 pulse: Viral Damage172/Healing174 influence +level x0.5 for5s; percentage Nuker damage/Healer heal only',
    700: 'Daemon Boost 2.0 pulse: five-second caster-level x1.3 melee, ballistic and viral accuracy; friendly simulacra within10m; actual Proxy melee/ballistic and Nuker viral combat inputs',
}
PET_REPAIRS = {30, 31, 587, 596, 615}

PASSIVE_LIMITS = {
    16: 'stock consumer only: Damage Against Vulnerability 212 is read only by interlock calcDamageForLoser, which adds 15% + 212 only after an exploited vulnerability; generateVulnerabilities/generateExploitsForPlayers have no shipped caller and are gated by consolevar.CombatTacticVulner, so no 7.6005 hit changes; retired (full-price buyback, requires retired 15/7); [evidence](ABILITY-PUNISHING-BLOWS.md)',
    18: 'metadata only: Coder tree container for24/27/30/36/37/970/1008; no modifier, grant or callback; loading publishes no stat; shipped CoderApplication has no caller in any script, GOB string or client string, so its seven crafting records are unreachable; [evidence](ABILITY-COSMETIC-ROWS.md)',
    35: 'BLOCKED: shipped toggle pulses ApplyAuraEffect697 every5s (no IS drain) to friendly simulacra; no server Code Shaper aura executor, and no incoming viral attack reaches a player pet to consume Viral Defense; [evidence](ABILITY-COSMETIC-ROWS.md)',
    75: 'record only: GOB177 links1055 with its own zero-filled owner coefficient, so1055 leaves every UDB0 radius unchanged (stock356 witness); [evidence](ABILITY-COSMETIC-ROWS.md)',
    161: 'record only: 577 has no AttributeLink; shipped BaseSneakAttackTestFn sets SUCCESS without reading it, and sneak opener admission ignores the target total; [evidence](ABILITY-COSMETIC-ROWS.md)',
    165: 'BLOCKED by the data-node tapping executor: TapDataNode_Subject/UpdateTapDataNode delegate to native activateTapDataNode/updateTapDataNode; access, yield and depletion rules are not shipped and no data node is placed; [evidence](ABILITY-COSMETIC-ROWS.md)',
    297: 'record only: Decryption Skill709 has no reader in the shipped scripts, GOB or client; shipped Encrypt/DecryptCode (rules6003/6004) read learned297 x4, need Tool/Class4001 (Cryptography_Tool614 is4004) and a stored difficulty, and no template uses either rule or stores either difficulty, so no 7.6005 object can be decrypted; [evidence](ABILITY-COSMETIC-ROWS.md)',
    397: 'metadata only: no modifier, children, grant or callback (only NPCAssassin714 names it); loading publishes no stat; [evidence](ABILITY-COSMETIC-ROWS.md)',
    512: 'record only: Repair Skill708 has no reader in the shipped scripts, GOB or client; the only shipped repair rule (Repair1337) returns SUCCESS without reading the ability, tool or skill, and no item stores durability; [evidence](ABILITY-COSMETIC-ROWS.md)',
    515: 'WriteCodeTest discount is applied to the supported ordinary Writer path; wider category/signal-boost behavior unresolved',
    537: 'metadata only: Data Miner tree container for538-541/621/622; no modifier, grant or callback; loading publishes no stat; [evidence](ABILITY-COSMETIC-ROWS.md)',
    622: 'BLOCKED by the data-node tapping executor: stored AbilityID aliases165; native tapping, access and yield are unresolved and no data node is placed; [evidence](ABILITY-COSMETIC-ROWS.md)',
    697: 'BLOCKED: shipped selector19 friendly simulacra within10m, Viral Defense183 caster level x0.96 for5s; no Code Shaper aura executor and no incoming viral path to player pets; [evidence](ABILITY-COSMETIC-ROWS.md)',
    1199: 'metadata only: Organization tree container for1163-1198; no modifier, grant or callback; loading publishes no stat; [evidence](ABILITY-COSMETIC-ROWS.md)',
}


# Usable rows whose stored record ends before the IS-cost field (ABILITY-ZERO-FILLED-COSTS.md).
ZERO_FILLED_USABLE = {9, 14, 15, 16, 17, 44, 101, 129, 132, 133, 142, 147, 156, 158, 186, 207, 208, 276, 277, 297, 363, 507,
                      512, 547, 872, 969, 1008, 1022, 1023, 1024, 1025, 1111, 1112, 1114, 1137, 1180, 1181, 1182}

# Retail-unusable templates and their sourced access answers (ABILITY-RETIRED-ACCESS.md).
EVIDENCE = '[evidence](ABILITY-RETIRED-ACCESS.md)'
RETIRED_ACCESS = {
    7: 'retired: stored character level 99 refuses a direct load at levels 1–50; loads only as the owned parent Precise Blow 15 requires, and has no stored modifier; full-price rshooks.VendorBuyback refund; 2005 launch Awakened ability, absent from the July 2009 Awakened vendor stock; ' + EVIDENCE,
    13: 'retired: stored character level 99 load gate; no grant, item or parent role in the 44,406-template GOB; full-price rshooks.VendorBuyback refund; 2005 launch Awakened ability, absent from the July 2009 Awakened vendor stock; QA-seeded damage, periodic FX and IS drain verified; ' + EVIDENCE,
    366: 'retired: stored character level 99 load gate; no grant, item or parent role in the GOB; full-price rshooks.VendorBuyback refund; 2005 launch Master Shadow ability; QA-loaded cast verified in stock: self, already-invisible and 8 m range refusals, 100 IS, 1.5s cast and 629 kInvisible 120s on the selected friendly player ([native](https://github.com/kylebrussell/mxo-hd/pull/1181#issuecomment-7164105472)); ' + EVIDENCE,
    871: 'retired: Zen Master discipline with stored character level 99 load gate; no grant, item or parent role (872 is its internal health-callback child); full-price rshooks.VendorBuyback refund; QA-forced loads run the while-loaded health listener that reapplies 872; ' + EVIDENCE,
    947: 'unreleased: stored character level 99 load gate; no grant, item or parent role, no VendorPrice and no buyback entry; absent from the 2005 guide and the 2009 captures; ' + EVIDENCE,
    948: 'unreleased: stored character level 99 load gate; no grant, item or parent role, no VendorPrice and no buyback entry; absent from the 2005 guide and the 2009 captures; ' + EVIDENCE,
    1124: 'retired pre-revamp template: RequiresTool enforced before cost/cast, and none of 869 shipped tools names 1124 (Disrupt Connection Tool 470 names 1125); 384 replaced it under the same strings; no 7.6005 executor, and the 2005 effect is documented only in the guide; ' + EVIDENCE,
}

# Rows whose shipped data proves no executor of their own: tree containers, prerequisite tiers and stats whose only
# shipped consumer is null. Their remaining evidence is tests plus a native load/record pass (ABILITY-COSMETIC-ROWS.md).
METADATA_ONLY = {16, 18, 75, 161, 297, 397, 512, 537, 1199}

# Rows whose executor exists only in the unshipped retail server; no shipped source can close them.
BLOCKED = {
    165: 'Data-node tapping is server-native: TapDataNode_Subject/UpdateTapDataNode/TermTapDataNode call activateTapDataNode/updateTapDataNode, no shipped script reads Tap Data Node Skill 704, the access contest, yield and depletion rules are not shipped, no data node is placed in shipped world data ([evidence](ABILITY-COSMETIC-ROWS.md))',
    622: 'Same server-native tapping executor as 165, whose AbilityID it stores ([evidence](ABILITY-COSMETIC-ROWS.md))',
    35: 'Viral Defense needs an incoming viral attack on a player simulacrum, and the only incoming pet damage is NPC melee retaliation, so the NPC combat lane must add viral attacks on pets first. The sourced pulse (ApplyAuraEffect 697 every 5 s, no IS drain) can be added with that path ([evidence](ABILITY-COSMETIC-ROWS.md))',
    697: 'Same consumer gap as 35: selector 19 friendly simulacra within 10 m gain Viral Defense 183 at caster level x0.96 for 5 s, but nothing deals viral damage to a player simulacrum ([evidence](ABILITY-COSMETIC-ROWS.md))',
}

STOCK_VERIFIED_SUMMARIES = {
    362: '29 base IS, 2 s cast and 58 s reuse; selected hostile splash within 7 m of its centre; no damage; 12 s Blind with linked attack penalty and no immunity',
    450: '45 IS, 2 s cast and 10 s own/5 s group 690 reuse; selected hostile within 20 m, equipped rifle and Rifles at rest; fixed player Ballistic base 49 with influence and typed resistance; −75 in all three movement channels for 8 s with live restoration; retained NPC ranges separate',
    468: '56 IS, 8 s cast and 30 s reuse; selected hostile within 16 m, Hacker Style at rest and 6 m splash around the selected target; fixed Viral base 1 with typed resistance; independent 50% landed marker lasting 0.1 s, then 6 s Stun and separate 6 s immunity',
    478: '42 IS, 2 s cast and 30 s reuse; one selected hostile, no damage; Stealth Detection 204 and Combat Evasion 520 each −100 for 60 s; live detection and Evade entry consume them; independent 10% Blind for 8 s',
    482: '56 base IS, 4 s cast and 60 s reuse; one selected hostile, no damage; authored Stun and Blind for 6 s and Daze, Off-Balance and Stagger for 5 s, with applicable duration influence; terminal marker publishes separate 12 s immunity',
    492: '45 IS, 2 s cast and 10 s own/5 s group 690 reuse; dual-SMG hostile cone at rest within 8 m; fixed player Ballistic base 21; Root for 8 s with movement correction and release; retained NPC Root is 14.08 s',
    493: '50 IS, 2 s cast and 10 s own/5 s group 690 reuse; dual-SMG hostile cone at rest within 8 m; fixed player Ballistic base 35; independent 30% landed Enrage for 10 s; retained NPC damage separate',
    494: '38 IS, 4 s cast and 10 s own/5 s group 689 reuse; staggered original opponent with dual SMGs and active style; fixed Ballistic base 123; +24 queued tactic or at-rest cast; ILDB move 21084; 40% landed Enrage for 8 s',
    496: '45 IS, 4 s cast and 10 s own/5 s group 689 reuse; dazed original opponent with dual SMGs and active style; fixed Ballistic base 150; +24 queued tactic or at-rest cast; ILDB move 21085; Melee and Ballistic Accuracy each −15 for 8 s',
    499: '30 IS and 10 s own/5 s group 690 reuse; instant +29 queued Handguns special with dual handguns and the original Off-Balance opponent; fixed Ballistic base 98; move 9533 at the observed 140-unit pose; 6 s base Powerless with duration bonuses and independent immunity',
    969: 'Loaded 277 grants Compiler activation on the selected bag tool. The exclusive session publishes a zero-value 968 link and typing stance. Closing or accepted movement clears both. Moving during a pending compile cancels it and preserves Info and the code charge.',
    970: 'Loaded 37 grants Writer activation on the selected Code Analyser. The exclusive session publishes a zero-value 968 link and typing stance. Turning leaves it active. Closing or accepted movement clears both.',
}


AT_REST_MOTIONS = {279: 'FreeAttackWeaponSMKnifeThrow 0x40', 280: 'FreeAttackWeaponSMKnifeThrow 0x40', 130: 'FreeAttackWeaponSMPistolHinderingShot 0x5d', 454: 'FreeAttackWeaponSMRifleDeadlyShot 0x60'}
SNEAK_OPENER_ROUNDS = {152: 19599, 153: 19598, 287: 19597, 286: 19593, 288: 19594, 289: 19590, 385: 19592, 386: 19600, 387: 19591, 388: 19595}

LANE_THROWN_DAMAGE = {
    286: 'stored fixed thrown base 80 plus the stealth-started +300 opener bonus before influence and typed resistance; stock 528 neutral / 434 under +75 Thrown at level 50',
    288: 'stored fixed thrown base 37 plus the stealth-started +775 opener bonus before influence and typed resistance; stock 1128 neutral at level 50',
    289: 'stored VF3 thrown base (min 20, scale 3) plus the stealth-started +600 opener bonus before influence and typed resistance; stock 1070 neutral at level 50',
    385: 'stored fixed thrown base 164 plus the stealth-started +725 opener bonus before influence and typed resistance; stock 1146 neutral / 942 under +75 Thrown at level 50',
    365: 'stored fixed thrown base 29 before influence and typed resistance; stock 37 neutral / 30 under +75 Thrown at level 50',
    387: 'stored fixed thrown base 75 plus the stealth-started +950 opener bonus before influence and typed resistance; stock 1578 neutral at level 50',
    388: 'stored fixed thrown base 56 plus the stealth-started +1200 opener bonus before influence and typed resistance; stock 1745 neutral at level 50',
    1130: 'stored VF3 level-scaled thrown base (131 at level 50) before influence and typed resistance; stock rank-50 throw 201 neutral / 182->149 under +75 Thrown',
    1133: 'stored VF3 level-scaled thrown base (113 at level 50) before influence and typed resistance; stock 157 neutral / 129 under +75 Thrown',
    1134: 'stored VF3 level-scaled thrown base (141 at level 50) before influence and typed resistance; stock 195 neutral / 160 under +75 Thrown',
}


def server(i):
    if i in STOCK_VERIFIED_SUMMARIES:
        return STOCK_VERIFIED_SUMMARIES[i]
    if i == 242:
        return 'IS 30; 2s cast; reuse 10s / group 689 5s; fixed Ballistic base 5 with influence and resistance; selected Handguns cast at rest or queued with +10 tactic; caster defenses 1009/1010/1011 +20 for12s on landing; 9530 at the authored close pose, 9529 medium fallback, ordinary exchange on miss; [evidence](GUNMAN-PARITY-2.md)'
    if i == 244:
        return 'IS 30; 2s cast; reuse 10s / group 689 5s; fixed Ballistic base 18 with influence and resistance; dual handgun direct or +15 queued Handguns cast; 40% landed Powerless for8s with linked timer; 9534 at the authored close pose, 9519 medium fallback, ordinary exchange on miss; [evidence](GUNMAN-PARITY-2.md)'
    if i == 1107:
        return 'rank-zero grant from loaded599; 200 base IS, 2s cast and 15s reuse; same owned visible pet within16m through landing; pet action cost -25% and IS regen +50% for600s; pet HP regen +50% on common rate and immediate/10s NegativeConditionSweepPulse on the selected pet; [evidence](https://github.com/kylebrussell/mxo-hd/pull/1051#issuecomment-7120753093)'
    if i == 442:
        return '30 IS; loaded Rifles and an equipped rifle required to start at rest; Ballistic Accuracy +20 consumed by ordinary rifle shots; 30 IS every5s; manual off or shortfall removes the bonus and starts 15s own reuse; [evidence](GUNMAN-PARITY-2.md)'
    if i == 436:
        return '100 IS, 8s cast and 15s reuse; caster-centred 10m team area with support-radius influence; 300s caster-level typed defense records; RefundIS grants 25 once to each terminating recipient; a pending cast requires loaded436 and landed copies persist through Archive unload'
    if i in RETIRED_ACCESS:
        return RETIRED_ACCESS[i]
    if i == 1149:
        if any(m['consumer'] != 'total only' for m in coverage[i].get('buff_stats', [])):
            return "OURS: capped Initiative1044 adds attack-base points once in NPC/PvP interlock, excluding escape/freefire/freecast; sourced20s health snapshot, IS10/reuse90/buffer10; retail gameplay caller unresolved; [policy](DESPERATION-INITIATIVE.md)"
        return "COSMETIC:20s health/InitiativeBonus snapshot1044; IS10/reuse90/buffer10; expiry/death/unload cleanup; no recovered combat consumer; [source boundary](DESPERATION.md)"
    if i in DATA_MINING:
        return DATA_MINING[i][0]
    if i == 331:
        return '27 base IS, 8s cast and 15s own/shared684 reuse; loaded Hacker Style at rest binds the original visible hostile through landing; stock verifies 24/34 refusals and one selected-target hit; current generic damage and archived magnitude remain unresolved'
    if i == 415:
        return '23 base IS, 4s cast and 8s own/4s shared682 reuse; loaded Hacker Style at rest binds the original visible hostile through landing; fixed viral base52, ordinary caster influence and typed resistance; stock 75 neutral and61 resisted'
    if i == 481:
        return '47 IS, 2s cast and 30s reuse; bound selected hostile within14m and live Archive membership through landing; 150-point buffer record for60s, capped by the documented server capacity; existing upgrades stay active; term returns capacity'
    if i == 488:
        return '50 IS, 4s cast and 10s reuse; bound selected hostile within16m and live Archive membership through landing; removes one eligible upgrade and adds a 150-point buffer record for50s under the documented server capacity; term returns capacity; no HP damage or target IS debit'
    if i == 1092:
        return '20 base IS and 30s reuse; caster-only captured Concentration +7, Heal and Upgrade Area Radius +10 and Healing +6; the live interruption, recipient range and heal totals consume them; Team Patcher replacement removes all three; [evidence](https://github.com/kylebrussell/mxo-hd/pull/960#issuecomment-7098249561)'
    r, f = coverage[i], fields(i)
    parts = []
    if r.get('stealth'):
        parts.append('stealth state, visibility and detection executor; script tests/drains; [details and limits](STEALTH.md)')
    if r.get('utility'):
        parts.append(r['utility'])
    if i in UTILITY_NOTES:
        parts.append(UTILITY_NOTES[i])
    if r.get('multifighting'):
        parts.append(r['multifighting'])
    if r['cost_source'] == 'zero-filled':
        # Unstored cost field, zero-filled by the native getter; named only on rows a player can use.
        if i in ZERO_FILLED_USABLE and i != 1025:
            parts.append('IS 0 (unstored, zero-filled; [evidence](ABILITY-ZERO-FILLED-COSTS.md))')
    elif r['cost_source'] != 'fallback':
        parts.append(f"IS {r['cost']} ({r['cost_source']})")
    if r['cooldown']:
        cd = r['cooldown']
        parts.append(f"reuse {cd['Seconds']:g}s" + (f" / group {cd['Group']} {cd['GroupSeconds']:g}s" if cd['Group'] else ''))
    starter_viral_bases = {53: 12, 57: 8, 58: 11, 59: 17, 60: 7}
    if i in starter_viral_bases and not r['damage']:
        parts.append(f'shipped fixed viral base {starter_viral_bases[i]}; live selected enemy required before cast or reuse; normal viral hit/deflect contest, caster influence scaling and typed resistance; stock base and influenced hits observed')
        if i == 60:
            parts.append('same typed damage path for each legal splash recipient')
    elif i == 105 and not r['damage']:
        parts.append('stored fixed ballistic base 8 for a live Rifles interlock opponent, with ordinary damage influence and ballistic resistance (stock 8 neutral, 6 resisted)')
    elif i == 176 and not r['damage']:
        parts.append('stored fixed ballistic base 17 with incomplete legacy endpoints; stock interlock landed 18; wider damage and admission unresolved')
    elif i in (247, 248) and not r['damage']:
        base = {247: 25, 248: 15}[i]
        parts.append(f'stored fixed ballistic base {base} when legacy endpoints are incomplete; current stock scaling unresolved')
    elif r['damage']:
        parts.append(f"captured hit {r['damage']['min']}..{r['damage']['max']}")
    elif i == 504:
        parts.append('stored fixed ballistic base 22 with incomplete legacy endpoints; armor piercing and complete damage parity unresolved')
    elif i in (36, 514):
        base = 4 if i == 36 else 6
        parts.append(f'stored fixed viral {base} base with incomplete legacy endpoints; 16 m live hostile selection before cost and 2 m target-centred splash verified in stock client; retail viral scaling unresolved')
    elif i in (197, 198) and not r['damage']:
        base = {197: 16, 198: 7}[i]
        parts.append(f'stored fixed physical base {base} before ordinary influence and resistance')
        if i == 197:
            parts.append('requires Dazed on the live interlock opponent before charging')
    elif i == 253:
        parts.append('stored fixed ballistic base 6 before influence and resistance; IWRf weapon and live hostile selection at rest; original spawn, sight and range checked after the cast; captured 14-point NeutralDOT retained; ranked retail direct hit and DOT scaling unresolved')
    elif i in (254, 255):
        base = {254: 18, 255: 16}[i]
        parts.append(f'stored fixed ballistic base {base} before influence and resistance; requires a live hostile selection at rest; retail scaling unresolved')
    elif i == 130:
        parts.append('fixed ballistic base 9; the loaded single-handgun ability requires Handguns and a live opposing selection within 20m at rest; 2s cast rechecks weapon, style, combat and target on landing; stock reasons 13/15/34, no-target notice and direct damage 9')
    elif i == 134:
        parts.append('stored fixed thrown base 13 before typed influence and resistance; stock Spy interlock landed 14; wider damage and targeting unresolved')
    elif i == 152:
        parts.append('stored fixed thrown base 28 plus the stealth-started +75 opener bonus before influence and typed resistance; stock rear opener 158 neutral / 130 under +75 Thrown at level 50')
    elif i == 145:
        parts.append('stored fixed physical base 7 before typed influence and resistance; current live interlock opponent only; retail scaling unresolved')
    elif i == 605:
        parts.append('stored fixed physical base 17 before typed influence and resistance; stock Coder interlock landed 19; wider targeting and outcome variants unresolved')
    elif i == 33:
        parts.append('stored fixed viral base 22 with incomplete legacy endpoints; 16 m live enemy selection before cost verified in stock client; full retail scaling unresolved')
    elif i == 279:
        parts.append('stored function-3 thrown base 21 + trunc(level x 0.466667) (30 at 20, 44 at 50) with live enemy selection required; stock level-20 37, level-25 40 and level-50 67 neutral / 55 under +75 Thrown; historical magnitude and conditional ordering unresolved')
    elif i == 280:
        parts.append('stored fixed thrown base 1 with live enemy selection required; stock 1 neutral / 0 under +75 Thrown; Rooted 15.75s with Wicked Aim survives its own hit and the next landed damage (279) removes it with its 519 sibling')
    elif i == 1135:
        parts.append('stored fixed thrown base 30 before typed influence and resistance; stock landed 46 at +54% influence; wider damage scaling unresolved')
    elif i == 504:
        parts.append('stored fixed ballistic base 22 with incomplete legacy endpoints; stock landed 23 after fixture-assisted Concealment; armor piercing unresolved')
    elif i == 598:
        parts.append('stored fixed viral base 64 and selected hostile cast; stock applied 87 neutral and 71 under +75 Viral Resistance')
    elif i == 694:
        parts.append('Static Field pulse: caster-centred 6 m hostile selector; each eligible recipient rolls the stored viral test before one-point damage and typed resistance')
    elif i == 454:
        parts.append('current player path uses the stored fixed ballistic damage; NPC capture path is separate')
    elif i in LANE_THROWN_DAMAGE:
        parts.append(LANE_THROWN_DAMAGE[i])
    elif i == 505:
        parts.append('stored fixed ballistic base 47 (legacy CSV endpoints 4..0) before influence and typed resistance; stock 52 neutral / 47 under +20 Ballistic, rank-50 57/57/54; the archived July 2009 PvP hit (1660 landed, 182 absorbed) fits the shipped reduction curve at 50 vs 50, but its 1842 pre-mitigation magnitude comes from the server-only GetFullAbilityDamage inputs, so the absolute scale is a server choice; [evidence](ABILITY-SNIPER-SHOT.md)')
    elif i == 153:
        parts.append('stored fixed thrown base 52 (plus the stealth-started bonus) before typed influence and resistance; stock rear opener 311 neutral, 255 under +75 Thrown; wider damage scaling unresolved')
    elif i == 287:
        parts.append('stored function-3 thrown base 17..120 (120 at 50) plus the stealth-started +300 opener bonus before influence and typed resistance; stock rear opener 646 neutral at level 50; historical magnitude unresolved')
    elif i == 295:
        parts.append('stored function-4 thrown base 8..10 (levels 22..50) on a won exchange against the live interlock opponent, before influence and typed resistance; stock 13 neutral / 10 under +75 Thrown at level 50; the stock client announces an escape attempt and plays an ordinary Spy Style exchange; historical magnitude unresolved')
    elif i == 386:
        parts.append('stored fixed thrown base 92 plus the stealth-started +900 opener bonus before influence and typed resistance; stock 1527 neutral / 1256 under +75 Thrown at level 50; historical magnitude unresolved')
    elif i == 1131:
        parts.append('stored function-3 thrown base 24..154 before typed influence and resistance; stock rank-50 throw 237 before and 195 after +75 Thrown; wider damage scaling unresolved')
    elif i == 348:
        parts.append('stored function-3 thrown base 35..191 before typed influence and resistance; stock rank-50 throw 292 before and 240 after +75 Thrown; wider damage scaling unresolved')
    elif i == 453:
        parts.append('fixed ballistic base 6 on a won rifle withdrawal; stock 7 neutral and 6 armored; original +11 tactical input unresolved')
    elif r['direct_damage'] and not r.get('health_callback') and i not in PETS:
        starter_base = {126: 'ballistic 11', 138: 'physical 36', 139: 'physical 12'}.get(i)
        if starter_base is not None:
            parts.append(f'stored fixed {starter_base} base on a landed interlock move with incomplete legacy endpoints; complete damage parity unresolved')
        else:
            parts.append('generic hit 50..80 / CSV value; scaling unresolved')
    if r['dot']:
        parts.append(('captured payload 264 / stored interval 2.5s' if i == 141 else
                      'captured' if not r.get('catalog_debuff') else 'stored total/interval') + ' DOT executor'
                     if r['timed'] and any(m['proc'] == 'Dot' for m in r['timed']) else 'DOT missing')
    if r.get('resurrection'):
        motion = 'Revive RSI 375' if i == 438 else str(i)
        parts.append('dead friendly player + native approval; ' + ('1 HP / 1 IS' if i == 325 else 'full HP / IS')
                     + f'; Action_Resurrect 63 with {motion} motion context')
    if r.get('registered_grants'):
        parts.append('stored zero-valued 620→1108 live grant registration/load after avatar readiness; stock Actions visibility pending'
                     if i == 620 else 'stored zero-valued 155→1113 live grant after avatar readiness; stock Actions visibility pending'
                     if i == 155 else 'stored zero-valued 483→1080 live grant registration/load after avatar readiness; stock Actions visibility pending'
                     if i == 483 else 'captured zero-valued loaded grant membership after live-avatar readiness; idempotent removal/reload; [evidence](LOADED-GRANT-MEMBERSHIP.md)')
    if r.get('conditional_thrown_damage'):
        parts.append('Off Balance only: one stored on-use thrown initializer, value45/24 at50 before existing influence/resistance; base/whole native ordering unresolved; [evidence](ABILITY-CONDITIONAL-THROW.md)')
    if i == 120:
        parts.append('stored function-2 grant level feeds Disguise duration; native Actions registration pending')
    if i == 280:
        parts.append('stored sibling -100 callback protects first health change; later damage breaks the root and clears its parent')
    if r.get('conditional_powerless'):
        parts.append('landed initialization checks current Staggered once; stored6s Powerless through existing state policy, no new immunity timer; [evidence](ABILITY-CONDITIONAL-POWERLESS.md)')
    if r.get('conditional_stun'):
        parts.append('Dazed checked at .01s marker term; script stun/immunity ' + ('4s' if i == 347 else '8s') + '; preserves sibling effects; [source](CONDITIONAL-STUN.md)')
    if i == 429 and any(m['proc'] == 'Terminal' for m in r['timed'] or []):
        parts.append('10% landed proc expires after 0.1s; ApplyStunWithTimer gives 4s Stun and separate 4s immunity')
    elif any(m.get('StatModTermFunc') == 'ApplyStunWithTimer' for m in mods(i)) and any(m['proc'] == 'Terminal' for m in r['timed'] or []):
        marker = next(m for m in r['timed'] if m['proc'] == 'Terminal')
        seconds = f"{marker['seconds']:g}".lstrip('0')
        parts.append(f'landed proc {seconds}s marker calls ApplyStunWithTimer; 4s Stun and separate 4s immunity')
    if i in (268, 406):
        parts.append('caster-centred hostile area via shipped selector 4 at cast completion')
    if i in (38, 47, 97):
        parts.append('stock level-19 caster-centred radius gains 10% from active Pathogenist Upgrade 1085')
    if i in (126, 130, 176):
        parts.append('stock blocked sight denies the selected shot before cast, IS cost or reuse')
    if i in (126, 130):
        parts.append('stock timed shots fizzle if the original target leaves sight before landing')
    if i in (176, 254):
        parts.append('chance-root publishes movement scale -1 while held and restores the surviving speed effects on removal; stock-client movement observation remains open')
    if i in (86, 130):
        if r.get('movement_debuff_scale'):
            parts.append('signed stat 115 projects to stock run speed and the remaining scale returns at expiry')
        else:
            parts.append('PR775 stock run found base run speed unchanged with the three -50 movement records active')
    if i in (22, 27, 28):
        parts.append('stock summons keep the open street stand or use a verified stand on the same room floor')
    if i in (22, 27, 28, 29, 602):
        parts.append('requires loaded memory from admission through cast completion; an Archive fizzle keeps the prior summon')
    if i in (33, 36, 53, 57, 58, 59, 60, 514):
        parts.append('cast completion rechecks the original target spawn and range before damage or splash')
    if i in (21, 33, 36, 514):
        parts.append('checks loaded membership before charging and before applying the cast')
    if i in (53, 57, 58, 59, 60):
        parts.append('checks loaded membership before charging and applying the timed attack')
    if i in (40, 86):
        parts.append('cast completion requires the original hostile spawn in range before applying its timed effect')
    if i in (40, 66, 86):
        parts.append('checks loaded membership before charging and landing; landed effects and reuse survive unload')
    if i == 66:
        parts.append('requires a selected hostile within 16 m at admission and again at landing')
    if i in (40, 86, 130):
        parts.append('the active Force Combat penalty lowers the current engagement score until expiry')
    if i in (43, 48, 69):
        parts.append('cast completion rechecks the original hostile spawn and range before debuff or damage over time')
        parts.append('checks loaded membership at admission and preserves the duration of landed effects on unload')
    if r.get('sharpshooter'):
        parts.append(r['sharpshooter'])
    if r.get('health_callback'):
        parts.append(r['health_callback'])
    if r['healing'] and not r.get('health_callback'):
        if i in PET_REPAIRS:
            parts.append('heals own simulacrum: stored base; caster healing influence; player cast refused')
        elif not r.get('player_healing'):
            parts.append('pet/special healing target executor missing; player cast refused')
        else:
            amount = '10% target max HP' if i == 967 else 'stored base ' + '+'.join(str(v) if v is not None else '?' for v in r.get('heal_base', [])) + '; caster healing influence'
            heal = 'self-only heal' if i == 55 else 'target/team heal'
            parts.append(heal + (' over time' if any(m.get('StatModUpdateFunc') == 'HOT' for m in mods(i)) else '') + '; ' + amount)
    passive = [m for m in r.get('passives', []) if m['level50'] is not None]
    if passive:
        parts.append('loaded passive totals + records (@50: ' + ', '.join(f"{name(m['stat'])} {m['level50']:+d} [{m['consumer']}]" for m in passive) + ')')
    if i in PASSIVE_LIMITS:
        parts.append(PASSIVE_LIMITS[i])
    if r['buff_source'] != 'none':
        if r.get('tactical_toggle'):
            parts.append('script tactical toggle; precise/energized combat attack and damage multipliers; mutual refusal')
        elif i == 49:
            entry_consumer = any(m['stat'] == 520 and m['consumer'] != 'total only' for m in (r.get('buff_stats') or []))
            parts.append('Gaussian Blur kBlur0x40 self/watchers/late views; ' + ('OURS direct520+25 raises deterministic new PvP entry resistance only under current217; no retail contest/shield HP' if entry_consumer else 'stored Combat Evasion+25 has no engagement consumer'))
        elif r['buff_source'] in ('stored character level', 'stored learned level'):
            consumers = sorted({m['consumer'] for m in r['buff_stats'] if m['consumer'] != 'total only'})
            parts.append('buff records + ' + ('learned-level' if r['buff_source'] == 'stored learned level' else 'caster-level') + ' stat snapshot; ' + (', '.join(consumers) if consumers else 'numeric totals only; gameplay consumer missing'))
        else:
            parts.append(f"buff records + selected combat/vital stats ({r['buff_source']})")
    if r.get('buff_drain'):
        parts.append(f"IS drain {r['buff_drain']['amount']}/{r['buff_drain']['interval']:g}s; shortfall deactivates")
    if r.get('buff_term'):
        if r['buff_term']['refund_is']:
            parts.append(f"term refunds {r['buff_term']['refund_is']} IS to recipient")
        if r['buff_term']['heal']:
            parts.append(f"armor bit0x100; term heals {r['buff_term']['heal']} (death cleanup guarded)")
    if r['timed']:
        states = [f"{name(m['state'])} {m['seconds']:g}s" + (f" / break {m['breaks']}" if m['breaks'] != 'None' else '') for m in r['timed'] if m['state']]
        if states:
            parts.append(', '.join(states))
        if any(m['stat'] for m in r['timed']):
            parts.append(('stored' if r.get('catalog_debuff') else 'captured') + ' debuff records; accuracy/defence/resistance, IS cost, regen and max vitals consumed; other stats client-side/record only')
    if r.get('proxy_technician'):
        parts.append(r['proxy_technician'])
    if mobius := r.get('mobius'):
        parts.append(f"script {mobius['chance']}% / {mobius['seconds']:g}s: incoming weapon free fire and new forced interlock gates; branch healing FX; susceptibility and positive native proof unresolved; [evidence](ABILITY-MOBIUS-FREE-ATTACK.md)")
    if r.get('aura') and not r.get('proxy_technician') and i not in (609, 619):
        a = r['aura']
        recipients = 'friendly team players' if a.get('friendly') else 'hostile NPC/PvP targets'
        if i == 945:
            recipients = 'hostile PvP players'
        parts.append(f"toggled aura: IS drain {a['drain']}/{a['interval']:g}s, pulses {a['effect']} on {recipients} in its effect radius")
        if i in (42, 61, 89, 378, 380, 485):
            parts.append('source world/life/transport gates cancel old pulse work; active recipients retain their own expiry; [evidence](ABILITY-HACKER-CALLBACKS.md)')
        if i in (378, 380):
            parts.append('admitted recipient receives 0.2s Deflect FX callback and linked on/off record')
        if i in (378, 485):
            parts.append('captured parent modifier tuples and native 80 bb cancellation')
        if i == 378:
            parts.append('captured own 10s reuse starts on activation')
    if r.get('sweep'):
        parts.append('instant25% cleanse of debuff parents (UDB0, not exempt)' if i == 868 else 'pulse sweep removes cleansable debuff parents (UDB0, not exempt)')
    if r.get('buff_buffer'):
        parts.append('native script buffer reservation min(Value,free); capacity native 4level+stat162 (getBuffBufferMax 625c67e0); refuses new upgrades until removal/expiry')
    if r.get('instant_hostile'):
        parts.append('Trojan Horse pulse: hostile players lose 20 current IS, clamped at zero' if i == 946
                     else 'instant script: removable buffs (UBF0) / current IS on landing')
    if r.get('buff_dispel'):
        parts.append('buff dispel on landing: ' + ', '.join(f"{m['callback']} {m['chance'] * 100:g}% proc" for m in r['buff_dispel']) + ' (existing server RNG policy; native sequence unverified)')
    if r['grants']:
        parts.append('load/unload/startup grants ' + ','.join(map(str, r['grants'])))
    style = [m for m in r.get('style', []) if m['level50'] is not None]
    if style:
        parts.append('active-style modifiers via 3e/80 b9 (@50: ' + ', '.join(f"{name(m['stat'])} {m['level50']:+d}" for m in style) + '); ' + ('stock weapon exchanges and opening transitions with a matching equipped gun' if r.get('weapon_style_exchange') else 'style interlock exchanges'))
    if i == 130:
        parts.append('direct cast with separate run, Sneak and Invisibility movement channels; at-rest ranged free-attack contest (524 vs 1010) with hit and deflection')
    elif i == 501:
        parts.append('loaded dual-handgun Pistol Whip queues only against the original Dazed interlock opponent; stock move 287')
    elif i == 502:
        parts.append('4s dual-handgun cast queues only on the original fight; stock 9532 at 140 units, 9525 fallback; separate at-rest cast lands directly')
    elif i == 454:
        parts.append('loaded Rifles opener at rest; fixed ballistic base 61, 2s cast bound to the original hostile, and stock 73 neutral / 69 armored; at-rest ranged free-attack contest (524 vs 1010) with hit and deflection; no player-cast retail magnitude archived')
    elif i == 453:
        parts.append('requires active Rifles and the original live interlock opponent; move 11356 withdraws and restores movement on a win; loss or tie keeps interlock')
    elif r.get('special_move_style'):
        parts.append(f"special move: needs {name(r['special_move_style'])} (auto-switch when loaded)")
    if r.get('sneak_bonus'):
        parts.append(f"stealth-started opener +{r['sneak_bonus']} scripted bonus (trigger/addition policy; COMBAT-DEPTH.md)")
    if i in AT_REST_MOTIONS:
        parts.append(f'at rest: targeted free-attack motion {AT_REST_MOTIONS[i]}; interlocked casts keep the round presentation; [evidence](https://github.com/kylebrussell/mxo-hd/pull/1200)')
    if i in SNEAK_OPENER_ROUNDS:
        parts.append(f'at rest: one Close Combat exchange naming ILDB {SNEAK_OPENER_ROUNDS[i]} through the combat view object, no fight entered, fighters\' pose restored after; [evidence](https://github.com/kylebrussell/mxo-hd/pull/1194)')
    elif r.get('special_animation') and i not in (453, 454, 501, 502):
        source = 'canonical ability symbol in stock ILDB rule' if r.get('special_animation_rule') else 'name mapping policy'
        parts.append(f"named ILDB special choreography {r['special_animation']} ({source})")
    if r.get('stealth_shield'):
        parts.append(r['stealth_shield'])
    if r.get('special'):
        parts.append(r['special'])
    if i == 11:
        parts.append('flag-1 Hyper-Jump takes 20 IS on accepted start; ordinary jumps and cancel preserve IS; stock rank 10/11 forward range, short aim and 31.76 m distance-timed aim landing verified; stock keeps 20 IS with Efficiency 117 +15; full-peak C4 returns from an estimated airborne origin with its original deadline and no additional debit')
    if not r.get('stealth') and ('Sneak' in abilities[i]['name'] or 'Conceal' in abilities[i]['name']):
        parts.append('stealth detection/AI incomplete')
    if i in PETS:
        parts.append(PETS[i])
    if i in (19, 25):
        parts.append('loaded membership required at admission and pet effect landing')
    if i == 173:
        parts.append('stock level-19 +24 on the chosen allies feeds melee, ballistic and thrown special attack inputs')
    if i in (46, 68, 173):
        parts.append('requires clear sight to the selected ally before charging and at cast completion')
        parts.append('requires loaded membership at admission and completion')
    if i == 113:
        parts.append('stock equal-level shield damage 35 to 36 when 1048 +3 is loaded')
    if i in (22, 27, 28):
        parts.append('stock Simulacra Attack and Stay verified for this summon')
    if i == 27:
        parts.append('stock Attack carries the selected view and spawn; Stay ends attacks')
    if i in (20, 30, 603):
        parts.append('requires continuous loaded membership through the pet support cast')
    if i in (20, 603):
        parts.append('unloading preserves the lifetime of the landed pet buff')
    if i == 504:
        parts.append('requires active Concealment; stock range and sight refusals retain it, and an admitted cast consumes it at start and hits for 23 after six seconds')
    if i in (503, 1137):
        parts.append('unloading the parent clears the active Concealment grant, with separate Sneak preserved')
    if i == 1137:
        parts.append('Archive unload cancels a pending cast and republishes the normal owner stealth-off state and stance')
        parts.append('two-second cast in Rifles at rest, refuses a watching hostile; sets Concealed, Stealthed and learned-rank Stealth; stops the active aura and uses pose 1a until release to standing')
    if i == 21:
        parts.append('requires a live enemy selection before charging the cast')
    return '; '.join(parts) or 'presentation only; no effect executor'


def status(i):
    if i in RETIRED_ACCESS:
        return 'inaccessible'
    if i in DATA_MINING:
        return DATA_MINING[i][1]
    if i in METADATA_ONLY:
        return 'partial'
    r = coverage[i]
    if i == 52 and r.get('utility'):
        return 'partial'
    if i in PETS or r.get('proxy_technician') or r.get('sharpshooter') or r.get('multifighting'):
        return 'partial'
    # Conservative: metadata, a raw constant or a packet helper alone is not retail gameplay parity.
    if i == 49 and not any(m['stat'] == 520 and m['consumer'] != 'total only' for m in (r.get('buff_stats') or [])):
        return 'cosmetic'
    if (i == 1149 and not any(m['consumer'] != 'total only' for m in (r.get('buff_stats') or []))) or (r['buff_source'] in ('stored character level', 'stored learned level') and not any(m['consumer'] != 'total only' for m in r['buff_stats'])):
        return 'cosmetic'
    if r.get('stealth_shield') or r.get('health_callback') or r.get('stealth') or r.get('utility') or r.get('resurrection') or r['healing'] or r['direct_damage'] or r['buff_source'] != 'none' or r['timed'] or r['grants'] or r.get('aura') or r.get('sweep') or r.get('instant_hostile') or any(m['level50'] is not None and m['consumer'] != 'total only' for m in r.get('passives', [])) or r.get('style') or r.get('special') or 'HyperJump' in abilities[i]['name']:
        return 'partial'
    if fields(i).get('Ability/IsDiscipline') or any(m.get('WhenEnabled') == 0 for m in mods(i)):
        return 'cosmetic'
    return 'missing'


def remaining_items(i, current_status, runtime_summary):
    if current_status == 'inaccessible':
        if i == 1124:
            return {'access': 'Establish a stock tool or grant that satisfies the required-tool prerequisite'}
        if i in (947, 948):
            return {'access': 'Establish an ordinary load or grant path at playable levels'}
        if i == 13:
            return {'access': 'Recover any ordinary retail unlock independent of the level 99 selected-load gate'}
        return {'access': 'Resolve the stored character level 99 prerequisite against the retail level cap'}

    if i in BLOCKED:
        return {'blocked': BLOCKED[i]}

    r, f = coverage[i], fields(i)
    modifiers = mods(i)
    targets = {goid(m.get('TargetAttribute', 0)) for m in modifiers} - {0}
    states = {goid(m.get('TargetState', 0)) for m in modifiers} - {0}
    hooks = callbacks(i)
    open_items = {}

    def labels(ids):
        return ', '.join(name(key) for key in sorted(ids))

    if current_status == 'missing':
        open_items['executor'] = ('Identify Disrupt Connection’s stock tool or caster and recover its effect'
                                  if i == 1124 else 'Recover and execute the intended native action')
    if r['direct_damage'] or r['dot']:
        open_items['damage'] = 'Verify sourced damage scaling and target resistance in combat'
    if r['healing']:
        open_items['healing'] = 'Verify the exact healing total for a known caster and target'
    periodic = sorted({m.get('StatModUpdateFunc') for m in modifiers
                       if str(m.get('StatModUpdateFunc')).endswith(('DOT', 'HOT'))})
    if periodic or r['dot']:
        open_items['periodic'] = f"Verify tick interval, count and total for {', '.join(periodic) or 'the stored DOT'}"
    if r.get('resurrection'):
        open_items['resurrection'] = 'Verify consent, restored vitals and this ability’s resurrection motion'
    terminal_stun = any(m.get('StatModTermFunc') == 'ApplyStunWithTimer' for m in modifiers) and any(
        m['proc'] == 'Terminal' for m in r['timed'] or [])
    if states or r.get('conditional_stun') or r.get('conditional_powerless') or terminal_stun:
        open_items['controls'] = ('Verify duration, breaks, immunity and presentation for ' +
                                  (labels(states) if states else 'Stun' if terminal_stun else 'the conditional control'))
    if f.get('Ability/RadiusOfEffect') or f.get('Ability/AngleOfEffect'):
        radius = f.get('Ability/RadiusOfEffect', 'native default')
        angle = f.get('Ability/AngleOfEffect', 'native default')
        open_items['area'] = f'Verify target shape and admission with stored radius {radius} and angle {angle}'
    if f.get('Ability/TestFunction') or f.get('Ability/HasDeflectionInterlockMove') or r['direct_damage']:
        open_items['targeting'] = 'Verify applicable line of sight, cast target, hit and deflection rules'
    # Health and the periodic payload carrier are executable effects, not stats with a separate base/link.
    stats = targets - {108, 1157}
    if stats:
        open_items['stats'] = 'Verify base, links or runtime consumption for ' + labels(stats)
    consumers = [m for key in ('passives', 'buff_stats', 'style') for m in (r.get(key) or [])]
    unused = {m['stat'] for m in consumers if m['consumer'] == 'total only'}
    if unused:
        open_items['consumer'] = 'Wire or verify the gameplay consumer for ' + labels(unused)
    if r.get('stealth') or targets.intersection({204, 209, 646}) or f.get('Ability/DetectionDifficultyChange'):
        open_items['stealth-detection'] = 'Verify the stored visibility or detection contest and reveal rules'
    if r.get('aura'):
        open_items['aura'] = 'Verify aura membership, pulse, drain and cancellation'
        if i in (42, 61, 89, 378, 380, 485):
            open_items['aura'] = 'Verify native toggle and pulse records, same-child overlap between different casters, and recipient expiry'
    if i == 967 or any(m.get('ProcTriggerChance') not in (None, 0, 1) for m in modifiers):
        open_items['proc'] = ('Verify the 1% chance of 10s immunity' if i == 967 else
                             'Verify stored proc probability, eligibility and resulting effect')
    if r.get('weapon_style_exchange'):
        open_items['choreography'] = 'Verify equipped-weapon exchanges and opening transitions in the stock client'
    elif r.get('special_animation_rule'):
        open_items['choreography'] = f"Verify native playback of ILDB move {r['special_animation']} and recover any other cast and outcome variants"
    elif r.get('special_move_style') or r.get('special_animation'):
        open_items['choreography'] = 'Verify style-specific special-move exchange and presentation'
    if i in PETS or r.get('proxy_technician'):
        open_items['pets'] = 'Verify the sourced owner, target, lifecycle or combat effect'
    if hooks:
        open_items['script'] = 'Verify callback coverage for ' + ', '.join(hooks)
    if 'OURS' in runtime_summary or 'unresolved' in runtime_summary:
        open_items['source-parity'] = 'Resolve the inferred or unresolved behavior identified in the server column'
    if i == 505:
        open_items['source-parity'] = ('Server-only: retail Sniper Shot landed 1842 before mitigation where the stored base gives about 55, and '
                                       'GetFullAbilityDamage is called only by the unshipped server, and no archived hit records its weapon, bonus, influence and tactic inputs')
    if i == 1025:
        open_items['source-parity'] = ('Server-only: NPC owners of grant 1026, the MISSIONREWARDS_EMCP reward-table contents and the '
                                       'EMPDevice 43046 use contract are not shipped, and no capture uses the device')
    if i == 52 and r.get('utility'):
        open_items['source-parity'] = ('Server choice, no retail measurement: the Hack bar duration clamp(10 − 643 × 0.75 ÷ 10, 2, 20) s and its '
                                       'move/combat/object cancel rules, while the 80 ac start and 80 ad cancel are client-settled ([evidence](COMPUTER-HACK-ACTIVATION.md))')
    if i == 86:
        open_items['source-parity'] = 'Verify that the signed movement adjustment slows the stock recipient and restores its prior speed on expiry'
    if i == 485:
        open_items['source-parity'] = 'Verify the captured parent shortfall, own reuse and exclusive-off order'
    if i == 693:
        open_items['source-parity'] = 'Reconcile the archived +37 Melee and +99 Viral Defense records with the authored caster-level values'
    if i == 696:
        open_items['source-parity'] = 'Reconcile the archived +37 Ballistic and +39 Melee Damage records with the equal caster-level snapshots'
    if i == 872:
        open_items['source-parity'] = 'Verify whether stock retail suppresses the zero-amount restore chat when IS is already capped'
    if not open_items and current_status == 'cosmetic':
        open_items['consumer'] = 'Identify the gameplay effect or establish the discipline is metadata only'
    open_items['behavior-tests'] = 'Account for every listed shipped behavior with executable coverage and a test'
    return open_items


seeds = {i for i in abilities if fields(i).get('Ability/AbilityClass', 0) == 0 and
         (fields(i).get('Ability/InventoryMemCost', 0) > 0 or fields(i).get('Ability/IsDiscipline')) and not abilities[i]['name'].startswith('NPC')}
player = set(seeds)
while True:
    grants = {goid(m.get('TargetAbilityGrant', 0)) for i in player for m in mods(i)} - {0}
    new = grants.intersection(abilities) - player
    if not new:
        break
    player.update(new)
evidence = Evidence.load(ROOT / 'research/abilities/evidence', player)
rows = []
for i in sorted(player):
    access = 'memory' if fields(i).get('Ability/InventoryMemCost', 0) > 0 else 'discipline' if i in seeds else 'grant'
    if any(i in coverage[p]['grants'] for p in player if p != i):
        access += ', grant'
    if i == 872:
        access = 'internal, level-99 parent only'
    current_status, runtime_summary = status(i), server(i)
    remaining = remaining_items(i, current_status, runtime_summary)
    final_status, remaining = evidence.evaluate(i, current_status, remaining)
    rows.append([str(i), name(i), access, role(i), tree(i), expected(i), runtime_summary, final_status,
                 '; '.join(f'{key}: {detail}' for key, detail in remaining.items())])
counts = collections.Counter(row[7] for row in rows)
progress = summarize(rows, baseline)
header = f'''# Player ability parity audit

This is a conservative audit of the shipped 7.6005 templates against the executable server on this branch. **No ability is declared retail-complete merely because it sends an animation or a modifier record.** Counts: {len(player)} player-loadable candidates and their granted abilities ({len(seeds)} memory/discipline candidates, {len(player - seeds)} additional grants); {', '.join(f'{v} {k}' for k, v in sorted(counts.items()))}.

## Inventory and evidence

`data/abilityIDs.csv` contains 9,972 data rows, including unnamed engine IDs and repeated aliases at +4096/+8192. Its named rows resolve to **1,404 canonical shipped templates**. `data/ability_catalog.json` retains those templates, their component names, stored attributes and original stored AbilityID (171 differ from the template index). It omits absent engine defaults rather than inventing zeroes. GOB SHA-256: `{catalog['gob_sha256']}`.

The main table includes every non-NPC class-0 template with a positive inventory memory cost or a discipline flag, plus the transitive closure of its grants. This intentionally retains legacy, GM and ambiguous discipline candidates; it does not claim the retail UI exposed all of them. Access is tagged below. The canonical appendix accounts for every remaining template, including NPC, item, state and stat records. CSV aliases normalize to the canonical ID for execution. Friendly names come from the community name table; GOIDs, not suggestive prerequisite component names, determine dependency links.

Tree is the stored discipline parent, or the nearest prerequisite discipline where none is stored. Archetype follows prerequisite GOIDs, with category fallback. A shared ability can be usable by several builds. Each modifier's raw stored numbers are **inputs to native value/duration functions**, not asserted final retail damage or healing. Actual captured values take precedence in the server.

Read alongside [`abilities.py`](../research/client-scripts/abilities.py), [`tempmods.py`](../research/client-scripts/tempmods.py), [`combat.py`](../research/client-scripts/combat.py), [`combat_calculations.py`](../research/client-scripts/combat_calculations.py) and the linked `ability/` callbacks. `augments.py` and `ability/soldier/old_sm_*` are legacy code not imported by `abilities.GetImportObjects`; they are not silently treated as the active rules. `discovery`, `abilitylib`, `combatlib`, constants and console-variable defaults remain native dependencies. Callback links identify the decompiled definitions, not proof that the server implements them.

## Status meanings and shared gaps

- **done**: every identified behavior executes and has test evidence, the family has a native-verified representative, and the remaining column is empty.
- **partial**: some real effects execute; a listed behavior, scaling, target rule, condition or native presentation remains incomplete.
- **missing**: intended effect lacks an executor; an animation, cost or generic damage fallback does not count.
- **inaccessible**: a shipped load or use prerequisite (character level 99, or a required tool no shipped item satisfies) keeps the template from retail players; with an empty remaining column this is the recorded parity answer ([evidence](ABILITY-RETIRED-ACCESS.md)); no effect parity is claimed.
- **cosmetic**: discipline/passive loads or displays, but its native passive/stat behavior is not fully applied.

The new catalog fallback supplies explicit costs, cast times, recast/family timers and timed controls, preserving retail overrides. Insufficient IS and incapacitated/powerless casts are rejected. Root blocks movement and jumps; stun/mez blocks actions; powerless blocks abilities; disarm blocks weapon fire; enrage blocks withdrawal. Pacify and scripted roots break as their health callbacks specify. A negative chance-root proc protects its first health change (including healing), then flips positive for later damage checks, as in the script. A control state cannot stack through its immunity timer.

Hacker area damage and controls reach visible NPCs on the same floor. DOTs on secondary targets keep ticking without replacing the current fight; kills share death claiming, XP, mission and loot handling. The merged PvP paths also use action gates, combat-stat bonuses and health-triggered control breaks. LOS, full hit/deflection tests, cone shapes, multi-NPC combat AI, resistance-derived ability damage and some PvP target rules remain incomplete.

Loaded passives now evaluate the deterministic native value functions: learned ability level (2), character level (3), and fixed ranges. Scale uses the stored binary32 value, x87 multiplication/truncation, min offset and positive max cap. Owned loadouts, upgrades, new-world entry and Death Effect updates rebuild totals and retail-style `80 bc 45 00` records; obsolete unconditional Hyper-Jump/Write Code records are removed. Shared grants contribute once. Vitals, regeneration, combat accuracy/defence/resistance bonuses, damage influence, control durations and crafting use these totals. Control duration bonuses follow the stored class-4 state links (stun, root, pacify, blind, powerless, confuse) and keep fractional seconds. Immunity timers and break rules retain their separate definitions. Percent bonuses apply to the server's existing base formulas; those bases, character-attribute links, several stat families, complete stealth/detection attributes, complete target Determination/attribute bases and special callbacks are still incomplete. UDB0 on-use debuffs now use target stat575 for script duration mitigation; self effects and immunity timers are excluded (COMBAT-DEPTH.md). Stealth state/visibility/detection now has an executor; see [STEALTH.md](STEALTH.md) for sourced behavior and choices. A passive record is not proof that every consuming system is implemented. See [native modifier evidence and remaining limits](ABILITY-MODIFIERS.md).

Friendly direct/group heals and HOTs use each shipped template's deterministic base and the caster's healing influence, replacing the target-quarter-max-health placeholder. HOT uses its stored total and the script tick formula. Simulacra repairs heal only the caster's own simulacrum; player targets are refused. Mobius Code retains its explicit 10% target-max heal; its 1% immunity proc is still missing. These are sourced base values, with native influence multiplication/truncation; exact final retail amounts still require native comparison with a known caster build and complete attribute contributions. Fixed stored self/friendly buffs gain records/family expiry; captured values win. Deterministic numeric timed buffs using character-level function3 resolve from the caster at application, with active snapshots shared by stat/vital consumers and exact removal records. Script/aura/state/random effects and indefinite style scaling stay excluded; [scaled-buff evidence](ABILITY-SCALED-BUFFS.md) lists native comparison points. Restore RSI325, Revitalize326, Revive375 and Rejuvenate416 now use dead-friendly targets, the native81 88 consent exchange and their script-defined resource restoration. Refusal, timeout, wrong-ability replies, replies without a live offer and reconstruction are rejected; the native short reply carries no per-offer nonce. Exact script-specific resurrection motion and native dialog acceptance remain unverified; see [resurrection evidence](ABILITY-RESURRECTION.md). Coder simulacra (Remote Proxy, Logic/Patch Daemon) spawn as owned NPC_BASE_SIMULACRA views with follow/assist AI, the client's orders, death and lifetime, plus the own-simulacrum abilities and Daemon Boost; see [CODER-PETS.md](CODER-PETS.md) for what is retail evidence and what is chosen.

Combat styles (Self Defense, Aikido, Karate, Kung-Fu, Hacker/Coder/Spy Style) become active through `3e`. The active style's while-enabled modifiers join the passive totals, and its ILDB exchange set drives the interlock moves all viewers see. `CombatSpecialMove` abilities need their stored stance: a loaded style is switched to, an unloaded one refuses the move. Thrown DOTs, Berserker/Side Roll caster buffs, Taunt aggro and the Exile weapons have executors. Their inferences and gaps (RandomCombatStateChance, weakness by NPC name, unmapped special choreography) are in [COMBAT-STYLES.md](COMBAT-STYLES.md). `43` MartialArt is unreachable in 7.6005.

Concentration564 now consumes loaded modifiers for damage cast-through on explicit stored interruptible templates only; native integer-division/typed-argument evidence, absent-flag boundary and server input policy are in [ABILITY-CONCENTRATION.md](ABILITY-CONCENTRATION.md).

`AbilityEffects`, `Virii`, `TempMods` and other modules contain script-derived pure helpers for corrosion, disables and immunity, but helpers without live handler wiring remain missing/partial in this audit.

## Remaining work and status delta

```text
{progress}
```

## Per-ability table

Access `memory` means the stored memory cost is positive; `discipline` means its discipline flag is set; `grant` means reachable through a player candidate. A grant can also carry memory metadata. Values are raw unless explicitly described as captured.

| ID / ability | Access | Archetype / tree | Shipped behavior / callbacks | Server behavior | Status | Remaining |
|---|---|---|---|---|---|---|
'''
table = '\n'.join('| ' + ' | '.join([f'{r[0]} {r[1]}', r[2], f'{r[3]} / {r[4]}', r[5], r[6], r[7], r[8]]) + ' |' for r in rows)
appendix = '''\n\n## Canonical inventory outside the player table

These records are not silently dropped. Scope is the stored class or an explicit NPC name; other class-0 records require evidence that they are loadable rather than item/event/internal actions. Their full decoded fields remain in the JSON catalog.

| ID | Template | Scope / exclusion |
|---:|---|---|
'''
classes = {1: 'core attribute', 2: 'engine stat', 4: 'engine state', 5: 'personality archetype'}
for i, ability in abilities.items():
    if i not in player:
        scope = 'NPC' if ability['name'].startswith('NPC') else classes.get(fields(i).get('Ability/AbilityClass'), 'item / event / internal / unproven loadability')
        if coverage[i].get('consumable_sweep'):
            scope = 'item-triggered ability; cast/stack/shared timer/level checks; ' + ('initial + periodic' if i != 659 else 'periodic') + ' negative-condition sweep; [source and native checklist](ABILITY-CONSUMABLE-SWEEPS.md)'
        if coverage[i].get('mobius'):
            scope += '; ' + server(i)
        appendix += f"| {i} | {ability['name']} | {scope} |\n"
footer = '''
## Reproduction and checks

1. `python research/abilities/extract_catalog.py --client <read-only MxO folder>`
2. `dotnet run --project tools/AbilityAudit`
3. `python research/abilities/build_audit.py` (current Markdown in `artifacts/ability-audit`; see [audit policy](ABILITY-AUDIT.md))

The runtime inventory calls the real `AbilityCosts`, `AbilityCooldowns`, `AbilityBuffs`, `TempMods`, `AbilityTargets` and grant lookup, rather than searching comments. The [runtime inventory](../research/abilities/server_coverage.json) records the executable coverage. The generated [CSV](ABILITY-PARITY.csv) is filterable by archetype, tree and status. Ability changes have unit coverage in `AbilityParityTests.cs` and four fresh-server `ability-parity-*` scenarios for support, controls, area effects and IS denial. Native ability checks are in [ABILITY-PARITY-QA.md](ABILITY-PARITY-QA.md) and the handoff file; this ability task does not acquire the client lock. The earlier PR94 native validation is separately recorded in `PVP.md`.
'''
markdown_path=ROOT / 'docs/ABILITY-PARITY.md' if args.update_markdown_snapshot else artifact_dir / 'ABILITY-PARITY.md'
markdown=rebase_links(header + table + appendix + footer,ROOT,markdown_path.parent,
    args.source_base_url,bundled=not args.update_markdown_snapshot)
markdown_path.write_text(markdown, encoding='utf-8', newline='\r\n')
csv_path=artifact_dir / 'ABILITY-PARITY.csv' if args.output_dir else ROOT / 'docs/ABILITY-PARITY.csv'
with csv_path.open('w', newline='', encoding='utf-8') as stream:
    writer = csv.writer(stream, lineterminator='\r\n')
    writer.writerow(['id', 'ability', 'access', 'archetype', 'tree', 'shipped_behavior', 'server_behavior', 'status', 'remaining'])
    writer.writerows(rows)
if not args.update_markdown_snapshot:
    if csv_path.resolve() != (artifact_dir / 'ABILITY-PARITY.csv').resolve():
        (artifact_dir / 'ABILITY-PARITY.csv').write_text(csv_path.read_text(encoding='utf-8'),encoding='utf-8',newline='\r\n')
    (artifact_dir / 'server_coverage.json').write_text(coverage_path.read_text(encoding='utf-8'),encoding='utf-8',newline='\r\n')
print(f'{len(player)} player candidates/grants, {len(abilities) - len(player)} other templates')
print(progress)
