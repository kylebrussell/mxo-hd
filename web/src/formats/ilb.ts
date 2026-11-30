import { Reader } from './bin';
import { Chunk, chunkRoot, readChunks } from './chunk';

/**
 * Interlock choreography databases: `.ilb` (one per source sheet), `interlock_master.ilmb` (all sheets compiled into
 * one resource) and `interlock_master.ildb` (the manifest listing the sheets).
 *
 * Evidence (client 7.6005 `client.dll`, image base 0x62000000):
 *  - DB loader 62649920: walks root `GRP ` chunks, reads `NAME` and every `MOVE` under `DATA`, creates a 0x40-byte move,
 *    loads it with 6264e7e0, then 62649a4a stores the per-resource counter (initial value 255 at 629ccb84) as the move
 *    ID (+0x38) and the database resource ID (+0x3c). Load-by-rid 62649f70 resets the counter for that rid.
 *  - Move loader 6264e7e0: `DATA` (name, u32 flags +0x18, u16 duration ms -> seconds +0x0c), `GRID` (three 64-bit
 *    bitsets +0x1c/+0x24/+0x2c), `RULS` (62656ce0), `AGGR` / `DEFE` (track events via 6264e5d0, fighter 0 / 1).
 *  - Track-event factory 6264e5d0 / 62651620: every event starts with u16 time in ms (stored as seconds); the tag picks the
 *    command class (vtable +0x0c is the loader, +0x1c returns the class name).
 *  - Combat master selection: console variable `ILCombatDatabaseMasterID` defaults to 0x24000b8b (62829c10); when set
 *    the client loads only the master (625f63ea). autoexec.cfg sets `ILCombatDatabaseListRezID = 0x58000070` and
 *    `ILMovementDatabaseListRezID = 0x3a0000dd` (the `.ildb` manifests).
 * All integers little-endian. See docs/STAGE6.md for the census numbers and per-field confidence.
 */

// ------------------------------------------------------------------------------------------------ types

/** Header of an ILDB chunk file (the generic Monolith 32-byte chunk header). */
export interface IldbHeader {
  /** File size - 32 (verified on all 1,526 ILDB resources). */
  size: number;
  /** Number of root `GRP ` chunks (verified on all 1,526). */
  groupCount: number;
  /** 0x01000012 in every shipped file. */
  version: number;
  /** 0xdabeef02 chunk-file magic. */
  magic: number;
}

export interface Ildb {
  header: IldbHeader;
  groups: IlGroup[];
  /** All moves in file order (the order the client numbers them). */
  moves: IlMove[];
}

/** A `GRP ` chunk: `NAME` (u16 length + latin1) and `DATA` (one `MOVE` node per move). */
export interface IlGroup {
  index: number;
  /** Full name, e.g. "KS vs KD:Hit:HH" or "Stand Transitions:To KungFuAbility". */
  name: string;
  /** `name` split on ':'. */
  path: string[];
  /** Parsed "<style><tactic> vs <style><tactic>" prefix, when the name has one. */
  exchange?: IlExchangeKey;
  /** Trailing two-letter result code (H = hit, M = miss for aggressor then defender), e.g. "HM". Inferred from names. */
  resultCode?: string;
  moves: IlMove[];
  /** The whole GRP chunk including its 12-byte chunk header (for byte comparisons with the master). */
  raw: Uint8Array;
}

export interface IlExchangeKey {
  /** The group is from a "Short XX vs YY" sheet (single-segment exchanges). */
  short: boolean;
  aggressor: { style: string; tactic: string };
  defender: { style: string; tactic: string };
  /** Normalised "SS vs SP". */
  key: string;
}

export interface IlMove {
  /** Index in file order within the database. */
  index: number;
  /** Client move ID, set by assignMoveIds() (255 + index for a database loaded by rid). */
  id?: number;
  groupIndex: number;
  groupName: string;
  name: string;
  /** u32 at DATA end-6 (client +0x18). See MOVE_FLAGS. */
  flags: number;
  flagInfo: IlMoveFlags;
  /** u16 at DATA end-2, milliseconds (client divides by 1000 into +0x0c). */
  durationMs: number;
  grid: IlGrid;
  rules: IlRules;
  /** `AGGR` track (client fighter 0, list +0x10). */
  aggressor: IlEvent[];
  /** `DEFE` track (client fighter 1, list +0x14). */
  defender: IlEvent[];
  /** Child chunks other than DATA/GRID/RULS/AGGR/DEFE (none in the shipped data). */
  extra: { tag: string; raw: Uint8Array }[];
  /** Bytes after the name/flags/duration in DATA (none in the shipped data). */
  dataExtra?: Uint8Array;
  raw: Uint8Array;
}

