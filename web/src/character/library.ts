import { AssetStore } from '../assets';
import { parseAna } from '../formats/ana';
import { AnimTable, clipNames, parseAnimTable, resolveClip } from '../formats/animtbl';
import { MgaLod, parseMga } from '../formats/mga';
import { MoaNode, MoaPart, parseMoa } from '../formats/moa';
import { CATEGORY_COLOR, RSI_FIELDS, RSI_LIBRARY_RID, RsiComponent, RsiLibrary, RsiValues, conditionHolds, decodeRsi, parseRsiLibrary } from '../formats/rsil';
import { Skeleton, parseSkeleton } from '../formats/ska';
import { ridHex } from '../formats/rezmap';
import { Clip, bindClip } from './animation';
import { CharacterMaterials, MaterialTraits } from './material';
import { Rig } from './rig';

/** The default animation table every player and most NPC models name. */
export const ANIMATIONS_TBL_RID = 0x2400002d;

export interface CharacterPiece {
  /** Mesh rid, for debugging. */
  mesh: number;
  lod: MgaLod;
  /** Rig bone indices, 4 per vertex. */
  joints: Uint16Array;
  material: {
    token: string;
    traits: MaterialTraits;
    base: number;
    cmap: number;
    decal: number;
    /** CMC1 tint (rgb) used by colour-modulated materials. */
    tint: [number, number, number];
  };
}

export interface CharacterModel {
  name: string;
  rig: Rig;
  skeleton: number;
  animGroups: number[];
  pieces: CharacterPiece[];
  /** Texture bytes (.txa) by rid, for the renderer to upload. */
  textures: Map<number, Uint8Array>;
  /** Bind-pose bounds in model space; model space has Y up and its origin near hip height. */
  min: [number, number, number];
  max: [number, number, number];
  /** Add to an entity's ground position to stand the model on it: -min.y. */
  groundOffset: number;
  /** Clip names this model resolves through its animation groups. */
  clips: string[];
  /** Where the model came from: { moa } or { rsi }. */
  source: { moa?: number; rsi?: RsiValues };
  /** Notes about what was approximated or skipped while assembling. */
  notes: string[];
  /** Resolve and bind a clip by name for this model (cached by the library). */
  loadClip(name: string): Promise<Clip | undefined>;
}

/**
 * Child skeletons the NPC .moa files hang off each player body (scan of all 4,281 models: e.g. 302 small_female
 * models carry Head@5 -> Female_Head, LHand@9 -> SFLhand, RHand@13 -> SFRhand, offsets zero). Player looks from the
 * RSI library name only the body, so the same children are attached here. Keyed by body skeleton rid.
 */
export const BODY_CHILDREN: Record<number, { head: number; left: number; right: number }> = {
  0x2400000a: { head: 0x240006da, left: 0x240000b7, right: 0x240000bb }, // big_female
  0x2400001e: { head: 0x240006da, left: 0x240000c2, right: 0x240000c7 }, // muscular_female
  0x2400012d: { head: 0x240006da, left: 0x240000ef, right: 0x24000101 }, // small_female
  0x24000134: { head: 0x2400078f, left: 0x2400012a, right: 0x24000120 }, // small_male
  0x30000062: { head: 0x2400078f, left: 0x400000fb, right: 0x2400011b }, // big_male
  0x3a00010f: { head: 0x2400078f, left: 0x240000cb, right: 0x240000cf }, // muscular_male
};
const ATTACH = { head: ['Head'], left: ['Left_hand', 'L_Hand', 'LHand'], right: ['Right_hand', 'R_Hand', 'RHand'] };

/**
 * docs/PERF.md frame round 26: a record's raw bytes stay shared while anything still holds them (a model's textures),
 * and the most recent `RECENT_BYTES` of them stay for re-reads (a clip bound to another rig, the next model of a
 * crowd); the rest go once parsed, since the parsed forms (skeletons, meshes, clips, tables) have their own caches.
 * `&charbytes=0` (setCharacterBytesKept(false)) keeps every record's bytes for the session, as before (A/B).
 */
export const RECENT_BYTES = 4 << 20;
let keepAllBytes = false;
export function setCharacterBytesKept(all: boolean): void { keepAllBytes = all; }

