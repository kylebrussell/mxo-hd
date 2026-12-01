"""Retail Take All answers and their loot lines (docs/LOOT-ANNOUNCEMENTS.md).

Usage: python -X utf8 research/items/inspect_loot_announcements.py

For every server 81 20 (loot accepted: 81 20 0c 00 <status u32> <info u32> <count u16> then 8-byte rows) with rows in
research/packet-dumps, collects the 81 89 (0a 81 89 <receiver u32> <item u32>) and 81 8a (07 81 8a <item u32> <team u8>)
records in the same packet and the next three, up to the next 81 20, and checks that each listed row has exactly one
of them. Also tallies the row instance bytes, the 81 89 receivers and the 81 8a team bytes. Writes nothing.
"""
import collections
import os
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'research/abilities'))
from inspect_retired_access import packets  # noqa: E402

ACCEPTED = b'\x81\x20\x0c\x00'


def records(data, marker, size):
    at = data.find(marker)
    while at >= 0:
        if at + len(marker) + size <= len(data):
            yield data[at + len(marker):at + len(marker) + size]
        at = data.find(marker, at + 1)


def main():
    matched, unmatched, files = 0, [], set()
    receivers, teams, kinds = collections.Counter(), collections.Counter(), collections.Counter()
    for folder, _, names in os.walk(ROOT / 'research/packet-dumps'):
        for name in sorted(names):
            try:
                stream = [data for header, data in packets(os.path.join(folder, name)) if header.startswith('GAME')]
            except Exception:
                continue
            starts = [(i, data.find(ACCEPTED)) for i, data in enumerate(stream) if ACCEPTED in data]
            for n, (index, at) in enumerate(starts):
                data = stream[index]
                count = struct.unpack_from('<H', data, at + 12)[0]
                if count == 0 or count > 16 or len(data) < at + 14 + 8 * count:
                    continue
                rows = [(data[at + 17 + 8 * k], struct.unpack_from('<I', data, at + 18 + 8 * k)[0]) for k in range(count)]
                # The lines travel in the same packet as the 81 20 (before or after it, depending on the capture) or in
                # the next three packets, stopping at the next 81 20.
                end = starts[n + 1][0] if n + 1 < len(starts) else len(stream)
                tail = data + b''.join(stream[index + 1:min(end, index + 4)])
                if n + 1 < len(starts) and starts[n + 1][0] == index:
                    tail = data[:starts[n + 1][1]]
                got = [struct.unpack_from('<II', r) for r in records(tail, b'\x0a\x81\x89', 8)]
                missed = [struct.unpack_from('<IB', r) for r in records(tail, b'\x07\x81\x8a', 5)]
                if sorted(item for _, item in rows) == sorted([item for _, item in got] + [item for item, _ in missed]):
                    matched += 1
                    files.add(name)
                    receivers.update(f'{name[:40]} {receiver:#x}' for receiver, _ in got)
                    teams.update(team for _, team in missed)
                    kinds.update(f'{instance:#04x}' for instance, _ in rows)
                else:
                    unmatched.append((name, index, rows, got, missed))
    print(f'{matched} Take All answers with rows, from {len(files)} files, have one 81 89 or 81 8a per row')
    print(f'{len(unmatched)} do not:')
    for row in unmatched:
        print('  ', row)
    print('row instance bytes:', dict(kinds))
    print('81 8a team bytes:', dict(teams))
    print('81 89 receivers:')
    for key, value in receivers.most_common():
        print('  ', value, key)


if __name__ == '__main__':
    main()
