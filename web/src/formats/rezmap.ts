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
const latin1Decoder = new TextDecoder('latin1');

/** docs/PERF.md frame round 24: false (`&compactrez=0`) reverts to eager Map<number, RezRecord> parsing for A/B. */
let compactRezMapEnabled = true;
export function setCompactRezMapEnabled(on: boolean): void { compactRezMapEnabled = on; }
export function isCompactRezMapEnabled(): boolean { return compactRezMapEnabled; }

export class RezMap {
  private _records?: Map<number, RezRecord>;
  /** Compact typed-array storage (frame round 24): avoids 119k permanent JS objects and a 119k-entry Map per thread. */
  private rids?: Uint32Array;
  /** 5 u32s per record: [flags, type, offset, size, strRef] (1-based index into strings for packed, loosePaths for loose). */
  private meta?: Uint32Array;
  private bucketStart?: Uint32Array;
  private bucketCount?: Uint32Array;
  private bucketed = true;
  private loosePaths: string[] = [];
  private _size = 0;
  readonly strings: string[] = [];
  version = 0;

  /** Lazily materialises a full Map<number, RezRecord> only if a caller reads `.records` (tools/tests). */
  get records(): Map<number, RezRecord> {
    if (!this._records) {
      const map = new Map<number, RezRecord>();
      const rids = this.rids;
      if (rids) {
        for (let i = 0; i < rids.length; i++) map.set(rids[i], this.materialize(i));
      }
      this._records = map;
    }
    return this._records;
  }

  get size(): number { return this._records ? this._records.size : this._size; }

  static parse(bytes: Uint8Array): RezMap {
    return compactRezMapEnabled ? RezMap.parseCompact(bytes) : RezMap.parseLegacy(bytes);
  }

  /** Compact typed-array parser: keeps the 1024-bucket hash layout in flat Uint32Arrays (no per-record JS objects). */
  static parseCompact(bytes: Uint8Array): RezMap {
    const m = new RezMap();
    if (bytes.byteLength < 0x20) throw new Error('rezmap.ltb: truncated');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    m.version = dv.getUint32(0, true);
    const offBytes = dv.getUint32(0x14, true);
    const blobBytes = dv.getUint32(0x18, true);
    const recBytes = dv.getUint32(0x1c, true);
    if (offBytes % 4 || recBytes % RECORD_SIZE) throw new Error('rezmap.ltb: bad header');
    const blob = 0x20 + offBytes;
    const bucketBase = blob + blobBytes;
    const recBase = bucketBase + BUCKETS * 8;
    if (recBase + recBytes > bytes.byteLength) throw new Error('rezmap.ltb: truncated');

    const blobStr = latin1Decoder.decode(bytes.subarray(blob, blob + blobBytes));
    const strCount = offBytes >>> 2;
    for (let i = 0; i < strCount; i++) {
      const o = dv.getUint32(0x20 + i * 4, true);
      const nul = blobStr.indexOf('\0', o);
      m.strings.push(nul < 0 ? blobStr.slice(o) : blobStr.slice(o, nul));
    }

    let total = 0;
    const bucketStart = new Uint32Array(BUCKETS);
    const bucketCount = new Uint32Array(BUCKETS);
    let contiguous = true;
    for (let b = 0; b < BUCKETS; b++) {
      const boff = dv.getUint32(bucketBase + b * 8, true);
      const cnt = dv.getUint32(bucketBase + b * 8 + 4, true);
      if (boff % RECORD_SIZE !== 0 || boff + cnt * RECORD_SIZE > recBytes) {
        throw new Error('rezmap.ltb: bucket out of bounds');
      }
      if (cnt > 0 && boff !== total * RECORD_SIZE) contiguous = false;
      bucketStart[b] = total;
      bucketCount[b] = cnt;
      total += cnt;
    }
    if (total * RECORD_SIZE !== recBytes) throw new Error('rezmap.ltb: bucket counts disagree with record area');

    const rids = new Uint32Array(total);
    const meta = new Uint32Array(total * 5);
    const strings = m.strings;
    const loosePaths = m.loosePaths;
    let bucketed = true;
    let out = 0;
    for (let b = 0; b < BUCKETS; b++) {
      const cnt = bucketCount[b];
      if (!cnt) continue;
      const boff = contiguous ? bucketStart[b] * RECORD_SIZE : dv.getUint32(bucketBase + b * 8, true);
      let pos = recBase + boff;
      for (let j = 0; j < cnt; j++, pos += RECORD_SIZE, out++) {
        const rid = dv.getUint32(pos, true);
        const flags = dv.getUint32(pos + 4, true);
        const type = dv.getUint32(pos + 44, true);
        const offset = dv.getUint32(pos + 48, true);
        const size = dv.getUint32(pos + 52, true);
        if ((rid & 0x3ff) !== b) bucketed = false;
        rids[out] = rid;
        const mo = out * 5;
        meta[mo] = flags;
        meta[mo + 1] = type;
        meta[mo + 2] = offset;
        meta[mo + 3] = size;
        if (flags & REZ_FLAG_PACKED) {
          const n0 = dv.getUint32(pos + 8, true);
          meta[mo + 4] = n0 > 0 && n0 <= strCount ? n0 : 0;
        } else if (flags & REZ_FLAG_LOOSE) {
          let path = '';
          for (let k = 0; k < 9; k++) {
            const n = dv.getUint32(pos + 8 + k * 4, true);
            if (!n) break;
            if (n <= strCount) {
              const s = strings[n - 1];
              if (s) path = path ? path + '/' + s : s;
            }
          }
          loosePaths.push(path);
          meta[mo + 4] = loosePaths.length;
        }
      }
    }
    m.rids = rids;
    m.meta = meta;
    m.bucketStart = bucketStart;
    m.bucketCount = bucketCount;
    m.bucketed = bucketed;
    m._size = total;
    return m;
  }

