/**
 * Protocol 03 view lists from the server, parsed entry by entry with per-object schemas (replacing Stage 2's byte
 * search). Layouts are mxo-hd's writers (read-only reference): ObjectManager.GenerateCreationPacket,
 * ServerPackets.sendDeleteViewPacket / SpawnMobView / SendNpcUpdate*, WorldServer.BuildViewUpdate,
 * SelfViewUpdate.ToForwardedUpdate, AnimationPackets, PlayerViewAttributes, Mob.BuildHitUpdate, ObjectStates,
 * CombatPackets.BuildSelfPositionHandoff / BuildNpcRangedShot.
 *
 * A list is a run of entries `<view u16> <data>` (the proxy strips the closing view id 0). The data has no length, so
 * each entry is read by the schema of the object behind the view:
 *
 *  - view 1, the master view: `01` delete (`u16 count, count x u16 view`), `0c`/`08` creation
 *    (`goid u16 [u32 static id if 08] spawn u8 cd ab <attributes> <view u16> 00`), `02` sized message
 *    (`u16 length incl. itself, body`, e.g. the combat view).
 *  - any other view: `<part mask u8>` then one part per set bit, lowest first. The parts depend on the class:
 *      PlayerCharacter (goid 12):  01 state, 02 attributes (another player: the update list; view 2: the own list)
 *      NPC_BASE (goid 599):        01 one byte (always 01 in retail), 02 state, 04 attributes (update list)
 *      world objects (doors, booths, computers..., schemas.ts OBJECT_GOIDS): 01 attributes by their class update list
 *  - attributes: groups of seven, a mask byte each (bit i = attribute 7g + i, 0x80 = another group follows), then
 *    the group's values. Creations put a count byte in front.
 *  - state (movement): `<flags>` then, in this order, 0x20 animation block, 0x01 stance u16, 0x10 a 7-byte block
 *    (NPC deaths: seq + 3 x u16; own view: nav record), 0x02 action u8, 0x04 yaw u8, 0x08 position 3 x f32.
 *    Own view (2): a u32 sim time in ms follows the position. 0x40 and 0x80 carry fields of unknown layout.
 *  - animation block: counter u8, kind u8, stance u8, action u8, [u16 if action 0x25], u16 ability context,
 *    [u32 target view+spawn if kind 01 or 02], [4 x f32 if kind 02].
 *
 * Objects without a built-in schema (doors, booths, subways…) are created from the proxy's creation events, which
 * the proxy decodes with the server's own definitions (`hints`): their attribute sizes are taken from the values.
 * An entry nothing can read stops the walk; the parser then resynchronises on the next creation or delete it can
 * prove (schema-valid and closed by `<view> 00`, or a delete of a known view), and reports the bytes it skipped.
 */
import { AttrList, NPC, OBJECT_CLASSES, OBJECT_GOIDS, PLAYER } from './schemas';

export const GOID_PLAYER = 12;
export const GOID_NPC = 599;
export const OWN_VIEW = 2;
export const MASTER_VIEW = 1;

export interface AnimBlock { counter: number; kind: number; stance: number; action: number; emote?: number; anim?: number; ability: number; target?: number; extra?: number[] }

export interface MoveState {
  flags: number;
  block?: AnimBlock;
  stance?: number;
  /** The 0x10 field, raw (7 bytes). */
  b10?: Uint8Array;
  action?: number;
  yaw?: number;
  pos?: [number, number, number];
  /** Own view: server sim time in ms after the position. */
  time?: number;
}

export type ViewEvent =
  | { type: 'create'; offset: number; length: number; view: number; goid: number; spawn: number; staticId?: number; attrs: Record<string, Uint8Array>; source: 'schema' | 'hint' }
  | { type: 'delete'; offset: number; length: number; views: number[] }
  | { type: 'update'; offset: number; length: number; view: number; goid: number; mask: number; state?: MoveState; attrs?: Record<string, Uint8Array>; npcByte?: number;
      /** The view's creation wasn't seen: the entry was read as this class because what follows it reads too. */
      guessed?: boolean;
      /** What a ViewContext.parts reader returned for a class views.ts has no schema for (e.g. the combat view). */
      parts?: unknown }
  | { type: 'sized'; offset: number; length: number };

