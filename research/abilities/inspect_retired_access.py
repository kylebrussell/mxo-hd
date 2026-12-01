"""Read-only evidence for the retired/unreleased ability access answers (docs/ABILITY-RETIRED-ACCESS.md).

Usage: python -X utf8 research/abilities/inspect_retired_access.py [--client C:/.../MxO]

Without --client it uses only tracked files: the ability catalog, the prerequisite manifest, the shipped
rshooks.py and the July 2009 retail captures under research/packet-dumps. With --client it also sweeps every
GOB template (read-only) for integer fields naming the rows. Prints JSON; writes nothing.
"""
import argparse
import json
import os
import re
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ROWS = (7, 13, 366, 871, 947, 948)
HEX = re.compile(r'^(?:[0-9a-fA-F]{2} )*[0-9a-fA-F]{2}$')
HEADER = re.compile(r'^(GAME->Client|Client->GAME)')


def goid(ability):
    return 0x80000000 | (ability << 10)


def reachability(catalog, manifest):
    rows = {row['id']: row for row in manifest['abilities']}

    def closure(root):
        result, pending, seen = set(), [root], set()
        while pending:
            node = pending.pop()
            if node in seen:
                continue
            seen.add(node)
            for parent, _ in rows[node]['direct']:
                result.add(parent)
                pending.append(parent)
        return result

    def selectable(i):
        f = catalog[i]['fields']
        return (f.get('Ability/AbilityClass', 0) == 0 and not catalog[i]['name'].startswith('NPC')
                and (f.get('Ability/InventoryMemCost', 0) > 0 or f.get('Ability/IsDiscipline')))

    roots = [i for i in rows if selectable(i) and rows[i]['characterLevel'] <= 50]
    gated = sorted(i for i in rows if rows[i]['characterLevel'] > 50)
    grants = {}
    for i, entry in catalog.items():
        for key, value in entry['fields'].items():
            if key.endswith('TargetAbilityGrant') and value:
                grants.setdefault((value & 0x7fffffff) >> 10, []).append(i)
    return {str(i): {'name': catalog[i]['name'], 'reqCharLevel': rows[i]['characterLevel'],
                     'vendorPrice': catalog[i]['fields'].get('InvItem/VendorPrice'),
                     'rootsAtOrBelow50': [r for r in roots if i in closure(r)], 'grantedBy': grants.get(i, [])}
            for i in gated}


def full_price_list():
    text = (ROOT / 'research/client-scripts/rshooks.py').read_text(encoding='utf-8')
    body = re.search(r'abilitySellFullPriceList = \{([^}]*)\}', text).group(1)
    return sorted(name.strip().split(':')[0] for name in body.split(','))


def packets(path):
    current, buffer = None, []
    with open(path, encoding='utf-8', errors='replace') as stream:
        for line in stream:
            line = line.strip()
            if HEADER.match(line):
                if current:
                    yield current, bytes.fromhex(''.join(buffer))
                current, buffer = line, []
            elif current and line and HEX.match(line):
                buffer.append(line.replace(' ', ''))
    if current:
        yield current, bytes.fromhex(''.join(buffer))


def vendor_stock():
    """Abilities listed by complete GAME->Client 81 0d vendor opens (32-byte header, count at +30)."""
    seen = {}
    for folder, _, names in os.walk(ROOT / 'research/packet-dumps'):
        for name in names:
            for header, data in packets(os.path.join(folder, name)):
                if not header.startswith('GAME'):
                    continue
                at = data.find(b'\x81\x0d')
                while at >= 0:
                    body = data[at + 2:]
                    if len(body) >= 32:
                        start, count = struct.unpack_from('<HH', body, 28)
                        if start == 32 and 0 < count < 400 and len(body) >= 32 + 4 * count:
                            for k in range(count):
                                value = struct.unpack_from('<I', body, 32 + 4 * k)[0]
                                if value & 0xfc000000 == 0x80000000:
                                    seen.setdefault((value >> 10) & 0xfff, set()).add(name)
                    at = data.find(b'\x81\x0d', at + 2)
    return {str(i): len(files) for i, files in sorted(seen.items())}


def gob_sweep(client):
    import sys
    sys.path.insert(0, str(Path(__file__).parent))
    from extract_catalog import extract
    wanted = {goid(i): i for i in ROWS}
    hits = []
    for row in extract(Path(client), raw_goids=True)['abilities']:
        for key, value in row['fields'].items():
            if isinstance(value, int) and value & 0xffffffff in wanted and row['id'] != value & 0xffffffff:
                hits.append([wanted[value & 0xffffffff], hex(row['id']), row['name'], key])
    return hits


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--client', help='read-only MxO folder for the full GOB sweep')
    args = parser.parse_args()
    catalog = {row['id']: row for row in json.loads((ROOT / 'data/ability_catalog.json').read_text(encoding='utf-8'))['abilities']}
    manifest = json.loads((ROOT / 'research/abilities/ability-load-prerequisites.json').read_text(encoding='utf-8'))
    stock = vendor_stock()
    result = {'levelGated': reachability(catalog, manifest), 'fullPriceBuyback': full_price_list(),
              'vendorAbilitiesSeen': len(stock),
              'rowsInVendorOpens': {str(i): stock.get(str(i), 0) for i in (*ROWS, 9, 14, 15, 16, 860, 945, 1124)}}
    if args.client:
        result['gobReferences'] = gob_sweep(args.client)
    print(json.dumps(result, indent=1))


if __name__ == '__main__':
    main()