/** Record bytes by rid: in-flight reads shared, live ones reused through weak references, the recent ones held. */
export class RecordBytes {
  private inflight = new Map<number, Promise<Uint8Array>>();
  private weak = new Map<number, WeakRef<Uint8Array>>();
  private recent = new Map<number, Uint8Array>();
  private recentBytes = 0;
  private all: Map<number, Promise<Uint8Array>> | null;
  private gone = typeof FinalizationRegistry === 'function'
    ? new FinalizationRegistry<number>((rid) => { if (!this.weak.get(rid)?.deref()) this.weak.delete(rid); }) : null;

  constructor(private load: (rid: number) => Promise<Uint8Array>, readonly budget = RECENT_BYTES, keepAll = keepAllBytes) {
    this.all = keepAll || typeof WeakRef !== 'function' ? new Map() : null;
  }

  read(rid: number): Promise<Uint8Array> {
    if (this.all) {
      let p = this.all.get(rid);
      if (!p) { p = this.load(rid); this.all.set(rid, p); }
      return p;
    }
    const held = this.recent.get(rid);
    if (held) { this.recent.delete(rid); this.recent.set(rid, held); return Promise.resolve(held); }
    const live = this.weak.get(rid)?.deref();
    if (live) { this.hold(rid, live); return Promise.resolve(live); }
    let p = this.inflight.get(rid);
    if (!p) {
      p = this.load(rid).then((b) => {
        this.weak.set(rid, new WeakRef(b));
        this.gone?.register(b, rid);
        this.hold(rid, b);
        return b;
      });
      const q = p;
      this.inflight.set(rid, q);
      q.then(() => this.inflight.delete(rid), () => this.inflight.delete(rid));
    }
    return p;
  }

  private hold(rid: number, b: Uint8Array) {
    if (this.recent.has(rid)) return;
    this.recent.set(rid, b); this.recentBytes += b.byteLength;
    for (const [k, v] of this.recent) {
      if (this.recentBytes <= this.budget || k === rid) break;
      this.recent.delete(k); this.recentBytes -= v.byteLength;
    }
  }

  /** What is strongly held here (tests, docs/PERF.md). */
  stats() {
    if (this.all) return { mode: 'all' as const, records: this.all.size };
    let live = 0;
    for (const w of this.weak.values()) if (w.deref()) live++;
    return { mode: 'recent' as const, records: this.recent.size, bytes: this.recentBytes, live, inflight: this.inflight.size };
  }
}

/**
 * Loads and caches characters from the user's install: NPC models from a .moa rid, players from RSI values,
 * animation clips by name.
 */
export class CharacterLibrary {
  private bytes: RecordBytes;
  private skeletons = new Map<number, Promise<Skeleton>>();
  private meshes = new Map<number, Promise<MgaLod | undefined>>();
  private clipCache = new Map<string, Promise<Clip | undefined>>();
  private tables = new Map<number, Promise<AnimTable>>();
  private rsiLib?: Promise<RsiLibrary>;
  /** Material tokens -> decoded render styles (shared MaterialDesc, src/render/material.ts). */
  private materials: CharacterMaterials;

  constructor(readonly store: AssetStore) {
    this.materials = new CharacterMaterials(store);
    this.bytes = new RecordBytes((rid) => store.read(rid));
  }

  read(rid: number): Promise<Uint8Array> { return this.bytes.read(rid); }
  /** docs/PERF.md frame round 26 */
  bytesStats() { return this.bytes.stats(); }

  table(rid = ANIMATIONS_TBL_RID): Promise<AnimTable> {
    let p = this.tables.get(rid);
    if (!p) { p = this.read(rid).then(parseAnimTable); this.tables.set(rid, p); }
    return p;
  }

  rsiLibrary(): Promise<RsiLibrary> {
    if (!this.rsiLib) this.rsiLib = this.read(RSI_LIBRARY_RID).then(parseRsiLibrary);
    return this.rsiLib;
  }

  skeleton(rid: number): Promise<Skeleton> {
    let p = this.skeletons.get(rid);
    if (!p) { p = this.read(rid).then(parseSkeleton); this.skeletons.set(rid, p); }
    return p;
  }