/** A creation as the proxy decoded it (BrowserSession `creation` event): attribute values as hex, in definition order. */
export interface CreationHint { view: number; goid: number; spawn: number; attrs: Record<string, string> }

export interface ViewContext {
  /** The goid behind a view the client already has (from an earlier creation). */
  goidOf(view: number): number | undefined;
  /** Creations the proxy reported that haven't been matched to bytes yet, oldest first. Matched ones are removed. */
  hints?: CreationHint[];
  /**
   * Readers for the parts of classes without a built-in schema, by goid (Stage 6: ILCombatHandler, goid 55, in
   * src/net/combat.ts). Called with the list, the offset just past the part mask, and the mask; returns the offset
   * after the entry and the decoded value, or throws.
   */
  parts?: Record<number, PartsReader>;
}

export type PartsReader = (list: Uint8Array, at: number, mask: number) => { end: number; value: unknown };

export interface ViewParse { events: ViewEvent[]; errors: { offset: number; reason: string }[]; skipped: number;
  /** Closing view ids (`00 00`) inside the section, read past: see parseViewList. */
  closings?: number }

export class ViewError extends Error {}
/** An update for a view whose creation this client never saw (e.g. it joined a stream already running). */
class UnknownView extends ViewError {}

const CREATION_LISTS: Record<number, AttrList> = { [GOID_PLAYER]: PLAYER.creation, [GOID_NPC]: NPC.creation };

/** The world-object class of a goid (doors, booths, computers…; generated from mxo-hd's definitions), if known. */
export function objectClass(goid: number): { id: number; name: string; creation: AttrList; update: AttrList } | null {
  const g = OBJECT_GOIDS[goid];
  if (!g || goid === GOID_PLAYER || goid === GOID_NPC) return null;
  const c = OBJECT_CLASSES[g[0]];
  return c ? { id: g[0], name: g[1], ...c } : null;
}

const creationList = (goid: number): AttrList | undefined => CREATION_LISTS[goid] ?? objectClass(goid)?.creation;

class Cursor {
  readonly dv: DataView;
  constructor(readonly b: Uint8Array, public o: number) { this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength); }
  need(n: number, what: string) { if (this.o + n > this.b.length) throw new ViewError(`${what} cut short`); }
  u8(what = 'byte') { this.need(1, what); return this.b[this.o++]; }
  u16(what = 'u16') { this.need(2, what); const v = this.dv.getUint16(this.o, true); this.o += 2; return v; }
  u32(what = 'u32') { this.need(4, what); const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  f32(what = 'f32') { this.need(4, what); const v = this.dv.getFloat32(this.o, true); this.o += 4; return v; }
  bytes(n: number, what = 'bytes') { this.need(n, what); const v = this.b.slice(this.o, this.o + n); this.o += n; return v; }
}

/** Attribute groups (no count byte) by a schema list. */
function readGroups(c: Cursor, list: AttrList, what: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (let g = 0; ; g++) {
    const h = c.u8(`${what} group mask`);
    for (let bit = 0; bit < 7; bit++) {
      if (!(h & (1 << bit))) continue;
      const a = list[g * 7 + bit];
      if (!a) throw new ViewError(`${what}: attribute ${g * 7 + bit} isn't in the schema (${list.length})`);
      out[a[0]] = c.bytes(a[1], a[0]);
    }
    if (!(h & 0x80)) break;
    if ((g + 1) * 7 >= list.length) throw new ViewError(`${what}: too many groups`);
  }
  return out;
}

/** Creation attributes: a count byte, then groups; the count must match what the groups carry. */
function readCreationAttrs(c: Cursor, list: AttrList): Record<string, Uint8Array> {
  const count = c.u8('attribute count');
  if (count === 0) return {};
  const attrs = readGroups(c, list, 'creation');
  if (Object.keys(attrs).length !== count) throw new ViewError(`creation: count ${count}, groups carry ${Object.keys(attrs).length}`);
  return attrs;
}