/**
 * `GRID`: 24 bytes = three 64-bit bitsets (each read as two u32 halves, low first) stored at move +0x1c/+0x24/+0x2c.
 * The client loads them verbatim; what consumes them is not traced. Data: set 0 is non-zero on 98% of moves with a
 * compact cluster of bits (wider for "strafing"/"moving" variants), set 1 is non-zero only on Wall Kick moves, set 2
 * is always zero. Inferred: an 8x8 occupancy grid of space the move needs free (0) / needs blocked (1, the wall).
 */
export interface IlGrid {
  /** Six u32 words as stored. */
  words: number[];
  sets: [bigint, bigint, bigint];
}

/** Move flag bits. Names for bits 0..12 are the client's own table (62651d40, 13 strings at 628ea0a8..628ea164). */
export const MOVE_FLAGS = {
  AHITS_DMISSES: 0x1,
  AMISSES_DHITS: 0x2,
  AMISSES_DMISSES: 0x4,
  AHITS_DHITS: 0x8,
  SHORT_MOVE: 0x10,
  DRAW: 0x20,
  FINISHING_MOVE: 0x40,
  HYPERDODGE: 0x80,
  SPECIAL_MOVE: 0x100,
  WITHDRAW: 0x200,
  KILLING_MOVE: 0x400,
  OPPORTUNITY_ATTACK: 0x800,
  FINISHING_MOVE_BOTH: 0x1000,
  /**
   * Not in the client's name table. Set on every non-exchange transition: "Transitions from <style>:to <style>",
   * "Stand Transitions", "Prone", "Prone iLb/VLb Recovery", "Withdraw" (5,920 moves). Inferred name.
   */
  TRANSITION: 0x1000000,
  /** Not named by the client; 62649ac3 indexes moves with flags == 0x08000000 in a second table. Group "BulletTime". */
  BULLET_TIME: 0x8000000,
  /** As BULLET_TIME for flags == 0x10000000; the only move is "Hyperdodge Speed". Inferred name. */
  BULLET_TIME_HYPERDODGE: 0x10000000,
} as const;
export type MoveFlagName = keyof typeof MOVE_FLAGS;

export type MoveOutcome = 'AHITS_DMISSES' | 'AMISSES_DHITS' | 'AMISSES_DMISSES' | 'AHITS_DHITS';

export interface IlMoveFlags {
  /** Names of the set bits that have a name. */
  names: MoveFlagName[];
  /** Set bits without a name (none in the shipped data). */
  unknownBits: number;
  /** Which of the four result bits is set (exactly one or none in the shipped data). */
  outcome?: MoveOutcome;
  aggressorHits: boolean;
  defenderHits: boolean;
  short: boolean;
  draw: boolean;
  finishing: boolean;
  finishingBoth: boolean;
  hyperdodge: boolean;
  special: boolean;
  withdraw: boolean;
  killing: boolean;
  opportunity: boolean;
  transition: boolean;
  bulletTime: boolean;
}

// ------------------------------------------------------------------------------------------------ events

export type Vec3 = [number, number, number];

/**
 * `ANIM` -> "Animation Command" (type 10): u16 time, u32 animation ID (an animations.tbl ID; the client reads it as u16 at
 * 62659dde). ID 0 is not in animations.tbl: 1,000+ exchange moves use it as an empty slot.
 */
export interface IlAnimEvent { kind: 'anim'; tag: 'ANIM'; timeMs: number; animId: number }
/**
 * `REAN` and `BLEN` both map to type 22, "Referential Anim Command" (6264e656 / 6264e67c), whose loader 62653370 reads only
 * u32 animation ID. BLEN carries a trailing f32 (2.4 in its one use) that the client never reads: kept in `unreadF32`.
 */
export interface IlRefAnimEvent { kind: 'refAnim'; tag: 'REAN' | 'BLEN'; timeMs: number; animId: number; unreadF32?: number }
/**
 * `CAME` -> "Camera Command" (type 19), loader 626533d0:
 *   u16 time, f32 +0x14 (ctor default 1.0; 1.0 in all data), f32 +0x18 transition seconds (0 for "instantly", > 0 for
 *   "alongbezier" in all data), f32[3] +0x40 look-at point (non-zero only with anchor "point"), f32[3] x3 +0x1c/+0x28/+0x34
 *   camera path control points, then two u8-length word lists parsed to flags (627b5eb0 / 627b5dc0).
 */
