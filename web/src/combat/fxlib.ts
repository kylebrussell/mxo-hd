/**
 * The client's effect database (`resource/fx/fx_packed.fxb`, rid 0x22000026, 7 MB) loaded once and shared by the FX
 * renderer (src/render/fx.ts) and the combat audio (src/audio/combat-audio.ts): the index and names are parsed at load
 * (about 170 ms), records are decoded on first use and cached. See docs/STAGE6.md section 4.
 */
import type { AssetStore } from '../assets';
import { FX_PACKED_RID, FxEffect, FxNameIndex, FxPack, fxRecordBytes, parseFxPack, parseFxRecord, splitFxName } from '../formats/fxb';

export class FxLibrary {
  readonly names: FxNameIndex;
  private cache = new Map<number, FxEffect | null>();
  /** Ids that failed to decode, with the reason (diagnostics). */
  readonly failures = new Map<number, string>();

  constructor(readonly pack: FxPack, readonly bytes: Uint8Array) {
    this.names = new FxNameIndex(pack.names);
  }

  static async load(store: AssetStore): Promise<FxLibrary> {
    const bytes = await store.read(FX_PACKED_RID);
    return new FxLibrary(parseFxPack(bytes), bytes);
  }

  has(id: number): boolean { return this.pack.records.has(id >>> 0); }

  /** The effect's short name (`fx_handcombat_Hit_MF`), if the pack names it. */
  name(id: number): string | undefined {
    const full = this.pack.names.get(id >>> 0);
    return full ? splitFxName(full).name : undefined;
  }

  /** The decoded effect, or undefined if the id isn't in the pack or doesn't decode. */
  effect(id: number): FxEffect | undefined {
    id >>>= 0;
    const hit = this.cache.get(id);
    if (hit !== undefined) return hit ?? undefined;
    let fx: FxEffect | null = null;
    const rec = fxRecordBytes(this.pack, this.bytes, id);
    if (rec) {
      try { fx = parseFxRecord(rec, id, this.pack.names.get(id)); } catch (e) { this.failures.set(id, (e as Error).message); }
    }
    this.cache.set(id, fx);
    return fx ?? undefined;
  }

  /** First effect id with this name (case-insensitive, see FxNameIndex). */
  find(name: string): number | undefined { return this.names.find(name)[0]; }
}