/** Creation attributes by a proxy hint: each set bit takes the next value, in order, at that value's size. */
function readCreationAttrsByHint(c: Cursor, hint: CreationHint): Record<string, Uint8Array> {
  const names = Object.keys(hint.attrs);
  const count = c.u8('attribute count');
  if (count !== names.length) throw new ViewError(`creation: count ${count}, the proxy decoded ${names.length}`);
  const out: Record<string, Uint8Array> = {};
  let k = 0;
  while (k < count) {
    const h = c.u8('creation group mask');
    for (let bit = 0; bit < 7; bit++) {
      if (!(h & (1 << bit))) continue;
      const name = names[k++];
      if (name === undefined) throw new ViewError('creation: more values than the proxy decoded');
      out[name] = c.bytes(hint.attrs[name].length >> 1, name);
    }
    if (!(h & 0x80)) break;
  }
  if (k !== count) throw new ViewError('creation: groups end before the count');
  return out;
}

function readState(c: Cursor, own: boolean): MoveState {
  const flags = c.u8('state flags');
  if (flags & 0xc0) throw new ViewError(`state flags ${flags.toString(16)}: 0x40/0x80 fields have no known layout`);
  const s: MoveState = { flags };
  if (flags & 0x20) {
    const counter = c.u8(), kind = c.u8(), stance = c.u8(), action = c.u8();
    const blk: AnimBlock = { counter, kind, stance, action, ability: 0 };
    if (action === 0x25) blk.emote = c.u16('emote');
    // [items] Action 0x29 plays an animation by id: a u32 before the ability context. The server's cast-time
    // animation (PlayerPackets.sendPlayerAnimation: `28 <ctr> 40 00 29 <anim u32> 00 01 <pos> <time> 00 00`, sent on
    // every ability with a casting time, and by ?playanim) — read without it, the position came out shifted (x 0).
    if (action === 0x29) blk.anim = c.u32('animation');
    blk.ability = c.u16('ability context');
    if (kind === 0x01 || kind === 0x02) blk.target = c.u32('animation target');
    if (kind === 0x02) blk.extra = [c.f32(), c.f32(), c.f32(), c.f32()];
    s.block = blk;
  }
  if (flags & 0x01) s.stance = c.u16('stance');
  if (flags & 0x10) s.b10 = c.bytes(7, '0x10 field');
  if (flags & 0x02) s.action = c.u8('action');
  if (flags & 0x04) s.yaw = c.u8('yaw');
  if (flags & 0x08) {
    s.pos = [c.f32('x'), c.f32('y'), c.f32('z')];
    if (!s.pos.every(Number.isFinite)) throw new ViewError('position is not finite');
    if (own) s.time = c.u32('own-view sim time');
  }
  return s;
}