export interface IlCameraEvent {
  kind: 'camera'; tag: 'CAME'; timeMs: number;
  /** +0x14; meaning unknown (always 1.0). */
  param: number;
  /** +0x18; inferred transition time in seconds. */
  transition: number;
  /** +0x40; inferred explicit target for anchor "point". */
  point: Vec3;
  /** +0x1c, +0x28, +0x34; inferred camera position path (bezier control points). */
  path: [Vec3, Vec3, Vec3];
  /** First word list: aggressor 1, defender 2, point 4, combatcenter 8, *_head adds 0x10, lock 0x20 (627b5c60, verified). */
  anchor: string;
  /** Second word list: toposition 0x100, alongbezier 0x200, instantly 0x400, todefender 0x800, toaggressor 0x1000 (627b5d30, verified). */
  motion: string;
  /** OR of both lists' flag values, as the client stores at +0x10. Unknown words contribute 0 (as in the client). */
  flags: number;
}
/**
 * `DLTM` -> "Dilate Time Command" (type 23), loader 62653390: u16 time, f32 +0x10, f32 +0x14, f32 +0x18.
 * Consumer 625f6fe3 skips it unless +0x18 > 0 and passes (+0x18, +0x10, ...) to 6216a490; its fallback is (1.0, 0).
 * Inferred: +0x18 = time scale (0.1 = 10% speed), +0x10 = seconds; +0x14 (0.01 typically) is not read there.
 * The mode switch is console variable `ILFocusTimeMode` (default 3).
 */
export interface IlDilateTimeEvent { kind: 'dilateTime'; tag: 'DLTM'; timeMs: number; duration: number; param: number; scale: number }
/** `HYPD` -> "Start/Stop Command" (type 25): u16 time, u8 (1 start, 0 stop). Used only in bullet-time/hyperdodge moves. */
export interface IlStartStopEvent { kind: 'startStop'; tag: 'HYPD'; timeMs: number; start: boolean; value: number }
/** `NOOP` -> "Timed Command" (type 12): u16 time only. */
export interface IlTimedEvent { kind: 'timed'; tag: 'NOOP'; timeMs: number }
/** `VELO` (13), `ROTV` (15), `MOVE` (17) -> "Timed Vector Command": u16 time, f32 x4. Supported by the client, unused in data. */
export interface IlVectorEvent { kind: 'vector'; tag: 'VELO' | 'ROTV' | 'MOVE'; timeMs: number; value: [number, number, number, number] }
/** Any other tag: the client's factory returns null and drops it. Kept raw. */
export interface IlUnknownEvent { kind: 'unknown'; tag: string; timeMs?: number; raw: Uint8Array }

export type IlEvent = IlAnimEvent | IlRefAnimEvent | IlCameraEvent | IlDilateTimeEvent | IlStartStopEvent | IlTimedEvent | IlVectorEvent | IlUnknownEvent;

/** Client command type IDs per tag (6264e5d0). */
export const EVENT_TYPE: Record<string, number> = { ANIM: 10, REAN: 22, BLEN: 22, CAME: 19, VELO: 13, MOVE: 17, ROTV: 15, DLTM: 23, NOOP: 12, HYPD: 25 };

export const CAMERA_ANCHOR_FLAGS: Record<string, number> = {
  aggressor: 0x1, defender: 0x2, combatcenter: 0x8, point: 0x4,
  aggressor_head: 0x11, defender_head: 0x12, combatcenter_head: 0x18, lock: 0x20,
};
export const CAMERA_MOTION_FLAGS: Record<string, number> = {
  toposition: 0x100, instantly: 0x400, alongbezier: 0x200, toaggressor: 0x1000, todefender: 0x800,
};

// ------------------------------------------------------------------------------------------------ rules

/**
 * `RULS` (leaf format flags 0x02): u16 count, then `count` rules, each `u8 type` + a body (62656ce0). The type picks a
 * registered prototype (62656330; registrations 6283a830..). Class names come from the client's suballocator strings.
 *   0 Rule, 3..12 MoveRule: u8 subject, u16-len string value, u16-len string qualifier (generic loader 62656b40)
 *   1 TacticalSettingRule: u8 subject, u8 from, u8 to (index into speed/power/defense/block/stand/required; >= 6 = "")
 *   2 DistanceRule: u8 range (0 short-range, 1 medium-range, 2 long-range, other = short), u8 movement mask
 *     (1 static, 2 moving, 4 fallback); the client forces subject 3
 *   13 ActionSelectionRule, 14 ActionChanceRule, 15 ActionDelayRule, 16 ActionGenderRule: generic body
 * An unregistered type has no body the client can skip, so decoding stops there.
 * The client only loads and re-serialises MoveRules (their vtable match methods return true); move selection was the
 * server's job. Meanings of MoveRule types 3..12 are inferred from the data (see RULE_KIND).
 */
export interface IlRules {
  rules: IlRule[];
  /** True when the whole chunk decoded with no leftover bytes. */
  ok: boolean;
  error?: string;
  raw: Uint8Array;
}

