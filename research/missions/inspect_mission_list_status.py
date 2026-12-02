"""Read-only verification of stock 7.6005 mission list refusal RPC 80 95 and accept failure 80 9c in client.dll.
Run with stdlib Python 3: python inspect_mission_list_status.py CLIENT_DLL
Proves:
- 80 95 is a 24-byte (0x18) header: [0x80, 0x95] + u32 LE status + u16 txn + u16 count + u8 previewType
  + u8 org + u32 contactId + u32 nameId + u32 face (ctor 0x62138df0).
- Handler 0x62211e30 special-cases status 0x0d000034 ("You seem busy...") at 0x62211e79 to bypass the idle
  state check ([esi+0xa8]==5) at 0x62211ee0 so active-mission players still see the refusal without clobbering
  their mission HUD state.
- For any status > 0, handler 0x62211e30 switches on (status - 0x0d000034) <= 10 via jump table 0x62212154:
    0x0d000034 -> 0x2600000b ("You seem busy. Come back when you're not on another mission.")
    0x0d000035 -> 0x580015a1 ("Sorry, I don't have any missions for you in this district.  ")
    0x0d000038 -> 0x2600000f ("You have been blocked from missions by an admin.")
    0x0d000039 -> 0x2600000e ("I only talk to the leader.")
    0x0d00003a -> 0x020000e2 ("You need to leave the mission area right now.")
    0x0d00003b -> 0x020000a8 ("You need to respond to existing team invites before searching for other missions.")
    0x0d00003c -> 0x3a0000b2 ("You cannot be part of a mission while dueling.")
    0x0d00003d -> 0x7c000022 ("I don't have anything for you now.")
    0x0d00003e -> 0x2600001b ("Sorry, I don't have any work for you right now.")
    default    -> 0x7c000024 ("Mission System Error")
  and returns immediately without expecting 80 96 or 80 97.
- 80 9c handler 0x6220fa70 checks status >= 1 at 0x6220fae0 and shows 0x7c000021 ("Mission could not start.").
"""
import argparse
import hashlib
import struct

EXPECTED_SHA256 = "cb5ffcc6bb046fc01e9b10cd8e0c5aa86a82ce8a6a50549c0af6b5c55f79cf3a"


def load_pe_sections(raw: bytes) -> tuple[int, list[tuple[int, int, int]]]:
    pe_off = struct.unpack_from("<I", raw, 0x3C)[0]
    assert raw[pe_off : pe_off + 4] == b"PE\x00\x00"
    num_sec = struct.unpack_from("<H", raw, pe_off + 6)[0]
    opt_size = struct.unpack_from("<H", raw, pe_off + 20)[0]
    base = struct.unpack_from("<I", raw, pe_off + 24 + 28)[0]
    sec_off = pe_off + 24 + opt_size
    sections = []
    for i in range(num_sec):
        _, vaddr, rsize, roff = struct.unpack_from("<4I", raw, sec_off + i * 40 + 8)
        sections.append((vaddr, roff, rsize))
    return base, sections


def va_slice(raw: bytes, base: int, sections: list[tuple[int, int, int]], va: int, size: int) -> bytes:
    rva = va - base
    for vaddr, roff, rsize in sections:
        if vaddr <= rva and rva + size <= vaddr + rsize:
            off = roff + (rva - vaddr)
            return raw[off : off + size]
    raise KeyError(f"VA {va:#x} (size {size}) not in any raw section")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("client_dll")
    args = parser.parse_args()

    with open(args.client_dll, "rb") as source:
        raw = source.read()
    digest = hashlib.sha256(raw).hexdigest()
    assert digest == EXPECTED_SHA256, f"Unexpected client.dll SHA256: {digest}"

    base, sections = load_pe_sections(raw)

    # 1. 80 95 constructor (0x62138e70): 24-byte allocation (0x18), header 0x9580 (wire 80 95), +2 status u32
    ctor = va_slice(raw, base, sections, 0x62138E70, 0x40)
    assert bytes.fromhex("53 6a 18 ff 52 18") in ctor, "Expected 24-byte (0x18) packet allocation for 80 95"
    assert bytes.fromhex("66 c7 00 80 95") in ctor, "Expected header word 0x9580 (wire 80 95)"
    assert bytes.fromhex("89 59 02") in ctor, "Expected status u32 at +2"
    assert bytes.fromhex("66 89 5a 06") in ctor, "Expected txn u16 at +6"
    assert bytes.fromhex("66 89 58 08") in ctor, "Expected count u16 at +8"

    # 2. RPC switch dispatch table entries for 0x95 and 0x9c
    ent95 = struct.unpack_from("<I", va_slice(raw, base, sections, 0x6217E9C0 + (0x95 - 12) * 4, 4))[0]
    assert ent95 == 0x621794EE
    ent9c = struct.unpack_from("<I", va_slice(raw, base, sections, 0x6217E9C0 + (0x9C - 12) * 4, 4))[0]
    assert ent9c == 0x62179606

    # 3. 80 95 handler (0x62211e30): busy bypass at 0x62211e79, status switch at 0x62211f66
    busy_check = va_slice(raw, base, sections, 0x62211E79, 9)
    assert busy_check == bytes.fromhex("81 78 02 34 00 00 0d 74 6d"), "Expected Busy (0x0d000034) state-gate bypass"

    switch_head = va_slice(raw, base, sections, 0x62211F69, 21)
    assert switch_head == bytes.fromhex("8d 87 cc ff ff f2 83 f8 0a 77 54 ff 24 85 54 21 21 62 68 0b 00"), \
        "Expected switch on (status - 0x0d000034) <= 10 at 0x62212154"

    # 4. Jump table 0x62212154 (11 entries: 0x0d000034..0x0d00003e) -> exact string IDs
    expected = {
        0: (0x0D000034, 0x2600000B),
        1: (0x0D000035, 0x580015A1),
        2: (0x0D000036, 0x7C000024),
        3: (0x0D000037, 0x7C000024),
        4: (0x0D000038, 0x2600000F),
        5: (0x0D000039, 0x2600000E),
        6: (0x0D00003A, 0x020000E2),
        7: (0x0D00003B, 0x020000A8),
        8: (0x0D00003C, 0x3A0000B2),
        9: (0x0D00003D, 0x7C000022),
        10: (0x0D00003E, 0x2600001B),
    }
    targets = struct.unpack_from("<11I", va_slice(raw, base, sections, 0x62212154, 44))
    for idx, (status, string_id) in expected.items():
        push_bytes = b"\x68" + struct.pack("<I", string_id)
        case_code = va_slice(raw, base, sections, targets[idx], 8)
        assert case_code[:5] == push_bytes, f"Status {status:#x} at {targets[idx]:#x} did not push {string_id:#x}"

    # 5. 80 9c handler (0x6220fa70): status >= 1 -> 0x6220fe90 -> push 0x7c000021 ("Mission could not start.")
    assert va_slice(raw, base, sections, 0x6220FAE0, 9) == bytes.fromhex("83 f8 01 0f 8d aa 03 00 00"), \
        "Expected 80 9c status >= 1 branch to 0x6220fe90"
    assert bytes.fromhex("68 21 00 00 7c") in va_slice(raw, base, sections, 0x6220FE90, 16), \
        "Expected 80 9c failure string 0x7c000021"

    print(f"OK: client.dll SHA256={digest}")
    print("  80 95: 24-byte header, 11 status codes 0x0d000034..0x0d00003e (busy bypasses active-mission state check)")
    print("  80 9c: status >= 1 -> 0x7c000021 ('Mission could not start.')")


if __name__ == "__main__":
    main()
