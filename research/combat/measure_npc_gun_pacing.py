"""Read-only measurement of how often retail NPCs fired their guns, against the gun's Tool/ReuseTimer.

An NPC shot is an action record on the NPC's own view: <view u16> <mask 01-07> <2a|2e> <action counter> 01 0c
<attack class 37-3b> <81 00 hit | 00 10 miss>. A record whose counter repeats is the same shot again and is skipped;
an interval counts only between consecutive counters less than 20 s apart. The NPC's gun is the EquippedItemID of its
NPC_BASE creation record, and its ReuseTimer comes from data/weapons.csv. The player's own shots
(02 00 03 28 <counter> 01 0c <class> ...) are measured the same way for comparison.

Usage: python -I research/combat/measure_npc_gun_pacing.py research/packet-dumps data/weapons.csv research/combat/npc-gun-pacing.json
"""
import collections
import csv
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

NPC_SHOT = re.compile(rb'(..)[\x01-\x07][\x2a\x2e](.)\x01\x0c([\x37-\x3b])(\x81\x00|\x00\x10)', re.S)
OWN_SHOT = re.compile(rb'\x02\x00\x03\x28(.)\x01\x0c([\x37-\x3b])(\x81\x00|\x00\x10)', re.S)


def load_weapons(path):
    out = {}
    for row in csv.reader(line for line in open(path) if not line.startswith('#')):
        if row[0] == 'goid' or not row[5]:
            continue
        out[int(row[0])] = (row[1], float(row[5]))
    return out


def equipped(b, p):
    """EquippedItemID of the NPC_BASE creation whose attributes start at b[p] (after cd ab), or None."""
    try:
        p, values, group = p + 1, {}, 0
        while True:
            mask = b[p]
            p += 1
            for bit in range(7):
                if mask & (1 << bit):
                    size, name = _regen.ATTRIBUTES[group * 7 + bit]
                    values[name] = b[p:p + size]
                    p += size
            group += 1
            if not mask & 0x80:
                break
        w = values.get('EquippedItemID')
        return struct.unpack('<I', w)[0] if w and len(w) == 4 else None
    except (IndexError, KeyError):
        return None


def main(root, weapons_csv, destination):
    weapons = load_weapons(weapons_csv)
    npc = collections.defaultdict(list)
    own = collections.defaultdict(list)
    for path in sorted(pathlib.Path(root).rglob('*')):
        if not path.is_file():
            continue
        try:
            packets = list(_regen.packets(path))
        except Exception:
            continue
        gun, last, own_last = {}, {}, None
        for server, line, t, b in packets:
            if not server:
                continue
            for m in _regen.CREATE.finditer(b):
                nxt = _regen.NEXTREC.search(b, m.end() + 20)
                if nxt:
                    view = struct.unpack('<H', nxt.group(1))[0]
                    if 2 < view < 0x2000:
                        gun[view] = equipped(b, m.end())
            for m in NPC_SHOT.finditer(b):
                view, counter = struct.unpack('<H', m.group(1))[0], m.group(2)[0]
                if view <= 2 or view not in gun or (view in last and last[view][1] == counter):
                    continue
                if view in last and 0 < t - last[view][0] < 20 and (counter - last[view][1]) % 256 == 1 and gun[view] in weapons:
                    npc[gun[view]].append(t - last[view][0])
                last[view] = (t, counter)
            for m in OWN_SHOT.finditer(b):
                counter = m.group(1)[0]
                if own_last and own_last[1] == counter:
                    continue
                if own_last and 0 < t - own_last[0] < 20 and (counter - own_last[1]) % 256 == 1:
                    own[m.group(2)[0]].append(t - own_last[0])
                own_last = (t, counter)
    deltas = [dt - weapons[w][1] for w, d in npc.items() for dt in d]
    by_reuse = collections.defaultdict(list)
    for w, d in npc.items():
        by_reuse[weapons[w][1]].extend(d)
    q = statistics.quantiles(deltas, n=4)
    result = {
        'npc_intervals': len(deltas),
        'npc_median_minus_reuse_s': round(statistics.median(deltas), 2),
        'npc_quartiles_minus_reuse_s': [round(q[0], 2), round(q[2], 2)],
        'npc_by_reuse_s': {str(r): {'n': len(d), 'median_s': round(statistics.median(d), 2)} for r, d in sorted(by_reuse.items())},
        'npc_by_gun': {weapons[w][0]: {'reuse_s': weapons[w][1], 'n': len(d), 'median_s': round(statistics.median(d), 2)}
                       for w, d in sorted(npc.items(), key=lambda kv: -len(kv[1])) if len(d) >= 5},
        'player_own_by_class': {f'{c:#x}': {'n': len(d), 'median_s': round(statistics.median(d), 2)} for c, d in sorted(own.items()) if len(d) >= 3},
    }
    pathlib.Path(destination).write_text(json.dumps(result, indent=1) + '\n')
    print(json.dumps(result, indent=1))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], sys.argv[3])
