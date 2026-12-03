import { ByteSource, InstallFS } from './vfs';
import { RezMap, RezRecord, REZ_FLAG_PACKED, ridHex } from './formats/rezmap';
import { reportAsset } from './platform/asset-health';

/** Resolves resource ids to bytes through rezmap.ltb and the .pkb packs of the user's install. */
export class AssetStore {
  private packs = new Map<string, Promise<ByteSource>>();
  bytesRead = 0;
  reads = 0;

  private constructor(readonly fs: InstallFS, readonly rez: RezMap) {}

  static async open(fs: InstallFS): Promise<AssetStore> {
    const src = await fs.open('rezmap.ltb');
    const rez = RezMap.parse(await src.read(0, src.size));
    return new AssetStore(fs, rez);
  }

  has(rid: number): boolean { return typeof this.rez.has === 'function' ? this.rez.has(rid) : this.rez.get(rid) !== undefined; }

  record(rid: number): RezRecord {
    const r = this.rez.get(rid);
    if (!r) throw new Error(`resource ${ridHex(rid)} is not in rezmap.ltb`);
    return r;
  }

  async read(rid: number): Promise<Uint8Array> {
    const r = this.record(rid);
    // docs/PERF.md "Hosted load": a host that serves each record as a (compressed) file; when it can't (missing, an
    // error, the wrong size), the record comes from its pack in the raw install, and if that fails too it's reported
    const hosted = r.flags & REZ_FLAG_PACKED ? this.fs.readRecord?.(rid) : null;
    if (hosted) {
      const data = await hosted;
      if (data && data.length === r.size) { this.bytesRead += data.length; this.reads++; return data; }
      if (data) reportAsset('fallback', `rec/${ridHex(rid)}`, `host sent ${data.length} bytes, rezmap says ${r.size}`);
      try { return await this.readPacked(r); } catch (e) { reportAsset('failed', `resource ${ridHex(rid)} (${r.pack})`, e); throw e; }
    }
    return this.readPacked(r);
  }

  private async readPacked(r: RezRecord): Promise<Uint8Array> {
    const rid = r.rid;
    let src: ByteSource;
    if (r.flags & REZ_FLAG_PACKED) {
      const name = r.pack!;
      let p = this.packs.get(name);
      if (!p) { p = this.fs.open('packmaps/' + name); this.packs.set(name, p); }
      src = await p;
    } else {
      // Loose records' path components omit the leading "resource/" (e.g. environment/calendar/clearday.tsec).
      src = await this.fs.open(r.path!).catch(() => this.fs.open('resource/' + r.path!));
      const data = await src.read(0, src.size);
      this.bytesRead += data.length; this.reads++;
      return data;
    }
    if (r.offset + r.size > src.size) throw new Error(`resource ${ridHex(rid)} overruns ${r.pack}`);
    const data = await src.read(r.offset, r.size);
    this.bytesRead += data.length; this.reads++;
    return data;
  }

  /**
   * The environment material library. Prefer a real index entry; otherwise read the MLIB that follows
   * alt_materials.mla in the same pack (see ENV_MATERIALS_RID). Falls back to alt_materials.mla alone.
   */
  async readMaterialLibraries(): Promise<Uint8Array[]> {
    const ENV = 0x04000000, ALT = 0x22000077;
    if (this.has(ENV)) return [await this.read(ENV), await this.read(ALT)];
    const alt = this.record(ALT);
    const out: Uint8Array[] = [];
    if (alt.pack) {
      const src = await this.fs.open('packmaps/' + alt.pack);
      const at = alt.offset + alt.size;
      const head = await src.read(at, 32);
      if (head.length === 32 && head[0] === 0x4d && head[1] === 0x4c && head[2] === 0x49 && head[3] === 0x42) {
        const size = new DataView(head.buffer, head.byteOffset).getUint32(4, true) + 32;
        if (at + size <= src.size) { out.push(await src.read(at, size)); this.bytesRead += size; }
      }
    }
    out.push(await this.read(ALT));
    return out;
  }

  /** Read a loose file by path (for .metr worlds, which are not in the rezmap). */
  async readPath(path: string): Promise<Uint8Array> {
    const src = await this.fs.open(path);
    const data = await src.read(0, src.size);
    this.bytesRead += data.length; this.reads++;
    return data;
  }
}