/** Reads one entry at c.o; throws ViewError when it can't. */
function readEntry(c: Cursor, ctx: ViewContext, guessGoid?: number): ViewEvent {
  const offset = c.o;
  const view = c.u16('view id');
  if (view === 0) throw new ViewError('view id 0 inside the list');
  if (view === MASTER_VIEW) {
    const op = c.u8('master op');
    if (op === 0x01) {
      const n = c.u16('delete count');
      if (n === 0 || n > 64) throw new ViewError(`delete of ${n} views`);
      const views: number[] = [];
      for (let i = 0; i < n; i++) views.push(c.u16('deleted view'));
      return { type: 'delete', offset, length: c.o - offset, views };
    }
    if (op === 0x0c || op === 0x08) {
      const goid = c.u16('goid');
      const staticId = op === 0x08 ? c.u32('static id') : undefined;
      const spawn = c.u8('spawn id');
      if (c.u8() !== 0xcd || c.u8() !== 0xab) throw new ViewError('creation without cd ab');
      const at = c.o;
      const list = creationList(goid);
      let attrs: Record<string, Uint8Array> | undefined, source: 'schema' | 'hint' = 'schema';
      let newView = -1;
      if (list) {
        attrs = readCreationAttrs(c, list);
        newView = c.u16('created view');
        if (c.u8('creation end') !== 0) throw new ViewError('creation not closed by 00');
      } else {
        // Find the proxy's decode of it: same goid and spawn, values that fit, closed by <its view> 00.
        const hints = ctx.hints ?? [];
        for (let i = 0; i < hints.length && !attrs; i++) {
          const h = hints[i];
          if (h.goid !== goid || h.spawn !== spawn) continue;
          c.o = at;
          try {
            const a = readCreationAttrsByHint(c, h);
            if (c.u16() === h.view && c.u8() === 0) { attrs = a; newView = h.view; source = 'hint'; hints.splice(i, 1); }
          } catch (e) { if (!(e instanceof ViewError)) throw e; }
        }
        if (!attrs) throw new ViewError(`creation of goid ${goid}: no schema and no matching proxy decode`);
      }
      // A schema-parsed creation the proxy also reported: drop its hint so it can't be matched again.
      if (source === 'schema' && ctx.hints) {
        const i = ctx.hints.findIndex((h) => h.goid === goid && h.spawn === spawn && h.view === newView);
        if (i >= 0) ctx.hints.splice(i, 1);
      }
      return { type: 'create', offset, length: c.o - offset, view: newView, goid, spawn, staticId, attrs, source };
    }
    if (op === 0x02) {
      const len = c.u16('sized length');
      if (len < 2) throw new ViewError('sized message shorter than its length field');
      c.bytes(len - 2, 'sized message');
      return { type: 'sized', offset, length: c.o - offset };
    }
    throw new ViewError(`master view op ${op.toString(16)}`);
  }
  const goid = view === OWN_VIEW ? GOID_PLAYER : ctx.goidOf(view) ?? guessGoid;
  if (goid === undefined) throw new UnknownView(`update of unknown view ${view}`);
  const mask = c.u8('part mask');
  if (mask === 0) throw new ViewError('empty part mask');
  const ev: Extract<ViewEvent, { type: 'update' }> = { type: 'update', offset, length: 0, view, goid, mask };
  if (goid === GOID_PLAYER) {
    if (mask & ~0x03) throw new ViewError(`player part mask ${mask.toString(16)}`);
    if (mask & 0x01) ev.state = readState(c, view === OWN_VIEW);
    if (mask & 0x02) ev.attrs = readGroups(c, view === OWN_VIEW ? PLAYER.self : PLAYER.update, 'player attributes');
  } else if (goid === GOID_NPC) {
    if (mask & ~0x07) throw new ViewError(`NPC part mask ${mask.toString(16)}`);
    if (mask & 0x01) ev.npcByte = c.u8('NPC part 01');
    if (mask & 0x02) ev.state = readState(c, false);
    if (mask & 0x04) ev.attrs = readGroups(c, NPC.update, 'NPC attributes');
  } else if (ctx.parts?.[goid]) {
    let r: { end: number; value: unknown };
    try { r = ctx.parts[goid](c.b, c.o, mask); } catch (e) { throw e instanceof ViewError ? e : new ViewError(`goid ${goid}: ${(e as Error).message}`); }
    if (r.end <= c.o || r.end > c.b.length) throw new ViewError(`goid ${goid}: reader ended outside the list`);
    c.o = r.end;
    ev.parts = r.value;
  } else {
    const cls = objectClass(goid);
    if (!cls) throw new ViewError(`update of goid ${goid}: no schema for its class`);
    // World objects: part 01 only, the class's update list (a door's state: 01 80 02 <u32>).
    if (mask !== 0x01) throw new ViewError(`object part mask ${mask.toString(16)}`);
    ev.attrs = readGroups(c, cls.update, `goid ${goid} attributes`);
  }
  ev.length = c.o - offset;
  return ev;
}

/** Parses a whole 03 list (as the proxy forwards it: without the closing 00 00). */
export function parseViewList(section: Uint8Array, ctx: ViewContext): ViewParse {
  const out: ViewParse = { events: [], errors: [], skipped: 0 };
  const born = new Map<number, number>();
  const local: ViewContext = { hints: ctx.hints, parts: ctx.parts, goidOf: (v) => born.get(v) ?? ctx.goidOf(v) };
  const c = new Cursor(section, 0);
  const memo = new Map<number, boolean>();
  while (c.o < section.length) {
    const at = c.o;
    // A closing view id the proxy left in: a message that brought its own list end (mxo-hd's PlayerPackets.sendPlayerAnimation
    // ended with `00 00` before PR 1207; retail's cast animations end at the sim-time field), at the section's end or
    // batched with the same flush's other updates into one 03. Kept for older servers; the entries after it read as usual.
    if (section[at] === 0 && section[at + 1] === 0 && at + 2 <= section.length) { c.o = at + 2; out.closings = (out.closings ?? 0) + 1; continue; }
    try {
      let ev: ViewEvent;
      try { ev = readEntry(c, local); } catch (e) {
        if (!(e instanceof UnknownView)) throw e;
        const g = guess(section, at, local, 64, memo);
        if (!g) throw e;
        ev = g;
        c.o = at + g.length;
      }
      if (ev.type === 'create') born.set(ev.view, ev.goid);
      if (ev.type === 'delete') for (const v of ev.views) born.delete(v);
      out.events.push(ev);
    } catch (e) {
      if (!(e instanceof ViewError)) throw e;
      out.errors.push({ offset: at, reason: e.message });
      const next = resync(section, at + 1, local);
      out.skipped += next - at;
      c.o = next;
    }
  }
  return out;
}