/** Rule subject byte: 1 aggressor, 2 defender (verified by "KS vs KD" sheets: subject 1 Karate speed, 2 Karate defense), 3 both/pair, 4 actor (movement-db). */
export type RuleSubject = 'aggressor' | 'defender' | 'both' | 'actor' | 'none' | 'other';
export const RULE_SUBJECTS: Record<number, RuleSubject> = { 0: 'none', 1: 'aggressor', 2: 'defender', 3: 'both', 4: 'actor' };

export const TACTICS = ['speed', 'power', 'defense', 'block', 'stand', 'required'] as const;
export const RANGES = ['short-range', 'medium-range', 'long-range'] as const;

export const RULE_CLASS: Record<number, string> = {
  0: 'Rule', 1: 'TacticalSettingRule', 2: 'DistanceRule',
  3: 'MoveRule', 4: 'MoveRule', 5: 'MoveRule', 6: 'MoveRule', 7: 'MoveRule', 8: 'MoveRule', 9: 'MoveRule', 10: 'MoveRule', 11: 'MoveRule', 12: 'MoveRule',
  13: 'ActionSelectionRule', 14: 'ActionChanceRule', 15: 'ActionDelayRule', 16: 'ActionGenderRule',
};

/**
 * Inferred meaning of each string-rule type (from how the values pair with group and move names):
 *  3 direction: "0".."7" (8 sectors; moves named "Dir N" / "Dodge from N")
 *  5 posture: faceup / facedown / ilb / vlb / blind / visual* with qualifier begin | end | recover
 *  6 ability: GOB ability symbol or style (karateability, self-defense ...), qualifier "", "required", "fallback",
 *    "succeeded", "failed", or a second style (from -> to, in style-transition moves)
 *  8 weapon: equipment class (ranged_single_pistol, ranged_rifle ...), value -> qualifier for draw transitions
 *  9 numeric: a number with an optional fighter word ("15" "defender" on opportunity attacks); meaning unknown
 *  10 weaponLost: only on Pistol Disarming Shot (defender, ranged_single_pistol)
 *  12 event: withdraw, move-type=finishing-move, <ability>=succeeded
 *  4, 7, 11: registered but unused.
 */
export const RULE_KIND: Record<number, string> = {
  0: 'base', 1: 'tactic', 2: 'distance', 3: 'direction', 4: 'move4', 5: 'posture', 6: 'ability', 7: 'move7', 8: 'weapon',
  9: 'numeric', 10: 'weaponLost', 11: 'move11', 12: 'event', 13: 'actionSelection', 14: 'actionChance', 15: 'actionDelay', 16: 'actionGender',
};

export interface IlRuleBase { type: number; className: string; kind: string; subjectCode: number; subject: RuleSubject }
export interface IlTacticRule extends IlRuleBase { type: 1; kind: 'tactic'; from: string; to: string; fromCode: number; toCode: number }
export interface IlDistanceRule extends IlRuleBase {
  type: 2; kind: 'distance'; range: string; rangeCode: number; movementMask: number;
  /** Client concatenates the words with no separator ("staticmoving"); we keep them as a list. */
  movement: ('static' | 'moving' | 'fallback')[];
}
export interface IlStringRule extends IlRuleBase { value: string; qualifier: string }
export type IlRule = IlTacticRule | IlDistanceRule | IlStringRule;

export function isStringRule(r: IlRule): r is IlStringRule { return r.type !== 1 && r.type !== 2; }

const subjectOf = (n: number): RuleSubject => RULE_SUBJECTS[n] ?? 'other';

export function decodeRules(raw: Uint8Array): IlRules {
  const r = new Reader(raw);
  const rules: IlRule[] = [];
  try {
    const n = r.u16();
    for (let i = 0; i < n; i++) {
      const type = r.u8();
      const className = RULE_CLASS[type];
      if (!className) return { rules, ok: false, error: `unregistered rule type ${type} at 0x${(r.pos - 1).toString(16)}`, raw };
      const kind = RULE_KIND[type];
      if (type === 1) {
        const subjectCode = r.u8(), fromCode = r.u8(), toCode = r.u8();
        rules.push({ type, className, kind: 'tactic', subjectCode, subject: subjectOf(subjectCode),
          from: TACTICS[fromCode] ?? '', to: TACTICS[toCode] ?? '', fromCode, toCode });
      } else if (type === 2) {
        const rangeCode = r.u8(), movementMask = r.u8();
        const movement: IlDistanceRule['movement'] = [];
        if (movementMask & 1) movement.push('static');
        if (movementMask & 2) movement.push('moving');
        if (movementMask & 4) movement.push('fallback');
        rules.push({ type, className, kind: 'distance', subjectCode: 3, subject: 'both',
          range: RANGES[rangeCode] ?? 'short-range', rangeCode, movementMask, movement });
      } else {
        const subjectCode = r.u8();
        const value = lenString(r), qualifier = lenString(r);
        rules.push({ type, className, kind, subjectCode, subject: subjectOf(subjectCode), value, qualifier });
      }
    }
  } catch (e) {
    return { rules, ok: false, error: (e as Error).message, raw };
  }
  if (r.remaining) return { rules, ok: false, error: `${r.remaining} bytes after the last rule`, raw };
  return { rules, ok: true, raw };
}

