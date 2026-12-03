#!/usr/bin/env python3
"""Report whether MxO client executables embed the auth server's RSA public key.

The client only accepts an auth server whose signing key matches one compiled
into the executable. This script pulls the dev fixture RSA moduli out of
hds/utils/encryption/MxoRSA.cs, plus a deployment's public keys when
MXO_RSA_KEY_DIR (or --key-dir) points at the directory `hds --generate-keys`
wrote, and searches each given file for them in both big- and little-endian
byte order. It also reports partial (32-byte prefix) hits so a near-match or a
different key layout is visible.

Usage: scripts/client-key-check.py [--key-dir <dir>] <matrix.exe> [<launcher.exe> ...]
"""
import base64
import os
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
RSA_SOURCE = REPO / "hds" / "utils" / "encryption" / "MxoRSA.cs"


def load_keys():
    text = RSA_SOURCE.read_text()
    keys = {}
    for name, xml in re.findall(r'const string (\w+)\s*=\s*"(<RSAKeyValue>.*?</RSAKeyValue>)"', text):
        modulus = base64.b64decode(re.search(r"<Modulus>(.*?)</Modulus>", xml).group(1))
        exponent = int.from_bytes(base64.b64decode(re.search(r"<Exponent>(.*?)</Exponent>", xml).group(1)), "big")
        keys[name] = (modulus, exponent)
    if not keys:
        sys.exit(f"no RSA keys found in {RSA_SOURCE}")
    return keys


def load_deployment_keys(key_dir):
    keys = {}
    for name in ("auth-server.pub.xml", "root.pub.xml"):
        path = Path(key_dir) / name
        if not path.is_file():
            continue
        xml = path.read_text()
        modulus = base64.b64decode(re.search(r"<Modulus>(.*?)</Modulus>", xml, re.S).group(1).strip())
        exponent = int.from_bytes(base64.b64decode(re.search(r"<Exponent>(.*?)</Exponent>", xml, re.S).group(1).strip()), "big")
        keys[f"deployment {name}"] = (modulus, exponent)
    return keys


def find_all(data, needle):
    hits, start = [], 0
    while (idx := data.find(needle, start)) != -1:
        hits.append(idx)
        start = idx + 1
    return hits


def main(paths, key_dir=None):
    keys = load_keys()
    key_dir = key_dir or os.environ.get("MXO_RSA_KEY_DIR", "").strip() or None
    if key_dir:
        keys.update(load_deployment_keys(key_dir))
    for name, (modulus, exponent) in keys.items():
        print(f"{name}: {len(modulus) * 8}-bit, e={exponent}, modulus starts {modulus[:8].hex()}")
    found_any = False
    for path in map(Path, paths):
        data = path.read_bytes()
        print(f"\n{path} ({len(data):,} bytes)")
        for name, (modulus, _) in keys.items():
            for order, blob in (("big-endian", modulus), ("little-endian", modulus[::-1])):
                full = find_all(data, blob)
                prefix = find_all(data, blob[:32])
                if full:
                    found_any = True
                    print(f"  FULL MATCH {name} {order} at " + ", ".join(hex(o) for o in full))
                elif prefix:
                    print(f"  prefix-only {name} {order} at " + ", ".join(hex(o) for o in prefix))
        for label, offset in (("wiki offset", 0x0B6080), ("wiki offset", 0x0B6B38)):
            if offset + 32 <= len(data):
                print(f"  {label} {hex(offset)}: {data[offset:offset + 32].hex()}")
    print("\nResult:", "server key IS embedded" if found_any else "server key NOT found in any file")
    return 0 if found_any else 1


if __name__ == "__main__":
    argv = sys.argv[1:]
    key_dir = None
    if "--key-dir" in argv:
        i = argv.index("--key-dir")
        if i + 1 >= len(argv):
            sys.exit(__doc__)
        key_dir = argv[i + 1]
        del argv[i:i + 2]
    if not argv:
        sys.exit(__doc__)
    sys.exit(main(argv, key_dir))
