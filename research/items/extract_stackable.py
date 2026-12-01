"""Stackable inventory items from the 7.6005 client's own rule (docs/ITEM-STACKS.md).

Usage: python -X utf8 research/items/extract_stackable.py --client C:/.../MxO [--output data/stackable_items.json]

client.dll isStackable 625d9f90 returns true when the template has InvItem/IsAConsumable (625d9d10, string at
628dc5b8), a CodeFragment component (625d93e0, string at 6288bfe8), or InvItem/IsStackable (string at 628dc5ec).
Reads the GOB read-only and writes the sorted item GOIDs with the reason for each.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'abilities'))
from extract_catalog import extract  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--client', required=True)
    parser.add_argument('--output', default=str(Path(__file__).resolve().parents[2] / 'data/stackable_items.json'))
    args = parser.parse_args()
    client = Path(args.client)
    gob = (client / 'packmaps/gameobjects.pkb').read_bytes()[0x8af9d1:0x476488a]
    rows = extract(client, raw_goids=True)['abilities']
    reasons = {'consumable': [], 'codeFragment': [], 'isStackable': []}
    for row in rows:
        goid = row['id']
        if goid & 0x80000000:
            continue
        fields = row['fields']
        if fields.get('InvItem/IsAConsumable'):
            reasons['consumable'].append(goid)
        if any(c['name'] == 'CodeFragment' for c in row['components']):
            reasons['codeFragment'].append(goid)
        if fields.get('InvItem/IsStackable'):
            reasons['isStackable'].append(goid)
    stackable = sorted(set().union(*reasons.values()))
    out = {'source': 'client.dll isStackable 625d9f90: IsAConsumable or CodeFragment component or IsStackable',
           'gob_sha256': hashlib.sha256(gob).hexdigest(),
           'counts': {key: len(value) for key, value in reasons.items()},
           'stackable': stackable}
    Path(args.output).write_text(json.dumps(out, indent=1) + '\n', encoding='utf-8')
    print(f"{len(stackable)} stackable items: {out['counts']}")


if __name__ == '__main__':
    main()