/** Compact text form for logs and tests, e.g. "aggressor tactic speed", "both distance short-range static". */
export function ruleToString(rule: IlRule): string {
  if (rule.type === 1) { const t = rule as IlTacticRule; return `${t.subject} tactic ${t.from}${t.to ? ' -> ' + t.to : ''}`; }
  if (rule.type === 2) { const d = rule as IlDistanceRule; return `${d.subject} distance ${d.range} ${d.movement.join('+') || '-'}`; }
  const s = rule as IlStringRule;
  return `${s.subject} ${s.kind} ${s.value}${s.qualifier ? ' ' + s.qualifier : ''}`;
}

/** The rules a move has for one subject and kind, e.g. rulesOf(move, 'ability', 'aggressor'). */
export function rulesOf(move: IlMove, kind: string, subject?: RuleSubject): IlRule[] {
  return move.rules.rules.filter((r) => r.kind === kind && (subject === undefined || r.subject === subject));
}

// ------------------------------------------------------------------------------------------------ parsing

function latin1(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}
function lenString(r: Reader): string { return latin1(r.bytesAt(r.u16())); }
function byteString(r: Reader): string { return latin1(r.bytesAt(r.u8())); }

function wordFlags(words: string, table: Record<string, number>): number {
  let f = 0;
  for (const w of words.split(' ')) if (w) f |= table[w] ?? 0;
  return f;
}

export function decodeFlags(flags: number): IlMoveFlags {
  const names: MoveFlagName[] = [];
  let known = 0;
  for (const [k, v] of Object.entries(MOVE_FLAGS) as [MoveFlagName, number][]) {
    known |= v;
    if (flags & v) names.push(k);
  }
  const outcomes: MoveOutcome[] = ['AHITS_DMISSES', 'AMISSES_DHITS', 'AMISSES_DMISSES', 'AHITS_DHITS'];
  const outcome = outcomes.find((o) => flags & MOVE_FLAGS[o]);
  const f = (k: MoveFlagName) => (flags & MOVE_FLAGS[k]) !== 0;
  return {
    names, unknownBits: (flags & ~known) >>> 0, outcome,
    aggressorHits: f('AHITS_DMISSES') || f('AHITS_DHITS'),
    defenderHits: f('AMISSES_DHITS') || f('AHITS_DHITS'),
    short: f('SHORT_MOVE'), draw: f('DRAW'), finishing: f('FINISHING_MOVE'), finishingBoth: f('FINISHING_MOVE_BOTH'),
    hyperdodge: f('HYPERDODGE'), special: f('SPECIAL_MOVE'), withdraw: f('WITHDRAW'), killing: f('KILLING_MOVE'),
    opportunity: f('OPPORTUNITY_ATTACK'), transition: f('TRANSITION'), bulletTime: f('BULLET_TIME') || f('BULLET_TIME_HYPERDODGE'),
  };
}

export function parseEvent(tag: string, data: Uint8Array): IlEvent {
  const r = new Reader(data);
  if (data.length < 2) return { kind: 'unknown', tag, raw: data };
  const timeMs = r.u16();
  try {
    switch (tag) {
      case 'ANIM': return { kind: 'anim', tag, timeMs, animId: r.u32() };
      case 'REAN': return { kind: 'refAnim', tag, timeMs, animId: r.u32() };
      case 'BLEN': {
        const animId = r.u32();
        return r.remaining >= 4 ? { kind: 'refAnim', tag, timeMs, animId, unreadF32: r.f32() } : { kind: 'refAnim', tag, timeMs, animId };
      }
      case 'CAME': {
        const param = r.f32(), transition = r.f32();
        const point = r.f32s(3) as Vec3;
        const path = [r.f32s(3), r.f32s(3), r.f32s(3)] as [Vec3, Vec3, Vec3];
        const anchor = byteString(r), motion = byteString(r);
        return { kind: 'camera', tag, timeMs, param, transition, point, path, anchor, motion,
          flags: wordFlags(anchor, CAMERA_ANCHOR_FLAGS) | wordFlags(motion, CAMERA_MOTION_FLAGS) };
      }
      case 'DLTM': return { kind: 'dilateTime', tag, timeMs, duration: r.f32(), param: r.f32(), scale: r.f32() };
      case 'HYPD': { const value = r.u8(); return { kind: 'startStop', tag, timeMs, start: value !== 0, value }; }
      case 'NOOP': return { kind: 'timed', tag, timeMs };
      case 'VELO': case 'ROTV': case 'MOVE':
        return { kind: 'vector', tag, timeMs, value: r.f32s(4) as [number, number, number, number] };
    }
  } catch {
    // fall through: truncated known event
  }
  return { kind: 'unknown', tag, timeMs, raw: data };
}

