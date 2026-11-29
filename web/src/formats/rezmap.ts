import { Reader, cString } from './bin';

/**
 * rezmap.ltb: the client's resource index (rid -> where the bytes live).
 *
 *   0x00 u32 version (0x00050019)   0x14 u32 string-offset table bytes (N)
 *   0x18 u32 string blob bytes (S)  0x1c u32 record bytes (R = count * 56)
 *   0x20 N/4 x u32 offsets into the blob, then the blob (NUL-terminated names)
 *   then 1024 hash buckets (u32 byte offset into the record area, u32 count), bucket = rid & 0x3ff
 *   then R bytes of 56-byte records:
 *     u32 rid, u32 flags, 9 x u32 string indices (1-based, 0-terminated), u32 type, u32 offset, u32 size
 *   flags 4: packed. String index 0 names the .pkb under packmaps/, offset/size locate the bytes.
 *   flags 1: loose. The string indices are the path components, e.g. resource/music/DroneN7.wav.
 * Packed resources are stored raw (no container compression); formats compress internally where needed.
 */
export interface RezRecord {
  rid: number;
  flags: number;
  type: number;
  /** For packed resources: pack file name (e.g. "worlds_5d.pkb"). */
  pack?: string;
  /** For loose resources: path relative to the MxO folder. */
  path?: string;
  offset: number;
  size: number;
}

export const REZ_FLAG_LOOSE = 1;
export const REZ_FLAG_PACKED = 4;
const BUCKETS = 1024;
const RECORD_SIZE = 56;

export class RezMap {
  readonly records = new Map<number, RezRecord>();
  readonly strings: string[] = [];
  version = 0;

  static parse(bytes: Uint8Array): RezMap {
    const m = new RezMap();
    const r = new Reader(bytes);
    m.version = r.u32();
    r.pos = 0x14;
    const offBytes = r.u32();
    const blobBytes = r.u32();
    const recBytes = r.u32();
    if (offBytes % 4 || recBytes % RECORD_SIZE) throw new Error('rezmap.ltb: bad header');
    const blob = 0x20 + offBytes;
    for (let i = 0; i < offBytes / 4; i++) {
      const o = new Reader(bytes, 0x20 + i * 4).u32();
      m.strings.push(cString(bytes, blob + o));
    }
    const bucketBase = blob + blobBytes;
    const recBase = bucketBase + BUCKETS * 8;
    if (recBase + recBytes > bytes.length) throw new Error('rezmap.ltb: truncated');
    let total = 0;
    for (let b = 0; b < BUCKETS; b++) total += new Reader(bytes, bucketBase + b * 8 + 4).u32();
    if (total * RECORD_SIZE !== recBytes) throw new Error('rezmap.ltb: bucket counts disagree with record area');
    const str = (i: number) => (i > 0 && i <= m.strings.length ? m.strings[i - 1] : undefined);
    for (let i = 0; i < total; i++) {
      const p = new Reader(bytes, recBase + i * RECORD_SIZE);
      const rid = p.u32();
      const flags = p.u32();
      const names: number[] = [];
      for (let k = 0; k < 9; k++) names.push(p.u32());
      const type = p.u32();
      const offset = p.u32();
      const size = p.u32();
      const rec: RezRecord = { rid, flags, type, offset, size };
      if (flags & REZ_FLAG_PACKED) rec.pack = str(names[0]);
      else if (flags & REZ_FLAG_LOOSE) {
        const parts: string[] = [];
        for (const n of names) { if (!n) break; const s = str(n); if (s) parts.push(s); }
        rec.path = parts.join('/');
      }
      m.records.set(rid >>> 0, rec);
    }
    return m;
  }

  get(rid: number): RezRecord | undefined { return this.records.get(rid >>> 0); }
}

export function ridHex(rid: number): string { return (rid >>> 0).toString(16).padStart(8, '0'); }
