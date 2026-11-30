"""Read-only measurement of retail NPC health regeneration from the checked-in packet dumps.

An NPC's health travels on its view as `<view u16> 04 80 80 80 40 <health u16>` (health alone; hits use the same record,
or the `c0` form with an effect and counter). A *tick* is a rise 0.6 to 1.6 s after that view's previous health record.
NPC_BASE creation records (`01 00 0c 57 02 <spawn> cd ab <attributes>`) give the name, Level and MaxHealth, decoded
with the server's own NPC_BASE attribute layout (index 45 Level, 47 Health, 53 MaxHealth); the creation's view id is
read from the record that follows it, which leaves some views unnamed. A packet's time is its header's wall-clock
second, spread evenly over the packets logged in that second.

Ticks at three times or more the type's median rate, in a run of three or more, count as the out-of-fight rate; the
others as the in-fight rate. Writes per-type medians as JSON.

    python -I research/combat/measure_npc_regen.py research/packet-dumps research/combat/npc-regen-rates.json
"""
import collections
import json
import re
import statistics
import struct
import sys
from pathlib import Path

HEADER = re.compile(r'^(GAME|WORLD|Client)->(Client|GAME|WORLD) \[(\d\d):(\d\d):(\d\d)')
HEX = re.compile(r'^([0-9a-fA-F]{2}( [0-9a-fA-F]{2})*)\s*$')
CREATE = re.compile(rb'\x01\x00\x0c\x57\x02(.)\xcd\xab', re.S)
NEXTREC = re.compile(rb'(..)\x00\x01\x00[\x0c\x08\x01]', re.S)
HEALTH = re.compile(rb'(..)\x04\x80\x80\x80([\x40\xc0])', re.S)

# NPC_BASE creation attributes in index order: (size, name). From hds's NPC_BASE object definition.
ATTRIBUTES = [(int(s), n) for s, n in (p.split(':') for p in (
    '1:EvadeShieldHealth 32:CharacterName 4:TitleAbility 1:CombatantMode 2:JumpFlags 4:ConditionStateFlags 1:Jumping '
    '1:EffectCounter 1:UseRSIDescription 1:YawInterval 4:MasterCharacterID 4:MoreInfoID 1:StealthLevel '
    '1:StopFollowActiveTracker 1:IsDead 2:DissemblingType 4:JumpEndTime 12:HalfExtents 4:WanderRange 1:ScriptCounter '
    '4:EvadeShieldDamageScale 4:Description 4:EffectID 4:FactionID 1:DontAttack 1:NoiseLevel 18:ExclusiveLocator '
    '24:Position 4:ProneState 4:CancelAbility 1:UseCount 4:MissionKey 1:Stance 1:OrganizationID 1:IsEnemy 1:Action '
    '1:NPCRank 1:IsFriendly 1:Demeanor 4:MovementScale 1:CancelAbilityCounter 4:JumpPeakHeight 1:FollowActiveTracker '
    '1:GuardType 1:ExclusiveType 1:Level 1:GiverActiveTracker 2:Health 4:EffectCommand 24:JumpDestination 1:DebuffState '
    '1:TakerActiveTracker 15:RSIDescription 2:MaxHealth 4:CurrentState 1:IsEscortable 4:EquippedItemID 4:SpawnFX '
    '4:DuelID 1:TalkDefaultable 4:OwnerCharacterID 1:PutActiveTracker 1:RelevancyFlags 1:TalkActiveTracker '
    '1:StealthAwareness 4:CurrentStateContainer').split())]


def packets(path):
    """(server?, line, time, bytes) for every game packet; the time spreads a header second over its packets."""
    lines = path.read_text(errors='ignore').splitlines()
    raw, i, last = [], 0, None
    while i < len(lines):
        m = HEADER.match(lines[i])
        if not m:
            i += 1
            continue
        wall = int(m.group(3)) * 3600 + int(m.group(4)) * 60 + int(m.group(5))
        if last is not None and wall < last - 43200:
            wall += 86400
        last = wall
        line = i + 1
        i += 1
        if i < len(lines) and not HEX.match(lines[i]) and ('ncrypt' in lines[i] or lines[i].startswith('PSS')):
            i += 1
        data = []
        while i < len(lines) and HEX.match(lines[i]):
            data += [int(x, 16) for x in lines[i].split()]
            i += 1
        raw.append((m.group(1) != 'Client', line, wall, bytes(data)))
    per = collections.Counter(w for _, _, w, _ in raw)
    seen = collections.Counter()
    out = []
    for server, line, wall, data in raw:
        out.append((server, line, wall + seen[wall] / per[wall], data))
        seen[wall] += 1
    return out