const sub = (bytes: Uint8Array, c: Chunk) => bytes.subarray(c.offset, c.offset + c.size);
const whole = (bytes: Uint8Array, c: Chunk) => bytes.subarray(c.offset - 12, c.offset + c.size);

function parseGrid(b: Uint8Array): IlGrid {
  const r = new Reader(b);
  const words: number[] = [];
  while (r.remaining >= 4 && words.length < 6) words.push(r.u32());
  while (words.length < 6) words.push(0);
  const q = (i: number) => (BigInt(words[i * 2 + 1]) << 32n) | BigInt(words[i * 2]);
  return { words, sets: [q(0), q(1), q(2)] };
}

function parseMove(bytes: Uint8Array, mc: Chunk, index: number, groupIndex: number, groupName: string): IlMove {
  const move: IlMove = {
    index, groupIndex, groupName, name: '', flags: 0, flagInfo: decodeFlags(0), durationMs: 0,
    grid: parseGrid(new Uint8Array(24)), rules: { rules: [], ok: true, raw: new Uint8Array(0) },
    aggressor: [], defender: [], extra: [], raw: whole(bytes, mc),
  };
  for (const c of mc.children) {
    const data = sub(bytes, c);
    switch (c.tag) {
      case 'DATA': {
        const r = new Reader(data);
        move.name = lenString(r);
        move.flags = r.u32();
        move.durationMs = r.u16();
        move.flagInfo = decodeFlags(move.flags);
        if (r.remaining) move.dataExtra = r.bytesAt(r.remaining);
        break;
      }
      case 'GRID': move.grid = parseGrid(data); break;
      case 'RULS': move.rules = decodeRules(data); break;
      case 'AGGR': case 'DEFE': {
        const track = c.tag === 'AGGR' ? move.aggressor : move.defender;
        for (const e of c.children) track.push(e.leaf ? parseEvent(e.tag, sub(bytes, e)) : { kind: 'unknown', tag: e.tag, raw: whole(bytes, e) });
        break;
      }
      default: move.extra.push({ tag: c.tag, raw: whole(bytes, c) });
    }
  }
  return move;
}

const EXCHANGE = /^(Short )?([A-Z])([A-Z]) vs ([A-Z])([A-Z])(?=:|$)/;

export function parseExchangeKey(name: string): IlExchangeKey | undefined {
  const m = EXCHANGE.exec(name);
  if (!m) return undefined;
  return { short: !!m[1], aggressor: { style: m[2], tactic: m[3] }, defender: { style: m[4], tactic: m[5] }, key: `${m[2]}${m[3]} vs ${m[4]}${m[5]}` };
}

/**
 * docs/PERF.md "Laptop load": a move parsed when first used. The groups and the move list are built up front from the
 * chunk headers only (GRP / NAME / DATA / MOVE); a move's own chunks (DATA, GRID, RULS, AGGR, DEFE) are read on first
 * access to any of its parsed fields. Combat asks for the few moves a fight uses, by id.
 */
class LazyMove implements IlMove {
  id?: number;
  private parsed?: IlMove;
  constructor(private readonly bytes: Uint8Array, private readonly mc: Chunk, readonly index: number, readonly groupIndex: number, readonly groupName: string) {}
  private get p(): IlMove {
    if (!this.parsed) {
      if (!this.mc.leaf && this.mc.size > 0 && !this.mc.children.length) this.mc.children = readChunks(this.bytes, this.mc.offset, this.mc.offset + this.mc.size, 3);
      this.parsed = parseMove(this.bytes, this.mc, this.index, this.groupIndex, this.groupName);
    }
    return this.parsed;
  }
  get name() { return this.p.name; }
  get flags() { return this.p.flags; }
  get flagInfo() { return this.p.flagInfo; }
  get durationMs() { return this.p.durationMs; }
  get grid() { return this.p.grid; }
  get rules() { return this.p.rules; }
  get aggressor() { return this.p.aggressor; }
  get defender() { return this.p.defender; }
  get extra() { return this.p.extra; }
  get dataExtra() { return this.p.dataExtra; }
  get raw() { return whole(this.bytes, this.mc); }
  /** A plain copy (JSON, logs): the parsed move with its id. */
  toJSON(): IlMove { return { ...this.p, id: this.id }; }
}

