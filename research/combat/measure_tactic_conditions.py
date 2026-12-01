"""Read-only measurement of how often retail's close-combat tactic conditions followed a landed hit.

Speed causes Daze (0x02), Grab Off Balance (0x04) and Power Staggered (0x08) in the NPC's ConditionStateFlags. For every
retail round record (RPC 45) whose player move was a plain hit (no special 0x100, withdrawal 0x200 or kill 0x40), this
checks whether the tactic's condition bit newly appeared on the target's view (NPC update
<view u16> 04 80 80 80 80 80 80 02 <flags u32>) before that view's next round, and how long each condition lasted.

RPC 45 layout (hds CombatInterlock.BuildRoundResult): 45 <round u16> <round+1 u16> <won> 00 <flag> <player tactic @8>
<move 16> 00 <opponent flag> <npc tactic @27> <move 16> 00 00 00 00 01 <target u32 @49> <target u32> 00000000
<result u32 @61> <combat result i32> <damage to player u16 @69> <i16> <damage to target u16 @73> <i16> <sim ms u32>.

Usage: python -I research/combat/measure_tactic_conditions.py research/packet-dumps research/combat/tactic-conditions.json
"""
import collections
import importlib.util
import json
import pathlib
import re
import statistics
import struct
import sys

HERE = pathlib.Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location('measure_npc_regen', HERE / 'measure_npc_regen.py')
_regen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_regen)

R45 = re.compile(rb'\x45(..)(..)([\x00\x01])\x00([\x00-\x03])([\x00-\x03])\x01', re.S)
CONDITION = re.compile(rb'(..)\x04\x80\x80\x80\x80\x80\x80\x02(....)', re.S)
TACTIC_BIT = {0: 0x02, 1: 0x08, 2: 0x04}            # Speed -> Daze, Power -> Staggered, Grab -> Off Balance
TACTIC_NAME = {0: 'Speed', 1: 'Power', 2: 'Grab'}
BIT_NAME = {0x02: 'Daze', 0x04: 'Off Balance', 0x08: 'Staggered'}
NOT_PLAIN = 0x40 | 0x100 | 0x200


def events(path):
    out = []
    for server, line, t, data in _regen.packets(path):
        if not server:
            continue
        for m in R45.finditer(data):
            p = m.start()
            if p + 77 > len(data):
                continue
            r0, r1 = struct.unpack_from('<HH', data, p + 1)
            if r1 != r0 + 1:
                continue
            target = struct.unpack_from('<I', data, p + 49)[0] & 0xffff
            result = struct.unpack_from('<I', data, p + 61)[0]
            damage = struct.unpack_from('<H', data, p + 73)[0]
            out.append((t, line, 'round', target, data[p + 8], result, damage))
        for m in CONDITION.finditer(data):
            flags = struct.unpack('<I', m.group(2))[0]
            if not flags & 0xff000000:
                out.append((t, line, 'condition', struct.unpack('<H', m.group(1))[0], flags))
    return out


def main(root, destination):
    tally = collections.Counter()
    durations = collections.defaultdict(list)
    examples = []
    for path in sorted(pathlib.Path(root).rglob('*')):
        if not path.is_file():
            continue
        try:
            evs = events(path)
        except Exception:
            continue
        flags_of, set_at, pending = {}, {}, {}
        for ev in evs:
            if ev[2] == 'round':
                t, line, _, view, tactic, result, damage = ev
                if view in pending:
                    tally[pending.pop(view)[:2] + ('none',)] += 1
                if tactic in TACTIC_BIT and not result & NOT_PLAIN:
                    if flags_of.get(view, 0) & TACTIC_BIT[tactic]:
                        tally[(tactic, damage > 0, 'already on')] += 1
                    else:
                        pending[view] = (tactic, damage > 0, line)
            else:
                t, line, _, view, flags = ev
                old = flags_of.get(view, 0)
                flags_of[view] = flags
                for bit in BIT_NAME:
                    if flags & bit and not old & bit:
                        set_at[(view, bit)] = t
                    if old & bit and not flags & bit and (view, bit) in set_at:
                        durations[bit].append(round(t - set_at.pop((view, bit)), 1))
                if view in pending:
                    tactic, hit, round_line = pending[view]
                    if flags & TACTIC_BIT[tactic] and not old & TACTIC_BIT[tactic]:
                        tally[(tactic, hit, 'set')] += 1
                        pending.pop(view)
                        examples.append(f'{path.name} L{round_line} {TACTIC_NAME[tactic]} hit={hit} -> {flags:#x} at L{line}')
        for tactic, hit, _ in pending.values():
            tally[(tactic, hit, 'none')] += 1
    rows = {}
    for tactic, name in TACTIC_NAME.items():
        for hit in (True, False):
            s, n = tally[(tactic, hit, 'set')], tally[(tactic, hit, 'none')]
            rows[f'{name} {"hit" if hit else "miss"}'] = {'condition': s, 'rounds': s + n}
    hits = sum(v['rounds'] for k, v in rows.items() if k.endswith('hit'))
    set_after_hit = sum(v['condition'] for k, v in rows.items() if k.endswith('hit'))
    result = {
        'rounds': rows,
        'landed_hits': hits,
        'conditions_after_landed_hits': set_after_hit,
        'per_mille': round(1000 * set_after_hit / hits, 1) if hits else None,
        'durations_s': {BIT_NAME[b]: {'n': len(d), 'median': statistics.median(d), 'min': min(d), 'max': max(d)}
                        for b, d in durations.items() if d},
        'examples': examples,
    }
    pathlib.Path(destination).write_text(json.dumps(result, indent=1) + '\n')
    print(json.dumps(result, indent=1))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