  private mesh(rid: number): Promise<MgaLod | undefined> {
    let p = this.meshes.get(rid);
    if (!p) {
      p = this.store.has(rid) ? this.read(rid).then((b) => parseMga(b).lods[0]) : Promise.resolve(undefined);
      this.meshes.set(rid, p);
    }
    return p;
  }

  /** An NPC (or any) model from its .moa rid; an NPC's RSI attribute is this rid. */
  async loadMoa(rid: number): Promise<CharacterModel> {
    const root = parseMoa(await this.read(rid));
    // docs/PERF.md frame round 30: every record of the tree asked for at once (the walk below awaits them in order)
    this.prefetchTree(root);
    const rig = new Rig();
    const notes: string[] = [];
    const pieces: CharacterPiece[] = [];
    const addNode = async (n: MoaNode, parentBone: number) => {
      let base = rig.bones.length;
      if (n.skeleton && this.store.has(n.skeleton)) {
        base = rig.addSkeleton(await this.skeleton(n.skeleton), n.skeleton, parentBone, n.position, n.rotation);
      } else {
        base = rig.addPseudoBone(n.name || 'root', parentBone);
        if (n.skeleton) notes.push(`skeleton ${ridHex(n.skeleton)} missing`);
      }
      for (const p of n.parts) {
        const piece = await this.piece(p, rig, base, notes);
        if (piece) pieces.push(piece);
      }
      for (const c of n.children) {
        const pb = c.parentBone >= 0 ? base + c.parentBone : base;
        await addNode(c, Math.min(pb, rig.bones.length - 1));
      }
    };
    await addNode(root, -1);
    return this.finish(root.name || ridHex(rid), rig, root.skeleton, root.animGroups, pieces, notes, { moa: rid });
  }

  /** A player model from RSI values or the raw RSIDescription attribute bytes. */
  async loadRsi(input: RsiValues | Uint8Array): Promise<CharacterModel> {
    const lib = await this.rsiLibrary();
    const v = input instanceof Uint8Array ? decodeRsi(input, { male: lib.male.bitWidths, female: lib.female.bitWidths }) : input;
    const sex = v.sex ? lib.female : lib.male;
    const bodies = sex.bodies.filter((b) => b.id);
    const body = bodies[v.body] ?? bodies[0];
    const notes: string[] = [];
    if (!bodies[v.body]) notes.push(`body ${v.body} out of range, using ${body.name}`);
    const rig = new Rig();
    rig.addSkeleton(await this.skeleton(body.model.skeleton), body.model.skeleton);
    // Head and hand pieces are authored in their child skeleton's space (around the origin): attach those
    // skeletons to the body's Head / hand bones on first use, or a pseudo-bone if the body is not in the table.
    const kids = BODY_CHILDREN[body.model.skeleton];
    const attached: Partial<Record<keyof typeof ATTACH, Promise<number>>> = {};
    const child = (k: keyof typeof ATTACH): Promise<number> => {
      attached[k] ??= (async () => {
        const at = ATTACH[k].map((n) => rig.find(n)).find((i) => i >= 0) ?? 0;
        const rid = kids?.[k];
        if (rid && this.store.has(rid)) return rig.addSkeleton(await this.skeleton(rid), rid, at);
        notes.push(`no ${k} skeleton for ${body.name}: rigid on its bone`);
        return rig.addPseudoBone(k + 'Space', at);
      })();
      return attached[k]!;
    };
    // Choose one component per category, then the variant whose condition matches the other choices.
    const chosen: { cat: number; comp: RsiComponent }[] = [];
    const tags: Record<string, string> = {};
    lib.categories.forEach((cat, i) => {
      const items = sex.items[i] ?? [];
      const value = v[RSI_FIELDS[i]] ?? 0;
      const item = items[value] ?? items[0];
      if (!item) return;
      const comp = cat.components.find((c) => c.id === item.id && c.body === body.id);
      if (!comp) { if (items.length) notes.push(`${cat.name} ${item.name}: no record for ${body.name}`); return; }
      chosen.push({ cat: i, comp });
      tags[cat.name] = comp.tag;
    });
    const looks: { cat: number; comp: RsiComponent; variant: RsiComponent['variants'][number]; parts: MoaPart[] }[] = [];
    for (const { cat, comp } of chosen) {
      const variant = comp.variants.find((x) => x.condition.trim() && conditionHolds(x.condition, tags))
        ?? comp.variants.find((x) => !x.condition.trim()) ?? comp.variants[0];
      if (!variant) continue;
      const colorField = CATEGORY_COLOR[lib.categories[cat].name];
      const copt = colorField && comp.colors.length ? comp.colors[v[colorField]] : undefined;
      looks.push({ cat, comp, variant, parts: variant.parts.map((p) => (copt && p.flags & 2 ? mergeMaterial(p, copt) : p)) });
    }
    // docs/PERF.md frame round 30: the look's meshes, child skeletons, materials and textures asked for at once; before,
    // each was awaited in turn, one round trip after another (~25 for a player, ~2 s of the select line-up at 50 ms)
    if (kids) for (const r of Object.values(kids)) if (r && this.store.has(r)) quiet(this.skeleton(r));
    for (const l of looks) for (const part of l.parts) this.prefetchPart(part);
    const pieces: CharacterPiece[] = [];
    for (const { cat, comp, variant, parts } of looks) {
      for (const part of parts) {
        const lod = await this.mesh(part.mesh);
        if (!lod) { notes.push(`${lib.categories[cat].name} ${comp.name} [${variant.name}]: mesh ${ridHex(part.mesh)} missing`); continue; }
        const catName = lib.categories[cat].name;
        let base = 0;
        if (catName === 'HEAD' && lod.kind === 5) base = await child('head');
        // Hand-space pieces sit near the origin; left-hand fingers point to +z, right-hand ones to -z.
        else if (inHandSpace(lod)) base = await child(centroid(lod, 2) >= 0 ? 'left' : 'right');
        const piece = await this.piece(part, rig, base, notes, lod);
        if (piece) pieces.push(piece);
      }
    }
    return this.finish(`${sex === lib.female ? 'female' : 'male'} ${body.name}`, rig, body.model.skeleton, body.model.animGroups, pieces, notes, { rsi: v });
  }

