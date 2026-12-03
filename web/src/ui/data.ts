/**
 * What the HUD reads from the user's install at runtime: display names (stringtable_client via the GOB's Info/InfoID),
 * icons (Info/IconID → .txa → canvas data URL) and the district maps (atlas.xml). Nothing is cached outside memory.
 */
import type { AssetStore } from '../assets';
import { parseTxa } from '../formats/txa';
import { Gob, GOB_PACK, abilityKey, type GobRecordInfo } from './install/gob';
import { AbilityFields } from './install/gob-fields';
import { gobTables } from './install/gob-tables';
import { loadSta, STA } from './install/sta';
import { parseAtlas, ATLAS_ROOT, pageContains, type AtlasPage } from './install/atlas';
import { txaToRgba } from './install/pixels';

export interface Named { name: string; icon?: string; description?: string; internal?: string; /** [s8social] GOB InvItem/VendorPrice and Complexity (items) */ price?: number; complexity?: number; /** GOB Tool/Range in metres (weapons, client.dll 0x621d0450). */ range?: number; /** GOB InvItem/GOCategoryID FourCC (weapons: 'IW*', client.dll 0x621d0640). */ category?: number }

export class GameData {
  strings: Map<number, string> | null = null;
  gob: Gob | null = null;
  atlas: AtlasPage[] = [];
  ready: Promise<void> = Promise.resolve();
  status = 'no install yet: names and icons appear once it is open';
  store: AssetStore | undefined;
  timings: Record<string, number> = {};
  private started = false;
  private icons = new Map<number, Promise<string | undefined>>();
  private images = new Map<number, Promise<HTMLCanvasElement | undefined>>();
  private fields: Promise<AbilityFields | null> | null = null;

  constructor(private getStore: () => AssetStore | undefined, private onReady: () => void) { this.ensure(); }

  /** Starts loading once the page has an install (it may open after the HUD is mounted). */
  ensure() {
    if (this.started) return;
    this.store = this.getStore();
    if (!this.store) return;
    this.started = true;
    this.status = 'loading install data…';
    this.ready = this.load().then(this.onReady, (e) => { this.status = 'install data unavailable: ' + (e as Error).message; this.onReady(); });
  }

  private async load() {
    const store = this.store!;
    let t = performance.now();
    this.strings = await loadSta(store, STA.client);
    this.timings.strings = Math.round(performance.now() - t);
    t = performance.now();
    try {
      this.atlas = parseAtlas(new TextDecoder().decode(await store.readPath('resource/interface/GUI/XML/atlas.xml')));
    } catch { this.atlas = []; }
    this.timings.atlas = Math.round(performance.now() - t);
    t = performance.now();
    // docs/PERF.md "Laptop load": the Info tables from an asset worker (install/gob-tables.ts), else parsed in Gob.open
    this.gob = await Gob.open(await store.fs.open(GOB_PACK), (await gobTables(store))?.info);
    this.timings.gob = Math.round(performance.now() - t);
    this.status = `install data: ${this.strings.size} strings, ${this.gob.index.size} game objects, ${this.atlas.length} map pages`;
  }

  str(id: number | undefined): string | undefined { return id ? this.strings?.get(id >>> 0) : undefined; }

  private async named(rec: GobRecordInfo | null, fallback: string): Promise<Named> {
    if (!rec) return { name: fallback };
    return { name: this.str(rec.infoId) ?? rec.name, internal: rec.name, description: this.str(rec.moreInfoId), icon: rec.iconId ? await this.icon(rec.iconId) : undefined, price: rec.price, complexity: rec.complexity, range: rec.range, category: rec.category };
  }

  async ability(id: number): Promise<Named> {
    this.ensure();
    await this.ready;
    return this.named(this.gob ? await this.gob.record(abilityKey(id)) : null, `ability ${id}`);
  }

  /**
   * An ability's named GOB fields (install/gob-fields.ts ABILITY_FIELDS), empty without an install. One reader for the
   * page: its attribute tables are walked once.
   */
  async abilityFields(id: number): Promise<Record<string, number>> {
    this.ensure();
    await this.ready;
    this.fields ??= this.store && this.gob ? this.store.fs.open(GOB_PACK).then((src) => new AbilityFields(src, this.gob!)) : null;
    const f = await this.fields;
    return f ? f.of(id) : {};
  }

  /** An item or tool's named GOB fields (install/gob-fields.ts ITEM_FIELDS + prerequisites), sharing the same reader. */
  async itemFields(goid: number): Promise<Record<string, number>> {
    this.ensure();
    await this.ready;
    this.fields ??= this.store && this.gob ? this.store.fs.open(GOB_PACK).then((src) => new AbilityFields(src, this.gob!)) : null;
    const f = await this.fields;
    return f ? f.ofGoid(goid) : {};
  }

  async item(goid: number): Promise<Named> {
    this.ensure();
    await this.ready;
    return this.named(this.gob ? await this.gob.record(goid) : null, `item ${goid}`);
  }

  /** A .txa icon as a PNG data URL (icons are 32×32 A8R8G8B8). */
  icon(rid: number): Promise<string | undefined> {
    let p = this.icons.get(rid);
    if (!p) {
      p = this.image(rid).then((c) => c?.toDataURL());
      this.icons.set(rid, p);
    }
    return p;
  }

  image(rid: number): Promise<HTMLCanvasElement | undefined> {
    let p = this.images.get(rid);
    if (!p) {
      p = (async () => {
        if (!this.store?.has(rid)) return undefined;
        const px = txaToRgba(parseTxa(await this.store.read(rid)));
        const c = document.createElement('canvas');
        c.width = px.width; c.height = px.height;
        c.getContext('2d')!.putImageData(new ImageData(px.rgba, px.width, px.height), 0, 0);
        return c;
      })().catch(() => undefined);
      this.images.set(rid, p);
    }
    return p;
  }

  districts() { return this.atlas.filter((p) => p.parent === ATLAS_ROOT); }
  /** The district page for a world position: the first district whose bounds hold it (Richland before Westview). */
  districtAt(x: number, z: number) { return this.districts().filter((p) => pageContains(p, x, z)).sort((a, b) => a.mapId - b.mapId)[0]; }
  neighbourhoodAt(x: number, z: number, district?: AtlasPage) {
    return this.atlas.filter((p) => p.parent !== ATLAS_ROOT && p.mapId !== ATLAS_ROOT && (!district || p.metr === district.metr) && pageContains(p, x, z));
  }
}