  /** Legacy eager Map<number, RezRecord> parser; kept only for `&compactrez=0` A/B comparisons. */
  static parseLegacy(bytes: Uint8Array): RezMap {
    const m = new RezMap();
    const map = new Map<number, RezRecord>();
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
      map.set(rid >>> 0, rec);
    }
    m._records = map;
    m._size = map.size;
    return m;
  }

  private findIndex(rid: number): number {
    const rids = this.rids!;
    const target = rid >>> 0;
    if (this.bucketed) {
      const b = target & 0x3ff;
      const start = this.bucketStart![b];
      for (let i = start + this.bucketCount![b] - 1; i >= start; i--) {
        if (rids[i] === target) return i;
      }
      return -1;
    }
    for (let i = rids.length - 1; i >= 0; i--) {
      if (rids[i] === target) return i;
    }
    return -1;
  }

  private materialize(i: number): RezRecord {
    const mo = i * 5;
    const meta = this.meta!;
    const flags = meta[mo];
    const rec: RezRecord = {
      rid: this.rids![i],
      flags,
      type: meta[mo + 1],
      offset: meta[mo + 2],
      size: meta[mo + 3],
    };
    const strRef = meta[mo + 4];
    if (flags & REZ_FLAG_PACKED) rec.pack = strRef > 0 ? this.strings[strRef - 1] : undefined;
    else if (flags & REZ_FLAG_LOOSE) rec.path = strRef > 0 ? this.loosePaths[strRef - 1] : '';
    return rec;
  }

  has(rid: number): boolean {
    if (this.rids) return this.findIndex(rid) >= 0;
    return this._records ? this._records.has(rid >>> 0) : false;
  }

  get(rid: number): RezRecord | undefined {
    if (this.rids) {
      const i = this.findIndex(rid);
      return i >= 0 ? this.materialize(i) : undefined;
    }
    return this._records?.get(rid >>> 0);
  }
}

export function ridHex(rid: number): string { return (rid >>> 0).toString(16).padStart(8, '0'); }