/** Speculation order for views without a creation: NPCs are the commonest, then other players. */
const GUESSES = [GOID_NPC, GOID_PLAYER];

/**
 * Reads an update of an unknown view as each class in turn, keeping the first reading after which the list ends or
 * the next entry reads too (itself guessed, `depth` levels deep). Without that check a wrong class would misframe
 * everything after it.
 */
function guess(b: Uint8Array, at: number, ctx: ViewContext, depth: number, memo: Map<number, boolean>): Extract<ViewEvent, { type: 'update' }> | null {
  for (const g of GUESSES) {
    const c = new Cursor(b, at);
    let ev: ViewEvent;
    try { ev = readEntry(c, { goidOf: ctx.goidOf, hints: [], parts: ctx.parts }, g); } catch (e) { if (e instanceof ViewError) continue; throw e; }
    if (ev.type === 'update' && nextReads(b, c.o, ctx, depth, memo)) return { ...ev, guessed: true };
  }
  return null;
}

function nextReads(b: Uint8Array, at: number, ctx: ViewContext, depth: number, memo: Map<number, boolean>): boolean {
  if (at === b.length) return true;
  const known = memo.get(at);
  if (known !== undefined) return known;
  const r = nextReadsUncached(b, at, ctx, depth, memo);
  memo.set(at, r);
  return r;
}

function nextReadsUncached(b: Uint8Array, at: number, ctx: ViewContext, depth: number, memo: Map<number, boolean>): boolean {
  const c = new Cursor(b, at);
  try { readEntry(c, { goidOf: ctx.goidOf, hints: ctx.hints ? [...ctx.hints] : undefined, parts: ctx.parts }); return true; } catch (e) {
    if (!(e instanceof ViewError)) throw e;
    return e instanceof UnknownView && depth > 0 && guess(b, at, ctx, depth - 1, memo) !== null;
  }
}

/** The next offset where a creation or a delete of a known view can be read in full. */
function resync(b: Uint8Array, from: number, ctx: ViewContext): number {
  for (let i = from; i + 3 <= b.length; i++) {
    if (b[i] !== 0x01 || b[i + 1] !== 0x00) continue;
    const op = b[i + 2];
    if (op !== 0x01 && op !== 0x0c && op !== 0x08) continue;
    const c = new Cursor(b, i);
    // Don't let a trial consume hints: try on a copy.
    const trial: ViewContext = { goidOf: ctx.goidOf, hints: ctx.hints ? [...ctx.hints] : undefined, parts: ctx.parts };
    try {
      const ev = readEntry(c, trial);
      if (ev.type === 'delete' && !ev.views.every((v) => ctx.goidOf(v) !== undefined)) continue;
      return i;
    } catch (e) { if (!(e instanceof ViewError)) throw e; }
  }
  return b.length;
}

// ---------------------------------------------------------------- helpers for consumers

/** A creation's Position attribute (LtVector3d: 3 x f64). */
export function attrPosition(a: Uint8Array | undefined): [number, number, number] | null {
  if (!a || a.length !== 24) return null;
  const dv = new DataView(a.buffer, a.byteOffset, 24);
  return [dv.getFloat64(0, true), dv.getFloat64(8, true), dv.getFloat64(16, true)];
}

/** A fixed-size, NUL-padded string attribute (CharacterName). */
export function attrString(a: Uint8Array | undefined): string | null {
  if (!a) return null;
  let s = '';
  for (const ch of a) { if (ch === 0) break; s += String.fromCharCode(ch); }
  return s || null;
}

export function hintFrom(e: { view: number; goid: number; spawn: number; attrs: Record<string, string> }): CreationHint {
  return { view: e.view, goid: e.goid, spawn: e.spawn, attrs: e.attrs };
}