  private async piece(p: MoaPart, rig: Rig, base: number, notes: string[], lod?: MgaLod, rigidBone?: number): Promise<CharacterPiece | undefined> {
    lod ??= await this.mesh(p.mesh);
    if (!lod) { notes.push(`mesh ${ridHex(p.mesh)} missing`); return undefined; }
    const traits = await this.materials.traits(p.library, p.material);
    if (traits.hidden) return undefined;
    const joints = new Uint16Array(lod.joints.length);
    const max = rig.bones.length - 1;
    for (let i = 0; i < joints.length; i++) joints[i] = rigidBone !== undefined ? rigidBone : Math.min(max, base + lod.joints[i]);
    const c = p.params.CMC1 ?? [1, 1, 1, 1];
    return {
      mesh: p.mesh,
      lod,
      joints,
      material: { token: p.material, traits, ...this.partTextures(p), tint: [c[0], c[1], c[2]] },
    };
  }

  /** A part's texture records (0 for none, or one the install doesn't have). */
  private partTextures(p: MoaPart): { base: number; cmap: number; decal: number } {
    const tex = (slot: string) => { const r = p.textures[slot] ?? 0; return r && this.store.has(r) ? r : 0; };
    return { base: tex('BASE'), cmap: tex('CMAP'), decal: tex('DECL') || tex('DCL2') };
  }

  /**
   * docs/PERF.md frame round 30: starts reading what a part will need (its mesh, its material, then its textures unless
   * the material hides it), so the assembly's awaits find them in flight. Each is cached as before; nothing is parsed
   * twice, and a part the assembly then skips costs at most its own records.
   */
  private prefetchPart(p: MoaPart) {
    quiet(this.mesh(p.mesh));
    quiet(this.materials.traits(p.library, p.material).then((t) => {
      if (t.hidden) return;
      const { base, cmap, decal } = this.partTextures(p);
      for (const r of [base, cmap, decal]) if (r) quiet(this.read(r));
    }));
  }

