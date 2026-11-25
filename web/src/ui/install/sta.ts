/**
 * .sta string tables (mxo-research tools/client-data/sta.py): `u32 header`, then records of
 * `u32 id, u32 byte length, UTF-16LE text` (the length includes the terminator) to the end of the file.
 * The tables are packed (zmisc_1.pkb) under fixed rids; ids are not unique across tables.
 */
export const STA = {
  /** ~30k strings: ability and item names and descriptions, UI, chat, missions. */
  client: 0x02000016,
  hardlineNames: 0x060001c5,
  neighborhoodNames: 0x060001fd,
} as const;

/** Chat channel names in stringtable_client (ID_CHAT_*). */
export const CHAT_STRINGS = { area: 0x010003dd, faction: 0x010003de, crew: 0x010003df, tell: 0x010003e1, system: 0x010003e2, admin: 0x010003e3 } as const;

export function parseSta(b: Uint8Array): Map<number, string> {
  const m = new Map<number, string>();
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 4;
  while (p + 8 <= b.length) {
    const id = v.getUint32(p, true), n = v.getUint32(p + 4, true);
    p += 8;
    if (p + n > b.length) break;
    let s = '';
    for (let i = 0; i + 1 < n; i += 2) {
      const c = v.getUint16(p + i, true);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    m.set(id >>> 0, s);
    p += n;
  }
  return m;
}