/**
 * Parse an ILDB (`.ilb` or `.ilmb`). Throws on a malformed container; keeps unknown chunks and bytes.
 * `lazy`: moves are parsed on first use (LazyMove); the result has the same shape.
 */
export function parseIldb(bytes: Uint8Array, o: { lazy?: boolean } = {}): Ildb {
  if (bytes.length < 32 || bytes[0] !== 0x49 || bytes[1] !== 0x4c || bytes[2] !== 0x44 || bytes[3] !== 0x42) throw new Error('not an ILDB file');
  const h = new Reader(bytes, 4);
  const header: IldbHeader = { size: h.u32(), groupCount: h.u32(), version: h.u32(), magic: h.u32() };
  // lazy: GRP (depth 0) > NAME, DATA (1) > MOVE (2); a MOVE's own chunks are read when it's first used
  const roots = readChunks(bytes, chunkRoot(bytes), bytes.length, 0, o.lazy ? 3 : Infinity);
  const groups: IlGroup[] = [];
  const moves: IlMove[] = [];
  for (const g of roots) {
    if (g.tag !== 'GRP ') throw new Error(`unexpected root chunk ${JSON.stringify(g.tag)}`);
    const nameChunk = g.children.find((c) => c.tag === 'NAME');
    const name = nameChunk ? lenString(new Reader(sub(bytes, nameChunk))) : '';
    const path = name.split(':');
    const last = path[path.length - 1];
    const group: IlGroup = { index: groups.length, name, path, exchange: parseExchangeKey(name),
      resultCode: path.length > 1 && /^[HM]{2}$/.test(last) ? last : undefined, moves: [], raw: whole(bytes, g) };
    for (const d of g.children) {
      if (d.tag !== 'DATA') continue;
      for (const mc of d.children) {
        if (mc.tag !== 'MOVE') continue;
        const m = o.lazy ? new LazyMove(bytes, mc, moves.length, group.index, name) : parseMove(bytes, mc, moves.length, group.index, name);
        group.moves.push(m);
        moves.push(m);
      }
    }
    groups.push(group);
  }
  return { header, groups, moves };
}

// ------------------------------------------------------------------------------------------------ IDs and lookups

/** Move IDs start at 255 per database resource (629ccb84) and count MOVE chunks in file order (62649a4a). */
export const FIRST_MOVE_ID = 255;
/** The combat master the client loads by default (ILCombatDatabaseMasterID, 62829c17). */
export const COMBAT_MASTER_RID = 0x24000b8b;

export function assignMoveIds(db: Ildb, firstId = FIRST_MOVE_ID): Ildb {
  db.moves.forEach((m, i) => { m.id = firstId + i; });
  return db;
}

/** The move with a client ID: uses the IDs assignMoveIds() gave, else numbers from `firstId`. */
export function findMove(db: Ildb, id: number, firstId = FIRST_MOVE_ID): IlMove | undefined {
  const m = db.moves[id - (db.moves[0]?.id ?? firstId)];
  return m && (m.id === undefined || m.id === id) ? m : undefined;
}

/** The 64-bit round-entry reference: low u32 move ID, high u32 database rid (mxo-hd CombatRoundEntry.Reference, capture-verified). */
export function moveRef(id: number, rid: number): bigint {
  return (BigInt(rid >>> 0) << 32n) | BigInt(id >>> 0);
}
export function splitMoveRef(ref: bigint): { id: number; rid: number } {
  return { id: Number(ref & 0xffffffffn), rid: Number((ref >> 32n) & 0xffffffffn) };
}

/** Databases by resource ID, resolving (id, rid) the way 625f47f0 does. */
export class InterlockLibrary {
  readonly dbs = new Map<number, Ildb>();
  add(rid: number, db: Ildb, firstId = FIRST_MOVE_ID): this {
    assignMoveIds(db, firstId);
    this.dbs.set(rid >>> 0, db);
    return this;
  }
  move(id: number, rid: number): IlMove | undefined {
    const db = this.dbs.get(rid >>> 0);
    return db ? findMove(db, id) : undefined;
  }
  resolve(ref: bigint): IlMove | undefined {
    const { id, rid } = splitMoveRef(ref);
    return this.move(id, rid);
  }
}

/** Style letters used in group/move names, with the group-name spelling of each style. */
export const STYLE_LETTERS: Record<string, string> = {
  S: 'Self-Defense', A: 'AikidoAbility', K: 'KarateAbility', W: 'KungFuAbility', M: 'MuayThaiAbility', T: 'TaiChiAbility',
  P: 'Pistol', R: 'Rifle', G: 'SubM', D: 'DualWeapon',
};
/** Tactic letters: S speed, P power, D defense (the Grab tactic), B block (TacticalSettingRule names). */
export const TACTIC_LETTERS: Record<string, string> = { S: 'speed', P: 'power', D: 'defense', B: 'block' };