  /** frame round 30: a .moa tree's skeletons and parts, asked for at once. */
  private prefetchTree(n: MoaNode) {
    if (n.skeleton && this.store.has(n.skeleton)) quiet(this.skeleton(n.skeleton));
    for (const p of n.parts) this.prefetchPart(p);
    for (const c of n.children) this.prefetchTree(c);
  }

  private async finish(name: string, rig: Rig, skeleton: number, animGroups: number[], pieces: CharacterPiece[], notes: string[], source: CharacterModel['source']): Promise<CharacterModel> {
    // frame round 30: all at once (most are already in flight), kept in the order the pieces name them
    void this.table();
    const rids = [...new Set(pieces.flatMap((p) => [p.material.base, p.material.cmap, p.material.decal]).filter((r) => r))];
    const got = await Promise.all(rids.map((r) => this.read(r)));
    const textures = new Map<number, Uint8Array>(rids.map((r, i) => [r, got[i]]));
    // Bind-pose bounds through the palette, so pieces on hand pseudo-bones land in body space.
    const pal = rig.palette(rig.globals(rig.bindPose().t, rig.bindPose().q));
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const p of pieces) {
      const P = p.lod.positions;
      for (let v = 0; v < p.lod.vertexCount; v++) {
        const j = p.joints[v * 4] * 16;
        const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
        const w = [pal[j] * x + pal[j + 4] * y + pal[j + 8] * z + pal[j + 12], pal[j + 1] * x + pal[j + 5] * y + pal[j + 9] * z + pal[j + 13], pal[j + 2] * x + pal[j + 6] * y + pal[j + 10] * z + pal[j + 14]];
        for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], w[k]); max[k] = Math.max(max[k], w[k]); }
      }
    }
    if (!pieces.length) { min.fill(0); max.fill(0); }
    const table = await this.table();
    const model: CharacterModel = { name, rig, skeleton, animGroups, pieces, textures, min, max, groundOffset: -min[1], clips: clipNames(table, animGroups), source, notes,
      loadClip: (clip) => this.clip(model, clip) };
    return model;
  }

  /** Resolve and bind a clip by name for a model (through its animation groups, then "shared"). */
  clip(model: CharacterModel, name: string): Promise<Clip | undefined> {
    const key = `${model.skeleton}|${model.animGroups.join(',')}|${model.rig.bones.length}|${name}`;
    let p = this.clipCache.get(key);
    if (!p) {
      p = (async () => {
        const table = await this.table();
        const rid = resolveClip(table, name, model.animGroups);
        if (rid === undefined || !this.store.has(rid)) return undefined;
        return bindClip(name, parseAna(await this.read(rid)), model.rig);
      })();
      this.clipCache.set(key, p);
    }
    return p;
  }
}

/** A prefetch nobody awaits yet: its failure surfaces where the assembly awaits the same cached promise. */
function quiet(p: Promise<unknown>) { p.catch(() => {}); }

function mergeMaterial(p: MoaPart, c: MoaPart): MoaPart {
  const textures = { ...p.textures };
  for (const [k, v] of Object.entries(c.textures)) if (v) textures[k] = v;
  // Colour options with library 0 / material '0000' keep the part's material and only change textures and colours.
  const keep = !c.library || c.material === '0000' || !c.material.trim();
  return { ...p, library: keep ? p.library : c.library, material: keep ? p.material : c.material, textures, params: { ...p.params, ...c.params } };
}

/**
 * Hand-skeleton space: every vertex within 30 units of the origin (body-space arm and hand meshes are 20-60 units out)
 * and skinned to finger bones (indices 4-15 of the 18-bone hand skeleton, never a pelvis/leg bone index >= 18).
 */
function inHandSpace(l: MgaLod): boolean {
  let m = 0;
  for (let i = 0; i < l.positions.length; i++) m = Math.max(m, Math.abs(l.positions[i]));
  return m < 30 && l.bones.every((b) => b < 18) && l.bones.some((b) => b >= 4 && b <= 15);
}
function centroid(l: MgaLod, axis: number): number {
  let s = 0;
  for (let v = 0; v < l.vertexCount; v++) s += l.positions[v * 3 + axis];
  return s / Math.max(1, l.vertexCount);
}
