"""Read-only verification of stock 7.6005 mission timer RPC 80 a5 and timed-out 80 a2 status=2 in client.dll.
Run with stdlib Python 3: python inspect_mission_timer_rpc.py CLIENT_DLL
Proves:
- 80 a5 is a 6-byte message: [0x80, 0xa5] + u32 LE SecondsRemaining (ctor 0x6213a340, printer 0x62150ff0).
- RPC dispatch 0x62175570 table index 0xa5 - 12 (0x6217ec24 -> 0x621797fe) ignores 0 and calls 0x6220d760.
- Handler 0x6220d760 divides SecondsRemaining by 60, formats string 0x6000004d ("Time Left: %i:%0.2i"),
  and emits it through the active mission's Operator portrait dialog helper 0x6220d370.
- 80 a2 MissionStatus switch at 0x622103a4 maps 0 -> 0x7c00000f (complete), 1 -> 0x7c00001e (failed),
  and 2 -> 0x7c00001f ("Time is up! Sorry, you've exceeded the mission's time limit and failed the mission.").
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


def read_cstr(raw: bytes, base: int, sections: list[tuple[int, int, int]], va: int) -> str:
    chunk = va_slice(raw, base, sections, va, 64)
    return chunk.split(b"\x00", 1)[0].decode("ascii")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("client_dll")
    args = parser.parse_args()

    with open(args.client_dll, "rb") as source:
        raw = source.read()
    digest = hashlib.sha256(raw).hexdigest()
    assert digest == EXPECTED_SHA256, f"Unexpected client.dll SHA256: {digest}"

    base, sections = load_pe_sections(raw)

    # 1. 80 a5 constructor / serializer (0x6213a3ae): push 6; mov word [eax], 0xa580; mov dword [ecx+2], 0
    ctor = va_slice(raw, base, sections, 0x6213a3ae, 0x2C)
    assert bytes.fromhex("6a 00 6a 06") in ctor, "Expected 6-byte packet allocation for 80 a5"
    assert bytes.fromhex("66 c7 00 80 a5") in ctor, "Expected header word 0xa580 (wire 80 a5)"
    assert bytes.fromhex("c7 41 02 00 00 00 00") in ctor, "Expected u32 field at offset +2"

    # 2. 80 a5 diagnostic printer (0x62150ff0): pushes "SecondsRemaining:" (0x62880dec) and reads +2
    assert read_cstr(raw, base, sections, 0x62880dec) == "SecondsRemaining:"
    printer = va_slice(raw, base, sections, 0x62150ff0, 0x40)
    assert bytes.fromhex("68 ec 0d 88 62") in printer, "Expected push 0x62880dec (SecondsRemaining:)"
    assert bytes.fromhex("8b 70 02") in printer, "Expected u32 load at +2"

    # 3. RPC switch dispatch (0x62175570): edi==0, table[0xa5 - 12] -> 0x621797fe
    assert va_slice(raw, base, sections, 0x62175586, 2) == bytes.fromhex("33 ff"), "Expected xor edi, edi"
    entry_va = 0x6217e9c0 + (0x00A5 - 12) * 4
    assert entry_va == 0x6217ec24
    case_va = struct.unpack_from("<I", va_slice(raw, base, sections, entry_va, 4))[0]
    assert case_va == 0x621797fe, f"Expected 80 a5 case at 0x621797fe, got {case_va:#x}"

    dispatch_case = va_slice(raw, base, sections, case_va, 0x2B)
    # call 0x6213a340; mov ecx,[eax+2]; cmp ecx,edi; je +0x0d; mov edx,ecx; push edx; mov ecx,0x629ec5d0; call 0x6220d760
    assert bytes.fromhex("e8 31 0b fc ff") in dispatch_case, "Expected call 0x6213a340"
    assert bytes.fromhex("8b 48 02 3b cf 74 0d") in dispatch_case, "Expected +2 load and zero guard"
    assert bytes.fromhex("b9 d0 c5 9e 62 e8 37 3f 09 00") in dispatch_case, "Expected MissionManager::OnTimer call"

    # 4. MissionManager::OnTimer (0x6220d760): div 60, string 0x6000004d, Operator portrait/name +0xe0/+0xe4, call 0x6220d370
    handler = va_slice(raw, base, sections, 0x6220d760, 0x80)
    assert bytes.fromhex("8b 45 08 33 d2 b9 3c 00 00 00 f7 f1") in handler, "Expected u32 div 60"
    assert bytes.fromhex("52 50 68 4d 00 00 60") in handler, "Expected push sec, push min, push 0x6000004d"
    assert bytes.fromhex("8b 8e e0 00 00 00") in handler, "Expected Operator portrait [esi+0xe0]"
    assert bytes.fromhex("8d 86 e4 00 00 00") in handler, "Expected Operator name [esi+0xe4]"
    assert bytes.fromhex("e8 94 fb ff ff") in handler, "Expected call 0x6220d370 (EmitPortraitDialog)"

    # 5. 80 a2 MissionStatus jump table at 0x622103a4 (status 0, 1, 2)
    targets = struct.unpack_from("<9I", va_slice(raw, base, sections, 0x622103a4, 36))
    assert targets[0] == 0x62210151
    assert targets[1] == 0x622101a7
    assert targets[2] == 0x622101c4

    assert bytes.fromhex("68 0f 00 00 7c") in va_slice(raw, base, sections, targets[0], 0x10), "Expected status 0 -> 0x7c00000f"
    assert bytes.fromhex("68 3d 02 00 86") in va_slice(raw, base, sections, targets[1], 0x20), "Expected status 1 fail sound"
    assert bytes.fromhex("68 1e 00 00 7c") in va_slice(raw, base, sections, targets[1], 0x20), "Expected status 1 -> 0x7c00001e"
    assert bytes.fromhex("68 3d 02 00 86") in va_slice(raw, base, sections, targets[2], 0x20), "Expected status 2 fail sound"
    assert bytes.fromhex("68 1f 00 00 7c") in va_slice(raw, base, sections, targets[2], 0x20), "Expected status 2 -> 0x7c00001f"

    print(f"OK: client.dll SHA256={digest}")
    print("  80 a5: 6-byte RPC (header 80 a5 + u32 LE SecondsRemaining), ignores 0, formats 0x6000004d ('Time Left: %i:%0.2i')")
    print("  80 a2: status 0 -> 0x7c00000f, status 1 -> 0x7c00001e, status 2 -> 0x7c00001f (timed out)")


if __name__ == "__main__":
    main()