def creation(b, p):
    """Name, Level and MaxHealth of the NPC_BASE creation whose attributes start at b[p] (after cd ab)."""
    try:
        count, p, values, group = b[p], p + 1, {}, 0
        while True:
            mask = b[p]
            p += 1
            for bit in range(7):
                if mask & (1 << bit):
                    size, name = ATTRIBUTES[group * 7 + bit]
                    values[name] = b[p:p + size]
                    p += size
            group += 1
            if not mask & 0x80:
                break
        if len(values) != count:
            return None
        get = lambda k, f: struct.unpack(f, values[k])[0] if len(values.get(k, b'')) == struct.calcsize(f) else None
        return dict(name=values.get('CharacterName', b'').split(b'\0')[0].decode('latin-1'),
                    level=get('Level', '<B'), max=get('MaxHealth', '<H'))
    except (IndexError, KeyError):
        return None


def lives(path):
    """Per (view, creation): the creation summary and its (time, health, line) records."""
    current, out = {}, []
    for server, line, t, b in packets(path):
        if not server:
            continue
        for m in CREATE.finditer(b):
            info = creation(b, m.end())
            nxt, after = NEXTREC.search(b, m.end() + 20), CREATE.search(b, m.end())
            if info and nxt and (after is None or nxt.start() < after.start()):
                view = struct.unpack('<H', nxt.group(1))[0]
                if 2 < view < 0x2000:
                    current[view] = dict(info, health=[])
                    out.append(current[view])
        for m in HEALTH.finditer(b):
            view = struct.unpack('<H', m.group(1))[0]
            if view in current and m.end() + 2 <= len(b):
                current[view]['health'].append((t, struct.unpack_from('<H', b, m.end())[0], line))
    return out


def main(root, destination):
    types = collections.defaultdict(list)
    for path in sorted(root.rglob('*')):
        if path.is_file() and ('.log' in path.name or path.suffix == '.txt') and path.stat().st_size > 20000:
            for life in lives(path):
                h = life['health']
                ticks = [(b[1] - a[1], b[0] - a[0]) for a, b in zip(h, h[1:]) if b[1] > a[1] and 0.6 <= b[0] - a[0] <= 1.6]
                if life['name'] and life['max'] and ticks and max(x[1] for x in h) <= life['max']:
                    types[life['name']].append((life['level'], life['max'], ticks))
    result = {}
    for name, found in sorted(types.items()):
        rates = [s / dt for _, _, ticks in found for s, dt in ticks]
        if len(rates) < 8:
            continue
        typical = statistics.median(rates)
        fast, slow = [], []
        for level, maximum, ticks in found:
            flags = [s / dt >= 3 * typical for s, dt in ticks]
            for i, (s, dt) in enumerate(ticks):
                if flags[i] and sum(flags[max(0, i - 2):i + 3]) >= 3:
                    fast.append((s, 100 * s / dt / maximum))
                elif not flags[i]:
                    slow.append((s, 100 * s / dt / maximum))
        med = lambda xs: round(statistics.median(xs), 3) if xs else None
        result[name] = dict(levels=sorted({f[0] for f in found if f[0] is not None}),
                            max_health=sorted({f[1] for f in found}),
                            out_of_fight=dict(ticks=len(fast), step=med([s for s, _ in fast]),
                                              percent_of_max_per_second=med([p for _, p in fast])),
                            in_fight=dict(ticks=len(slow), step=med([s for s, _ in slow]),
                                          percent_of_max_per_second=med([p for _, p in slow])))
    destination.write_text(json.dumps(result, indent=1) + '\n')
    for name, r in result.items():
        if r['out_of_fight']['ticks'] + r['in_fight']['ticks'] >= 50:
            print(f"{name:22} max {r['max_health'][:4]} out {r['out_of_fight']} in {r['in_fight']}")


if __name__ == '__main__':
    main(Path(sys.argv[1]), Path(sys.argv[2]))