/**
 * Groups of one exchange pair ("SS vs SP"), e.g. "SS vs SP:Hit:HH", "SS vs SP:Dodged:MM". Pass "Short SS vs SP"
 * (or short = true) for the Short sheets.
 */
export function exchangeGroups(db: Ildb, pair: string, short?: boolean): IlGroup[] {
  const k = parseExchangeKey(pair.trim());
  if (!k) return [];
  const wantShort = short ?? k.short;
  return db.groups.filter((g) => g.exchange?.key === k.key && g.exchange.short === wantShort);
}
/** All moves of an exchange pair, in file order. */
export function exchangeMoves(db: Ildb, pair: string, short?: boolean): IlMove[] {
  return exchangeGroups(db, pair, short).flatMap((g) => g.moves);
}

/** The "Stand Transitions:To <style>" (or From) moves for a style letter or style name. */
export function standTransitions(db: Ildb, style: string, direction: 'To' | 'From' = 'To'): IlMove[] {
  const name = STYLE_LETTERS[style] ?? style;
  const g = db.groups.find((x) => x.name.toLowerCase() === `stand transitions:${direction.toLowerCase()} ${name.toLowerCase()}`);
  return g ? g.moves : [];
}

/** Every animation ID a move plays (ANIM, REAN, BLEN), per fighter. */
export function moveAnimations(move: IlMove): { aggressor: number[]; defender: number[] } {
  const ids = (t: IlEvent[]) => t.flatMap((e) => (e.kind === 'anim' || e.kind === 'refAnim' ? [e.animId] : []));
  return { aggressor: ids(move.aggressor), defender: ids(move.defender) };
}

// ------------------------------------------------------------------------------------------------ manifest (.ildb)

/**
 * `interlock_master.ildb` (resource type 0x21): u32 0x01000001, u32 count, count x { u32 rid, u8 length, path }.
 * Paths are the designers' source sheets (`resource\interlock\newcombat-db\AB vs AB.ilt`); each rid is the matching
 * `.ilb` resource. Entries are sorted by name. The master is the manifest's `.ilb` groups concatenated in this order.
 */
export interface IldbManifest { version: number; entries: { rid: number; path: string }[] }
export function parseIldbManifest(bytes: Uint8Array): IldbManifest {
  const r = new Reader(bytes);
  const version = r.u32(), n = r.u32();
  const entries: IldbManifest['entries'] = [];
  for (let i = 0; i < n; i++) entries.push({ rid: r.u32(), path: byteString(r) });
  return { version, entries };
}

// ------------------------------------------------------------------------------------------------ animations.tbl

/**
 * `resource/Characters/animations.tbl` (rid 0x2400002d) maps ILDB animation IDs to animations:
 *   u16 4, u16 0x1a1a, u32 n, n x { u8 length, name, u16 id }                (names sorted; IDs 100..5608)
 *   u32 tag, u16 setCount + 1 (inferred: refanims.tbl has 0 sets and stores 1),
 *   sets: { u8 length, path prefix ("shared" or "resource\characters\big_male\"), u32 tag, u16 m, m x { u16 id, u32 .ana rid } }
 * The "shared" set resolves IDs to `resource/characters/shared/animations/<name>.ana`; body-type and NPC sets override
 * some IDs. The set tags (0x2400013a for shared) are not rezmap rids; meaning unknown.
 */
export interface AnimationTable {
  version: number;
  names: Map<number, string>;
  ids: Map<string, number>;
  tag: number;
  declaredSets: number;
  sets: { prefix: string; tag: number; anims: Map<number, number> }[];
}
export function parseAnimationTable(bytes: Uint8Array): AnimationTable {
  const r = new Reader(bytes);
  const version = r.u16(); r.u16();
  const n = r.u32();
  const names = new Map<number, string>(), ids = new Map<string, number>();
  for (let i = 0; i < n; i++) { const name = byteString(r); const id = r.u16(); names.set(id, name); ids.set(name.toLowerCase(), id); }
  const tag = r.u32(), declaredSets = r.u16();
  const sets: AnimationTable['sets'] = [];
  while (r.remaining > 0) {
    const prefix = byteString(r), stag = r.u32(), m = r.u16();
    const anims = new Map<number, number>();
    for (let i = 0; i < m; i++) { const id = r.u16(); anims.set(id, r.u32()); }
    sets.push({ prefix, tag: stag, anims });
  }
  return { version, names, ids, tag, declaredSets, sets };
}
