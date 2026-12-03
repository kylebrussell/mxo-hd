#!/usr/bin/env python3
"""Write a copy of the MxO launcher that trusts a server's root key.

launcher.exe (MxOEmu full client 7.6005) embeds a 2048-bit root RSA modulus,
big-endian, twice: at file offsets 0x0B6080 and 0x0B6B38 (the second copy is
the one FUN_00447260 loads; the string "pubkey.dat" follows it directly). The
launcher uses that key to verify the auth server key in AS_GetPublicKeyReply,
so it only logs in to servers whose server key was signed by that root key.
This script copies the launcher and replaces both copies with the modulus of a
root key. The original file is never modified. See docs/SERVER-KEYS.md and
docs/CLIENT-SETUP-PLAN.md.

Which root key:
  --root-key <file|dir>  a deployment's root.pub.xml (or root.key.xml, or the
                         directory `hds --generate-keys <dir>` wrote); only the
                         public modulus is read. This is what a public server's
                         players need.
  MXO_RSA_KEY_DIR        used when --root-key is absent (same as the server).
  (neither)              the committed DEV fixture root key in
                         hds/utils/encryption/MxoRSA.cs, for local dev and
                         NativeQa. A launcher patched this way trusts any server
                         that uses the fixture keys, i.e. anyone.

Usage: scripts/patch-client-launcher.py <launcher.exe> [--root-key <path>] [--out <path>] [--force]
Then keep the original (e.g. as launcher_stock.exe), copy the patched file over
launcher.exe, and start it with: launcher.exe -nopatch
(The launcher refuses to run under any other name or with -clone; it re-launches
itself from %TEMP% with -clone on its own.)
"""
import argparse
import base64
import hashlib
import os
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
RSA_SOURCE = REPO / "hds" / "utils" / "encryption" / "MxoRSA.cs"
FIXTURE_ROOT_NAME = "DevFixtureRootKeyXml"
KEY_DIR_ENV = "MXO_RSA_KEY_DIR"
ROOT_FILES = ("root.pub.xml", "root.key.xml")
SLOTS = (0x0B6080, 0x0B6B38)
SLOT_LEN = 256
MARKER = b"pubkey.dat"


def parse_root(xml, where):
    m = re.search(r"<Modulus>(.*?)</Modulus>", xml, re.S)
    e = re.search(r"<Exponent>(.*?)</Exponent>", xml, re.S)
    if not m or not e:
        sys.exit(f"{where}: not an RSAKeyValue XML key (expected <Modulus> and <Exponent>)")
    modulus = base64.b64decode(m.group(1).strip())
    exponent = int.from_bytes(base64.b64decode(e.group(1).strip()), "big")
    if len(modulus) != SLOT_LEN or not modulus[0] & 0x80 or exponent != 17:
        sys.exit(f"{where}: the root key must be 2048-bit with e=17 (launcher hardcodes 0x11); "
                 f"got {len(modulus) * 8}-bit e={exponent}")
    return modulus


def fixture_root():
    text = RSA_SOURCE.read_text()
    m = re.search(FIXTURE_ROOT_NAME + r'\s*=\s*"(<RSAKeyValue>.*?</RSAKeyValue>)"', text)
    if not m:
        sys.exit(f"{FIXTURE_ROOT_NAME} not found in {RSA_SOURCE}")
    return parse_root(m.group(1), f"{RSA_SOURCE} {FIXTURE_ROOT_NAME}")


def resolve_root_file(path):
    path = Path(path)
    if path.is_dir():
        for name in ROOT_FILES:
            if (path / name).is_file():
                return path / name
        sys.exit(f"{path}: no {' or '.join(ROOT_FILES)} in this directory")
    if not path.is_file():
        sys.exit(f"{path}: root key file not found")
    return path


def root_modulus(root_key):
    """Returns (modulus, description). Precedence: --root-key, $MXO_RSA_KEY_DIR, dev fixture."""
    source = root_key or os.environ.get(KEY_DIR_ENV, "").strip() or None
    if source:
        path = resolve_root_file(source)
        return parse_root(path.read_text(), str(path)), f"deployment root key from {path}"
    print("NOTE: no --root-key and no MXO_RSA_KEY_DIR: patching with the committed DEV fixture root key. "
          "Use this only for local dev/QA; a public server needs its own key (docs/SERVER-KEYS.md).")
    return fixture_root(), "DEV fixture root key"


def fingerprint(modulus):
    return hashlib.sha256(modulus).hexdigest()[:16]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("launcher", type=Path)
    ap.add_argument("--root-key", help="root.pub.xml / root.key.xml of the server, or the directory holding it "
                                       "(default: $MXO_RSA_KEY_DIR, else the committed dev fixture)")
    ap.add_argument("--out", type=Path, help="patched copy (default: launcher_hd.exe next to the input)")
    ap.add_argument("--force", action="store_true", help="overwrite an existing output file")
    args = ap.parse_args()

    data = bytearray(args.launcher.read_bytes())
    out = args.out or args.launcher.with_name("launcher_hd.exe")
    key, described = root_modulus(args.root_key)
    print(f"root key: {described}, fingerprint {fingerprint(key)} (hds prints the same fingerprint at startup)")

    # Layout checks: both slots in range and identical, marker right after the second slot.
    end = SLOTS[1] + SLOT_LEN
    if len(data) < end + len(MARKER) or data[end:end + len(MARKER)] != MARKER:
        sys.exit(f"{args.launcher}: unexpected layout (no '{MARKER.decode()}' after 0x{SLOTS[1]:X}); "
                 "this script targets the MxOEmu 7.6005 launcher.exe")
    current = [bytes(data[o:o + SLOT_LEN]) for o in SLOTS]
    if current[0] != current[1]:
        sys.exit(f"{args.launcher}: the two key slots differ; refusing to patch")
    if current[0] == key:
        print(f"{args.launcher} already carries this server's root key; nothing to do")
        return 0
    print(f"replacing root key {current[0][:6].hex()}…{current[0][-4:].hex()} with {key[:6].hex()}…{key[-4:].hex()}")

    if out.resolve() == args.launcher.resolve():
        sys.exit("refusing to overwrite the input launcher; pass a different --out")
    if out.exists() and not args.force:
        sys.exit(f"{out} exists; pass --force to overwrite")

    for offset in SLOTS:
        data[offset:offset + SLOT_LEN] = key
    out.write_bytes(bytes(data))

    written = out.read_bytes()
    assert all(written[o:o + SLOT_LEN] == key for o in SLOTS)
    print(f"wrote {out} ({len(written):,} bytes); copy it over launcher.exe (keep the original) "
          "and start it with: launcher.exe -nopatch")
    return 0


if __name__ == "__main__":
    sys.exit(main())
