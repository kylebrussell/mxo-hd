"""Read-only fit of NPC corpse loot to the retail 81 19 loot windows (docs/NPC-LOOT.md).

Usage: python -X utf8 research/abilities/inspect_npc_loot.py

Finds every retail loot window (81 19 00 00 00 00 10 00 <info u32> 00 00 00 00 <count u16> then per item
00 00 00 <descriptor byte> <goid u32>) in research/packet-dumps, names the killed NPC from the latest NPC name
(data/npc_spawns) in the server packets before it, drops re-opened windows of the same corpse, and prints the share of
corpses holding each item family. Writes nothing.
"""
import collections
import csv
import glob
import os
import statistics
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).parent))
from inspect_retired_access import packets  # noqa: E402

WINDOW = b'\x81\x19\x00\x00\x00\x00\x10\x00'
EVENT_PREFIXES = ('Halloween', 'Event', 'ZeroOne', 'Letter', 'CarKey')


def item_names():
    names = {}
    for line in open(ROOT / 'data/gameobjects.csv', encoding='utf-8', errors='replace'):
        parts = line.strip().split(',')
        if len(parts) >= 2 and parts[1].isdigit():
            names[int(parts[1])] = parts[0]
    return names


def family(goid, names):
    name = names.get(goid, '?')
    if 7332 <= goid <= 7339:
        return 'code bit'
    if 'Pill' in name:
        return 'health pill'
    if name.startswith(EVENT_PREFIXES):
        return 'event'
    if name in ('SilverBullet', 'WoodenStake', 'HolyWater'):
        return 'exile weapon'
    if 'Frag' in name:
        return 'fragment'
    if 'clothing' in name or name.startswith(('Armor_', 'Shield_')):
        return 'clothing'
    if any(word in name for word in ('gun', 'Pistol', 'Rifle', 'Revolver', 'Shotgun')):
        return 'weapon'
    return 'tool'


def windows():
    levels = collections.defaultdict(list)
    for path in glob.glob(str(ROOT / 'data/npc_spawns/*.csv')):
        for row in csv.DictReader(open(path, encoding='utf-8'), delimiter=';'):
            if row['Level'].isdigit():
                levels[row['Name']].append(int(row['Level']))
    npcs = sorted((name for name in levels if len(name) >= 4), key=len, reverse=True)
    for folder, _, files in os.walk(ROOT / 'research/packet-dumps'):
        for file in files:
            try:
                stream = list(packets(os.path.join(folder, file)))
            except Exception:
                continue
            for index, (header, data) in enumerate(stream):
                at = data.find(WINDOW) if header.startswith('GAME') else -1
                if at < 0:
                    continue
                body = data[at:]
                info, count = struct.unpack_from('<I', body, 8)[0], struct.unpack_from('<H', body, 16)[0]
                if count > 10 or len(body) < 18 + 8 * count:
                    continue
                items = [(struct.unpack_from('<I', body, 22 + 8 * k)[0], body[21 + 8 * k]) for k in range(count)]
                npc = None
                for back in range(index - 1, max(0, index - 600), -1):
                    if stream[back][0].startswith('GAME'):
                        npc = next((n for n in npcs if n.encode('latin1') in stream[back][1]), None)
                        if npc:
                            break
                yield {'file': file, 'npc': npc, 'level': statistics.median(levels[npc]) if npc else None,
                       'info': info, 'items': items}


def main():
    names = item_names()
    corpses, previous = [], None
    for window in windows():
        same = previous and window['file'] == previous['file'] and window['npc'] == previous['npc'] and \
            set(window['items']) <= set(previous['items']) and window['info'] in (0, previous['info'])
        if not same:
            corpses.append(window)
        previous = window
    shares = collections.Counter()
    spread = collections.Counter()
    for corpse in corpses:
        families = [family(goid, names) for goid, _ in corpse['items']]
        shares.update(set(families))
        spread[sum(1 for f in families if f != 'event')] += 1
    print(f'{len(corpses)} distinct corpses')
    for name, count in shares.most_common():
        print(f'  {name:14} {count:3} {count / len(corpses):.0%}')
    print('  non-event items per corpse:', dict(sorted(spread.items())))
    tiers = collections.Counter(goid - 7331 for c in corpses for goid, _ in c['items'] if 7332 <= goid <= 7339)
    print('  code bit tiers:', dict(sorted(tiers.items())))
    for corpse in corpses:
        print(f"  {corpse['npc']} L{corpse['level']} info {corpse['info']}:",
              ', '.join(f"{names.get(g, g)}{'' if not d else f' ({d:#04x})'}" for g, d in corpse['items']))


if __name__ == '__main__':
    main()
