/**
 * `.rlb` resource lists (e.g. resource/characters-NPC/IdleLists/Male_SittingVendor_Looping.rlb, the GOB's
 * Model/AutoAnimLoopedRezListID and AutoAnimSingleRezListID): u16 version 1, the tag "**", u32 count, then count
 * u32 resource ids (.ana clips for the idle lists). Measured on the vendor idle lists (12 and 28 bytes: 1 and 5 clips).
 */
export function parseRlb(b: Uint8Array): number[] {
  if (b.length < 8) throw new Error('rlb: too short');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (dv.getUint16(0, true) !== 1 || b[2] !== 0x2a || b[3] !== 0x2a) throw new Error('rlb: not a resource list');
  const n = dv.getUint32(4, true);
  if (8 + n * 4 !== b.length) throw new Error(`rlb: ${b.length} bytes for ${n} ids`);
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(dv.getUint32(8 + i * 4, true));
  return out;
}
