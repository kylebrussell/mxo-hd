/**
 * Combat traffic: the client RPCs the browser sends to fight, and the server RPCs and view parts it gets back.
 * Layouts are mxo-hd's writers and readers (read-only reference) and the retail captures they cite:
 *   hds/world/Structures/CombatInterlock.cs (RPC 45/47), CombatRoundEntry.cs (121-byte round entries),
 *   ServerPackets/CombatPackets.cs (combat init/round/final records, 46, 81 68, ranged shots, 4e),
 *   Client/RpcHandlers/CombatHandler.cs (40 echo, 3d, 42, 44), AbilityRefusals.cs (80 ba), AbilityCooldowns.cs (80 bd),
 *   AbilityBuffs.cs (80 bc), AbilityPackets.cs (80 ac), MobPackets.cs (loot 81 19, NPC death), PlayerPackets.cs,
 *   docs/COMBAT-ROUND-ENTRIES.md, CLIENT-COMBAT-ACTIONS.md, COMBAT-STYLES.md, ABILITY-USE-RECORD.md.
 * View lists themselves are split by src/net/views.ts; this module adds the ILCombatHandler (goid 55) parts reader
 * (`combatParts`) and turns view events into combat events (`combatEventsFromView`).
 * All integers little-endian. See docs/STAGE6.md section 2 for the full catalogue and the live-fight validation.
 */
import type { PartsReader, ViewEvent } from './views';

// ------------------------------------------------------------------------------------------------ primitives

class W {
  private a: number[] = [];
  u8(v: number) { this.a.push(v & 0xff); return this; }
  u16(v: number) { return this.u8(v).u8(v >> 8); }
  i16(v: number) { return this.u16(v & 0xffff); }
  u32(v: number) { return this.u16(v & 0xffff).u16((v >>> 16) & 0xffff); }
  f32(v: number) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); return this.bytes(b); }
  f64(v: number) { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v, true); return this.bytes(b); }
  bytes(b: ArrayLike<number>) { for (let i = 0; i < b.length; i++) this.a.push(b[i] & 0xff); return this; }
  done() { return new Uint8Array(this.a); }
}

export class CombatDecodeError extends Error {}

class R {
  readonly dv: DataView;
  constructor(readonly b: Uint8Array, public o = 0) { this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength); }
  need(n: number, what: string) { if (this.o + n > this.b.length) throw new CombatDecodeError(`${what}: cut short at ${this.o} of ${this.b.length}`); }
  u8(w = 'u8') { this.need(1, w); return this.b[this.o++]; }
  u16(w = 'u16') { this.need(2, w); const v = this.dv.getUint16(this.o, true); this.o += 2; return v; }
  i16(w = 'i16') { this.need(2, w); const v = this.dv.getInt16(this.o, true); this.o += 2; return v; }
  u32(w = 'u32') { this.need(4, w); const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  i32(w = 'i32') { this.need(4, w); const v = this.dv.getInt32(this.o, true); this.o += 4; return v; }
  f32(w = 'f32') { this.need(4, w); const v = this.dv.getFloat32(this.o, true); this.o += 4; return v; }
  f64(w = 'f64') { this.need(8, w); const v = this.dv.getFloat64(this.o, true); this.o += 8; return v; }
  u64(w = 'u64') { const lo = this.u32(w), hi = this.u32(w); return { lo, hi }; }
  vec3d(w = 'vec3d'): [number, number, number] { return [this.f64(w), this.f64(w), this.f64(w)]; }
  vec3f(w = 'vec3f'): [number, number, number] { return [this.f32(w), this.f32(w), this.f32(w)]; }
  bytes(n: number, w = 'bytes') { this.need(n, w); const v = this.b.slice(this.o, this.o + n); this.o += n; return v; }
  get left() { return this.b.length - this.o; }
  end(what: string) { if (this.o !== this.b.length) throw new CombatDecodeError(`${what}: ${this.b.length - this.o} bytes left over`); }
}

/** A view handle as fights carry it: view id in the low u16, spawn id in the high u16 (e.g. `2f 00 22 00`). */
export const handleOf = (view: number, spawn: number) => ((view & 0xffff) | ((spawn & 0xffff) << 16)) >>> 0;
export const splitHandle = (h: number) => ({ view: h & 0xffff, spawn: h >>> 16 });

// ------------------------------------------------------------------------------------------------ constants

/** RPC 42's TacticalValue and the tactic byte of moves: CombatTactics (retail combat scripts). */
export enum Tactic { Speed = 0, Power = 1, Grab = 2, Block = 3 }
/** RPC 42's TacticType: client.dll's IExx / IPxx button events. */
export enum TacticType { Normal = 0, Energized = 1, Precise = 2 }

/** RPC 47's kind (CombatInterlock). */
export const RoundKind = { NewRound: 3, Start: 4, NextMoveChanged: 6 } as const;

/** RPC 45's result field (constants.combat, matched in retail captures; CombatRules). */
export const RoundResult = {
  ONE_HIT: 0x01, NO_HIT: 0x04, BOTH_HIT: 0x08, DRAW: 0x20, FINISHING_MOVE: 0x40, SPECIAL_MOVE: 0x100,
  WITHDRAW: 0x200, OPPORTUNITY_ATTACK: 0x800,
} as const;

/** ConditionStateFlags bits (CombatInterlock.ConditionBit, PvpFlag, AnimationPackets). */
export const Condition = { DAZE: 0x02, OFF_BALANCE: 0x04, STAGGERED: 0x08, IN_COMBAT: 0x00100000, SITTING: 0x00200000, PVP: 0x01000000 } as const;

/** CombatantMode (own view attribute 43, other views 31, NPC 44). */
export const CombatantMode = { Ready: 0x21, Idle: 0x22 } as const;

/** 80 ba error codes the server uses (AbilityRefusals, client string table 621e5698, index = code - 2). */
export const RefusalCode = { WRONG_STYLE: 13 } as const;

/** ILDB database the round entries' references point into (rid 0x24000b8b, the combat master). */
export const COMBAT_MASTER_RID = 0x24000b8b;

/** Goid of the ILCombatHandler object (Object55, AttributeClass3664). */
export const GOID_IL_COMBAT_HANDLER = 55;

// ------------------------------------------------------------------------------------------------ client -> server

/** `81 51 <handle u32>`: select a target (PlayerHandler.ProcessTargetChange; retail `81 51 0f 00 51 00`). */
export const encodeTarget = (view: number, spawn: number) => new W().u8(0x81).u8(0x51).u32(handleOf(view, spawn)).done();

/**
 * `40 <target u32> <ForcedInterlock u8> <WeaponToUseSlot u8>`: close combat (client.dll printer names). Retail sent
 * `40 2f 00 22 00 01 6b` for fists (slot 0x6b) and `40 <t> 00 <bag slot>` with gunfire. The server echoes it with
 * ForcedInterlock cleared and answers ForcedInterlock 1 with `4e 01`.
 */
export function encodeCloseCombat(target: number, o: { forcedInterlock?: number; weaponSlot?: number } = {}) {
  return new W().u8(0x40).u32(target).u8(o.forcedInterlock ?? 1).u8(o.weaponSlot ?? 0x6b).done();
}
/** `41 <target u32>`: fire at a target (free attack). Retail batches `3d 01`, `41` and a companion `40`. */
export const encodeRangedAttack = (target: number) => new W().u8(0x41).u32(target).done();
/** `42 <TacticalValue u16> <TacticalTotalValue i16> <TacticType u16>`. */
export function encodeTactic(tactic: Tactic, o: { total?: number; type?: TacticType } = {}) {
  return new W().u8(0x42).u16(tactic).i16(o.total ?? 0).u16(o.type ?? TacticType.Normal).done();
}
/** `44 01` withdraw (rolled each round until it succeeds); other `44 xx` leave at once (CombatHandler.ProcessLeaveCloseCombat). */
export const encodeLeaveCombat = (withdraw = true) => new W().u8(0x44).u8(withdraw ? 1 : 0).done();
/** `3d 01` draw / ready, `3d 00` stand down. The server answers with own-view CombatantMode 0x21 / 0x22. */
export const encodeCombatStance = (ready: boolean) => new W().u8(0x3d).u8(ready ? 1 : 0).done();
/** No-change ability value in 3e / 3f (with slot 0x6b). */
export const SELECTION_NONE = 0x1000;
/** `3e <slot u8> <ability u32> <IsSlot u8> <IgnoreStyleUpdate u8>`: close-combat style selection (COMBAT-STYLES.md). */
export function encodeCombatSelection(o: { slot?: number; ability?: number; isSlot?: number; ignoreStyleUpdate?: number }) {
  return new W().u8(0x3e).u8(o.slot ?? 0x6b).u32(o.ability ?? SELECTION_NONE).u8(o.isSlot ?? 0).u8(o.ignoreStyleUpdate ?? 0).done();
}
/**
 * `3f <slot u8> <ability u32> <IsSlot u8>`: Free Attack selection, 3e's ranged twin. Retail: `3f 6b 00 00 00 00 00`
 * (fists), `3f 04 00 10 00 00 00` (the gun in bag slot 4). The server reads the same six bytes as slot u16 + kind u32.
 */
export function encodeFreeAttackSelection(o: { slot: number; ability?: number; isSlot?: number }) {
  return new W().u8(0x3f).u8(o.slot).u32(o.ability ?? SELECTION_NONE).u8(o.isSlot ?? 0).done();
}

export interface AbilityUse {
  ability: number;
  /** Target handle (view | spawn << 16); 0 for none. */
  target: number;
  objectTargetCreate?: number;
  /** 24 raw bytes (three u64 words, kept opaque by the server). */
  ground?: Uint8Array;
  targetInventorySlot?: number;
  toolSlot?: number;
  fromPill?: number;
  teamMember?: number;
}
/**
 * The full 43-byte `80 b9` ability use (client.dll producer 621e5100, printer 621d7a70; ABILITY-USE-RECORD.md):
 * Id u16, Target u32, ObjectTargetCreate u32, TargetGroundLocation 24 bytes, TargetInventorySlot u8,
 * InvSlotOfToolUsed u8, FromPill u8, TargetMiniTeamMemberID u32. Native example (heal on self):
 * `80b9 4d00 02000100 00000000 <24 x 00> 6b 6b 00 00000000`.
 */
export function encodeAbilityUse(u: AbilityUse) {
  const g = u.ground ?? new Uint8Array(24);
  if (g.length !== 24) throw new Error('ground location must be 24 bytes');
  return new W().u8(0x80).u8(0xb9).u16(u.ability).u32(u.target).u32(u.objectTargetCreate ?? 0).bytes(g)
    .u8(u.targetInventorySlot ?? 0x6b).u8(u.toolSlot ?? 0x6b).u8(u.fromPill ?? 0).u32(u.teamMember ?? 0).done();
}
export function decodeAbilityUse(rec: Uint8Array): AbilityUse | null {
  if (rec.length !== 43 || rec[0] !== 0x80 || rec[1] !== 0xb9) return null;
  const r = new R(rec, 2);
  return { ability: r.u16(), target: r.u32(), objectTargetCreate: r.u32(), ground: r.bytes(24), targetInventorySlot: r.u8(),
    toolSlot: r.u8(), fromPill: r.u8(), teamMember: r.u32() };
}
/** `81 17`: take everything from the open loot window (CLIENT_LOOT_ALL); `81 1f` accepts (CLIENT_LOOT_ACCEPT). */
export const encodeLootAll = () => new Uint8Array([0x81, 0x17]);
/** `81 4c`: a dead player asks to respawn (CLIENT_RESPAWN_REQUEST). */
export const encodeRespawnRequest = () => new Uint8Array([0x81, 0x4c]);

// ------------------------------------------------------------------------------------------------ moves (45 / 47)

/**
 * One fighter's move inside RPC 45 / 47 (CombatInterlock.AddMove), preceded by its `<has-ability flag> <tactic>`:
 * `01 <seq u8> <value u16> <ability u32> <four u16>`. Value is the attack roll and r1 the defense roll (they match
 * retail's hits in 692 of 725 rounds); r2..r4 are unknown. Ability is 0x80000000 | ability id, or 0 (opening).
 */
export interface Move {
  /** 3 opening move, 2 withdrawing, 1 an ability, 0 a plain move. */
  flag: number;
  tactic: Tactic;
  lead: number;
  seq: number;
  attackRoll: number;
  abilityField: number;
  /** abilityField & 0x7fffffff when the top bit is set. */
  ability: number | null;
  defenseRoll: number;
  r2: number; r3: number; r4: number;
}

function readMove(r: R, flag: number, tactic: number): Move {
  const lead = r.u8('move lead'); const seq = r.u8('move seq'); const attackRoll = r.u16('move value');
  const abilityField = r.u32('move ability');
  const defenseRoll = r.u16(), r2 = r.u16(), r3 = r.u16(), r4 = r.u16();
  return { flag, tactic, lead, seq, attackRoll, abilityField, ability: abilityField & 0x80000000 ? abilityField & 0x7fffffff : null, defenseRoll, r2, r3, r4 };
}
function writeMove(w: W, m: Move) {
  w.u8(m.lead).u8(m.seq).u16(m.attackRoll).u32(m.abilityField).u16(m.defenseRoll).u16(m.r2).u16(m.r3).u16(m.r4);
}

/** Builds a Move with defaults (tests, fakes). */
export function move(p: Partial<Move> & { tactic: Tactic }): Move {
  const abilityField = p.abilityField ?? (p.ability != null ? (0x80000000 | p.ability) >>> 0 : 0);
  return { flag: p.flag ?? (p.ability != null ? 1 : 0), tactic: p.tactic, lead: p.lead ?? 1, seq: p.seq ?? 0, attackRoll: p.attackRoll ?? 0,
    abilityField, ability: abilityField & 0x80000000 ? abilityField & 0x7fffffff : null, defenseRoll: p.defenseRoll ?? 0, r2: p.r2 ?? 0, r3: p.r3 ?? 0, r4: p.r4 ?? 0 };
}

// ------------------------------------------------------------------------------------------------ server RPCs

export type CombatRpc =
  /** `40 <target u32> <forced u8> <slot u8>`: the server accepted close combat (the request echoed, forced cleared). */
  | { op: 'closeCombatEcho'; target: number; forcedInterlock: number; weaponSlot: number }
  /** `4e <ForcedCombat u8>`: 01 answers a forced interlock request; 00 comes with every shot the player fires. */
  | { op: 'forcedCombat'; value: number }
  /** `46 <target u32> <flag u8>`: 01 when a close-combat fight starts, 00 when it ends (target lock). */
  | { op: 'targetLock'; target: number; locked: boolean }
  /** RPC 47: this fighter's decided move and the next one. */
  | { op: 'roundState'; lead: number; move: Move; offset: number; kind: number; next: Move | null }
  /** RPC 45 (89 bytes): a round's outcome. */
  | ({ op: 'roundResult' } & RoundResultRpc)
  /** `80 ac <ability u16> <10 x 00> <seconds f32>`: cast bar. */
  | { op: 'castBar'; ability: number; pad: Uint8Array; seconds: number }
  /** `80 ba <ability u32> <tool slot u8> <error u32> <IS deficit u32> <states not met u32>`: ability refused. */
  | { op: 'abilityRefused'; ability: number; toolSlot: number; error: number; innerStrengthDeficit: number; statesNotMet: number }
  /** `80 bc <kind u16> <record u16> 00 <ability u32> <stat u16> <value i32> <off u8> <seconds f32>`: a modifier record. */
  | { op: 'modifier'; kind: number; record: number; pad: number; ability: number; stat: number; value: number; off: boolean; seconds: number }
  /** `80 bd <type u8> <id u16> <sub u8> <seconds f32> <start u8>`: a timer (type 01: cooldown) or exclusive toggle (05). */
  | { op: 'timer'; timerType: number; id: number; sub: number; seconds: number; start: boolean }
  /** RPC 81 68: a combat-log line (gunfire). */
  | ({ op: 'combatLog' } & CombatLogRpc)
  /**
   * RPC 81 19: the loot window, `81 19 <6 bytes: 00 00 00 00 10 00> <info u32> <rest>`. MobPackets.SendLootWindow
   * writes `00000000 01000000 08 [object u32]` after the info; the corpse window in the live fight sent 6 zero bytes.
   */
  | { op: 'lootWindow'; head: Uint8Array; info: number; rest: Uint8Array };
// System strings (2e, e.g. the death message 0x60000092) are chat lines: src/net/game.ts parseChatLine (Stage 5).

export interface RoundResultRpc {
  round: number; nextRound: number;
  /** retail's winnerSlot: 1 when this player wins the round (CombatRules.Resolve). */
  won: number;
  pad0: number;
  player: Move;
  opponentPad: number;
  opponent: Move;
  pad1: Uint8Array;
  target: number; target2: number; pad2: number;
  /** RoundResult bits. */
  result: number;
  /** Withdrawal margin (attack - opponent attack) on withdraw rounds; 0 otherwise. */
  combatResult: number;
  damageToPlayer: number; playerAbsorbed: number;
  damageToTarget: number; targetAbsorbed: number;
  simMs: number;
  tail: Uint8Array;
}

export interface CombatLogRpc {
  attackerNameOffset: number; defenderNameOffset: number;
  /** 3 hit, 4 miss. */
  result: number;
  damage: number; modifier: number; attackRoll: number; defenseRoll: number; pad: number;
  attackerIsYou: boolean; weaponGoid: number; attackerTactic: Tactic;
  defenderName: string; attackerName: string;
}

function sizedString(r: R, what: string) {
  const n = r.u16(what);
  const b = r.bytes(n, what);
  let s = '';
  for (const c of b) { if (c === 0) break; s += String.fromCharCode(c); }
  return s;
}

/** Decodes a server RPC record if it is a combat one; null for other opcodes. Throws CombatDecodeError on a bad layout. */
export function decodeCombatRpc(rec: Uint8Array): CombatRpc | null {
  if (rec.length === 0) return null;
  const r = new R(rec, 1);
  switch (rec[0]) {
    case 0x40: { const v = { op: 'closeCombatEcho' as const, target: r.u32(), forcedInterlock: r.u8(), weaponSlot: r.u8() }; r.end('40'); return v; }
    case 0x4e: { const v = { op: 'forcedCombat' as const, value: r.u8() }; r.end('4e'); return v; }
    case 0x46: { const v = { op: 'targetLock' as const, target: r.u32(), locked: r.u8() === 1 }; r.end('46'); return v; }
    case 0x47: {
      const lead = r.u8('47 lead'); const flag = r.u8(); const tactic = r.u8();
      const m = readMove(r, flag, tactic);
      const offset = r.u16('47 offset'); const kind = r.u32('47 kind');
      const has = r.u8('47 has next');
      let next: Move | null = null;
      if (has) { r.u16('47 next pad'); const f2 = r.u8(), t2 = r.u8(); next = readMove(r, f2, t2); } else r.u8('47 end');
      r.end('47');
      return { op: 'roundState', lead, move: m, offset, kind, next };
    }
    case 0x45: {
      const round = r.u16(), nextRound = r.u16(), won = r.u8(), pad0 = r.u8();
      const pf = r.u8(), pt = r.u8(); const player = readMove(r, pf, pt);
      const opponentPad = r.u8(); const of = r.u8(), ot = r.u8(); const opponent = readMove(r, of, ot);
      const pad1 = r.bytes(5, '45 pad'); const target = r.u32(), target2 = r.u32(), pad2 = r.u32();
      const result = r.u32(), combatResult = r.i32();
      const damageToPlayer = r.u16(), playerAbsorbed = r.i16(), damageToTarget = r.u16(), targetAbsorbed = r.i16();
      const simMs = r.u32(); const tail = r.bytes(r.left, '45 tail');
      return { op: 'roundResult', round, nextRound, won, pad0, player, opponentPad, opponent, pad1, target, target2, pad2, result, combatResult,
        damageToPlayer, playerAbsorbed, damageToTarget, targetAbsorbed, simMs, tail };
    }
    case 0x80: {
      r.o = 2;
      switch (rec[1]) {
        case 0xac: { const v = { op: 'castBar' as const, ability: r.u16(), pad: r.bytes(10), seconds: r.f32() }; r.end('80 ac'); return v; }
        case 0xba: {
          const v = { op: 'abilityRefused' as const, ability: r.u32(), toolSlot: r.u8(), error: r.u32(), innerStrengthDeficit: r.u32(), statesNotMet: r.u32() };
          r.end('80 ba'); return v;
        }
        case 0xbc: {
          const v = { op: 'modifier' as const, kind: r.u16(), record: r.u16(), pad: r.u8(), ability: r.u32(), stat: r.u16(), value: r.i32(), off: r.u8() === 1, seconds: r.f32() };
          r.end('80 bc'); return v;
        }
        case 0xbd: {
          const v = { op: 'timer' as const, timerType: r.u8(), id: r.u16(), sub: r.u8(), seconds: r.f32(), start: r.u8() === 1 };
          r.end('80 bd'); return v;
        }
      }
      return null;
    }
    case 0x81: {
      r.o = 2;
      if (rec[1] === 0x68) {
        const attackerNameOffset = r.u16(), defenderNameOffset = r.u16(), result = r.u32(), damage = r.u16(), modifier = r.i16();
        const attackRoll = r.u16(), defenseRoll = r.u16(), pad = r.u32(), attackerIsYou = r.u8() === 1, weaponGoid = r.u32(), attackerTactic = r.u16();
        const defenderName = sizedString(r, 'defender name'), attackerName = sizedString(r, 'attacker name');
        r.end('81 68');
        return { op: 'combatLog', attackerNameOffset, defenderNameOffset, result, damage, modifier, attackRoll, defenseRoll, pad, attackerIsYou,
          weaponGoid, attackerTactic, defenderName, attackerName };
      }
      if (rec[1] === 0x19) {
        const head = r.bytes(6, 'loot head'); const info = r.u32('loot info');
        return { op: 'lootWindow', head, info, rest: r.bytes(r.left) };
      }
      return null;
    }
  }
  return null;
}

/** Inverse of RPC 45 (tests and fakes). */
export function encodeRoundResult(v: RoundResultRpc): Uint8Array {
  const w = new W().u8(0x45).u16(v.round).u16(v.nextRound).u8(v.won).u8(v.pad0).u8(v.player.flag).u8(v.player.tactic);
  writeMove(w, v.player);
  w.u8(v.opponentPad).u8(v.opponent.flag).u8(v.opponent.tactic);
  writeMove(w, v.opponent);
  return w.bytes(v.pad1).u32(v.target).u32(v.target2).u32(v.pad2).u32(v.result).u32(v.combatResult >>> 0).u16(v.damageToPlayer).i16(v.playerAbsorbed)
    .u16(v.damageToTarget).i16(v.targetAbsorbed).u32(v.simMs).bytes(v.tail).done();
}
/** Inverse of RPC 47. */
export function encodeRoundState(kind: number, m: Move, next: Move | null): Uint8Array {
  const w = new W().u8(0x47).u8(0).u8(m.flag).u8(m.tactic);
  writeMove(w, m);
  w.u16(0x1a).u32(kind);
  if (!next) return w.u8(0).u8(0).done();
  w.u8(1).u16(0).u8(next.flag).u8(next.tactic);
  writeMove(w, next);
  return w.done();
}

// ------------------------------------------------------------------------------------------------ combat view

/**
 * One 121-byte round entry (CombatRoundEntry; client.dll 6263ab10 sizes it, 6263ac00 reads it, 625f6580 schedules
 * approach, transition, main exchange, recovery and timed result commands). Slots refer to the init's fighter list.
 * Move references are (database rid << 32) | move id; ids come from the ILDB (src/formats/ilb.ts moveRef).
 */
export interface RoundEntry {
  firstSlot: number; secondSlot: number;
  firstApproachMs: number; secondApproachMs: number;
  /** Offsets from the combat centre (world units, f32). */
  firstOffset: [number, number, number]; secondOffset: [number, number, number];
  firstFacing: number; secondFacing: number;
  sequence: number;
  /** Time relative to the combat view's StartTime (ms). */
  startMs: number;
  secondDelayMs: number;
  firstDurationMs: number; secondDurationMs: number;
  flags: number;
  firstTransition: MoveRef; secondTransition: MoveRef; animation: MoveRef; firstRecovery: MoveRef; secondRecovery: MoveRef;
  /** 36 bytes of timed tactical/ability/style/result parameters (625f4ed0). mxo-hd writes the winner's and loser's
   * rolls as u32 at 0 and 4 and 0x1000 as u16 at 8 and 10; the rest is undecoded. */
  resultData: Uint8Array;
}
export interface MoveRef { id: number; rid: number }
export const ROUND_ENTRY_SIZE = 121;

export function decodeRoundEntry(b: Uint8Array, at = 0): RoundEntry {
  const r = new R(b, at);
  r.need(ROUND_ENTRY_SIZE, 'round entry');
  const ref = (): MoveRef => { const id = r.u32(), rid = r.u32(); return { id, rid }; };
  return {
    firstSlot: r.u8(), secondSlot: r.u8(), firstApproachMs: r.u16(), secondApproachMs: r.u16(),
    firstOffset: r.vec3f(), secondOffset: r.vec3f(), firstFacing: r.u8(), secondFacing: r.u8(), sequence: r.u16(),
    startMs: r.u32(), secondDelayMs: r.i16(), firstDurationMs: r.u16(), secondDurationMs: r.u16(), flags: r.u8(),
    firstTransition: ref(), secondTransition: ref(), animation: ref(), firstRecovery: ref(), secondRecovery: ref(),
    resultData: r.bytes(36),
  };
}
export function encodeRoundEntry(e: RoundEntry): Uint8Array {
  const w = new W().u8(e.firstSlot).u8(e.secondSlot).u16(e.firstApproachMs).u16(e.secondApproachMs);
  for (const v of e.firstOffset) w.f32(v);
  for (const v of e.secondOffset) w.f32(v);
  w.u8(e.firstFacing).u8(e.secondFacing).u16(e.sequence).u32(e.startMs).i16(e.secondDelayMs).u16(e.firstDurationMs).u16(e.secondDurationMs).u8(e.flags);
  for (const m of [e.firstTransition, e.secondTransition, e.animation, e.firstRecovery, e.secondRecovery]) w.u32(m.id).u32(m.rid);
  if (e.resultData.length !== 36) throw new Error('resultData must be 36 bytes');
  return w.bytes(e.resultData).done();
}

/**
 * Combat view part 01 (and the init's embedded record): `<centre f64 x3> <update counter u32> <fighter-change mask u32>
 * [removal mask u32 if bit 31] <handle u32 per set slot bit (slots 1..6)> <entry count u8> <entries>`.
 * Bit 31 of the change mask introduces a fighter-removal mask (client.dll 6263ac39..6263acd1): the final record sends
 * `80000000` and removal 3 (both slots).
 */
export interface RoundRecord {
  centre: [number, number, number];
  counter: number;
  changeMask: number;
  removedSlots: number[];
  /** Fighters whose handles changed, by slot. */
  fighters: { slot: number; handle: number }[];
  entries: RoundEntry[];
}

function readRoundRecord(r: R): RoundRecord {
  const centre = r.vec3d('centre'); const counter = r.u32('counter'); const changeMask = r.u32('change mask');
  const removedSlots: number[] = [];
  if (changeMask & 0x80000000) { const m = r.u32('removal mask'); for (let s = 0; s < 6; s++) if (m & (1 << s)) removedSlots.push(s + 1); }
  const fighters: { slot: number; handle: number }[] = [];
  for (let s = 0; s < 6; s++) if (changeMask & (1 << s)) fighters.push({ slot: s + 1, handle: r.u32('fighter handle') });
  const n = r.u8('entry count');
  const entries: RoundEntry[] = [];
  for (let i = 0; i < n; i++) { r.need(ROUND_ENTRY_SIZE, 'round entry'); entries.push(decodeRoundEntry(r.b, r.o)); r.o += ROUND_ENTRY_SIZE; }
  return { centre, counter, changeMask, removedSlots, fighters, entries };
}
export function encodeRoundRecord(v: RoundRecord): Uint8Array {
  const w = new W();
  for (const c of v.centre) w.f64(c);
  w.u32(v.counter).u32(v.changeMask);
  if (v.changeMask & 0x80000000) w.u32(v.removedSlots.reduce((m, s) => m | (1 << (s - 1)), 0));
  for (const f of [...v.fighters].sort((a, b) => a.slot - b.slot)) w.u32(f.handle);
  w.u8(v.entries.length);
  for (const e of v.entries) w.bytes(encodeRoundEntry(e));
  return w.done();
}

/** What a combat view (goid 55) update carries: part 01 the round record, part 02 its attributes (only Position). */
export interface CombatViewParts { record?: RoundRecord; position?: [number, number, number] }

/** The ILCombatHandler parts reader for views.ts (`ViewContext.parts[55]`). */
export const combatParts: PartsReader = (list, at, mask) => {
  if (mask & ~0x03) throw new CombatDecodeError(`combat view part mask ${mask.toString(16)}`);
  const r = new R(list, at);
  const value: CombatViewParts = {};
  if (mask & 0x01) value.record = readRoundRecord(r);
  if (mask & 0x02) {
    // IL_COMBAT_HANDLER update list: index 0 Position (24); HalfExtents / StartTime have no update index.
    const g = r.u8('combat attributes mask');
    if (g !== 0x01) throw new CombatDecodeError(`combat view attributes ${g.toString(16)}: only Position (01) is known`);
    value.position = r.vec3d('combat view position');
  }
  return { end: r.o, value };
};

/**
 * The master view's sized message (`01 00 02 <u16 length incl. itself> <body>`) as the combat init sends it: the body
 * is a view update of the combat view, `<combat view u16> 01 <round record>` (CombatPackets.BuildCombatInitialize:
 * length 46 without an entry, 167 with one).
 */
export interface CombatInit { combatView: number; record: RoundRecord }
export function decodeCombatInit(body: Uint8Array): CombatInit | null {
  if (body.length < 3 || body[2] !== 0x01) return null;
  const r = new R(body);
  const combatView = r.u16(); r.u8();
  try { const record = readRoundRecord(r); r.end('combat init'); return { combatView, record }; } catch (e) {
    if (e instanceof CombatDecodeError) return null;
    throw e;
  }
}
/** The sized message's body from a views.ts `sized` event (skip view 1, op 02, length). */
export const sizedBody = (list: Uint8Array, ev: { offset: number; length: number }) => list.subarray(ev.offset + 5, ev.offset + ev.length);

// ------------------------------------------------------------------------------------------------ special motions

/**
 * At-rest special motions (mxo-hd PR 1200, StealthShieldAbilities.BuildThrow / PlayThrow, AtRestSpecialMotion): a
 * targeted animation block naming one of the client's built-in actions in the Aggro stance, with the ability that
 * caused it:
 *
 *   own view:  `02 00 01 20 <counter> 01 0c <action> <ability u16> <target handle u32>`
 *   observers: `<caster view u16> 01 20 <counter> 01 0c <action> <ability u16> <target handle u32>` (BuildViewUpdate)
 *
 * i.e. state part (mask 01), flags 0x20 (animation block only), kind 01 (targeted: the handle is the receiver's own
 * view + spawn of the target), stance 0x0c Aggro. It is the same shape as a gunshot (`… 01 0c <class 37–3b> 81 00 |
 * 00 10 <target>`), told apart by the action byte: gunshots name the FreeAttack<weapon> actions 0x37–0x3b and carry
 * a hit/miss marker in the ability field, special motions name a FreeAttackWeaponSM* action and the ability id.
 * The action is the ability's `Ability/CastingScript` (279/280 Deadly / Crippling Throw 64 = 0x40, 130 Hindering Shot
 * 93 = 0x5d, 454 Deadly Shot 96 = 0x60; `CastingScriptIsAggroStance` 1 gives the stance).
 *
 * Names: the client's built-in action list (hds ClientDB.AnimationList, from the mxoemu action.txt dump of the
 * client's table), entries 0x40 and 0x54–0x60 and 0x79–0x7e, the FreeAttackWeaponSM* (special move) ones. The clip
 * is the stance's prefix and the action's name (`Aggro_FreeAttackWeaponSMKnifeThrow`); `tools/probe-throws.ts` checks
 * each one against animations.tbl.
 */
export const SPECIAL_MOTIONS: Readonly<Record<number, string>> = {
  0x40: 'FreeAttackWeaponSMKnifeThrow',
  0x54: 'FreeAttackWeaponSMPistolEvasion',
  0x55: 'FreeAttackWeaponSMPistolBarrage',
  0x56: 'FreeAttackWeaponSMPistolDisarmingShot',
  0x57: 'FreeAttackWeaponSMRifleBodyShot',
  0x58: 'FreeAttackWeaponSMRifleImmobilizingShot',
  // action.txt cuts this one's name at 39 characters ("…RifleRifleThreeRoundB"); animations.tbl has it in full.
  0x59: 'FreeAttackWeaponSMRifleRifleThreeRoundBurst',
  0x5a: 'FreeAttackWeaponSMSubMBulletSpray',
  0x5b: 'FreeAttackWeaponSMSubMSuppressionFire',
  0x5c: 'FreeAttackWeaponSMSubMControlledBurst',
  0x5d: 'FreeAttackWeaponSMPistolHinderingShot',
  0x5e: 'FreeAttackWeaponSMRifleSteadyAim',
  0x5f: 'FreeAttackWeaponSMRifleCripplingShot',
  0x60: 'FreeAttackWeaponSMRifleDeadlyShot',
  0x79: 'FreeAttackWeaponSMDualSubMDirectFire',
  0x7a: 'FreeAttackWeaponSMDualSubMFullAuto',
  0x7b: 'FreeAttackWeaponSMDualSubMFullAutoRedux',
  0x7c: 'FreeAttackWeaponSMDualSubMPinningFire',
  0x7d: 'FreeAttackWeaponSMMiniFlashBomb',
  0x7e: 'FreeAttackWeaponSMSubMCoveringFire',
};

/** The action bytes mxo-hd sends today (AtRestSpecialMotion.Actions and PlayThrow's default). */
export const SpecialMotionAction = { KnifeThrow: 0x40, PistolHinderingShot: 0x5d, RifleDeadlyShot: 0x60 } as const;

/** The animation block's stance byte for Aggro (StealthShieldAbilities.Aggro, CastingScriptIsAggroStance). */
export const AGGRO_STANCE = 0x0c;

export interface SpecialMotion { counter: number; action: number; name: string; ability: number; target: number }

/** The special motion an animation block names, or undefined (gunshots, emotes and everything else). */
export function specialMotionOf(b: { counter: number; kind: number; stance: number; action: number; ability: number; target?: number } | undefined): SpecialMotion | undefined {
  if (!b || b.kind !== 0x01 || b.stance !== AGGRO_STANCE || b.target === undefined) return undefined;
  const name = SPECIAL_MOTIONS[b.action];
  return name ? { counter: b.counter, action: b.action, name, ability: b.ability, target: b.target } : undefined;
}

/** The clip a special motion plays on the caster (Aggro stance prefix + the built-in action's name). */
export const specialMotionClip = (action: number) => (SPECIAL_MOTIONS[action] ? `Aggro_${SPECIAL_MOTIONS[action]}` : undefined);

/** The weapon a special motion's action belongs to (for the generic muzzle flash): by the action's name. */
export function specialMotionWeapon(action: number): 'thrown' | 'pistol' | 'rifle' | 'smg' | 'dualSmg' | undefined {
  const n = SPECIAL_MOTIONS[action];
  if (!n) return undefined;
  if (/KnifeThrow|FlashBomb/.test(n)) return 'thrown';
  if (/DualSubM/.test(n)) return 'dualSmg';
  if (/SubM/.test(n)) return 'smg';
  if (/Rifle/.test(n)) return 'rifle';
  return 'pistol';
}

/** Server writer for tests: StealthShieldAbilities.BuildThrow (own = with the `02 00` own-view prefix). */
export function encodeSpecialMotion(own: boolean, counter: number, ability: number, target: number, action: number = SpecialMotionAction.KnifeThrow): Uint8Array {
  const w = new W();
  if (own) w.u8(2).u8(0);
  return w.u8(1).u8(0x20).u8(counter).u8(1).u8(AGGRO_STANCE).u8(action).u16(ability).u32(target).done();
}

// ------------------------------------------------------------------------------------------------ view -> combat events

/** Semantic combat events from view lists (health, death, effects, stance, conditions, shots, combat views). */
export type CombatViewEvent =
  | { type: 'health'; view: number; health: number; max?: number }
  | { type: 'innerStrength'; view: number; value: number; max?: number }
  | { type: 'dead'; view: number; dead: boolean }
  | { type: 'effect'; view: number; effectId: number; counter?: number }
  | { type: 'combatantMode'; view: number; mode: number }
  | { type: 'conditions'; view: number; flags: number }
  | { type: 'npcState'; view: number; state: number }
  | { type: 'stance'; view: number; stance: number }
  | { type: 'noise'; view: number; level: number }
  | { type: 'combatStyle'; view: number; ability: number }
  /** An animation block with a target: a ranged shot (`<counter> 01 0c <class> 81 00|00 10 <target>`) or a paired emote. */
  | { type: 'action'; view: number; counter: number; kind: number; stance: number; action: number; hit?: boolean; target?: number; pos?: [number, number, number]; time?: number }
  /** An at-rest special motion (knife throw, Hindering Shot, Deadly Shot …: PlayThrow, see SPECIAL_MOTIONS). */
  | ({ type: 'specialMotion'; view: number } & SpecialMotion)
  /** An NPC death pose (state flags 0x10 with stance 0x0d / 0x05). */
  | { type: 'deathPose'; view: number; stance: number; block: Uint8Array; pos?: [number, number, number]; yaw?: number }
  | { type: 'position'; view: number; pos: [number, number, number]; yaw?: number; time?: number }
  | { type: 'combatView'; view: number; record?: RoundRecord; position?: [number, number, number] }
  | { type: 'combatInit'; combatView: number; record: RoundRecord }
  | { type: 'deleted'; view: number };

const u = (b: Uint8Array | undefined) => {
  if (!b) return undefined;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return b.length === 1 ? b[0] : b.length === 2 ? dv.getUint16(0, true) : b.length === 4 ? dv.getUint32(0, true) : undefined;
};

/** Combat-relevant content of one views.ts event. `list` is the list the event came from (for sized bodies). */
export function combatEventsFromView(ev: ViewEvent, list: Uint8Array): CombatViewEvent[] {
  const out: CombatViewEvent[] = [];
  if (ev.type === 'delete') { for (const v of ev.views) out.push({ type: 'deleted', view: v }); return out; }
  if (ev.type === 'sized') {
    const init = decodeCombatInit(sizedBody(list, ev));
    if (init) out.push({ type: 'combatInit', ...init });
    return out;
  }
  if (ev.type !== 'update') return out;
  const view = ev.view;
  if (ev.goid === GOID_IL_COMBAT_HANDLER) {
    const p = (ev.parts ?? {}) as CombatViewParts;
    out.push({ type: 'combatView', view, record: p.record, position: p.position });
    return out;
  }
  const s = ev.state;
  if (s) {
    const motion = specialMotionOf(s.block);
    if (motion) out.push({ type: 'specialMotion', view, ...motion });
    else if (s.block && s.block.target !== undefined) {
      // Shots: ability context 0x0081 = hit, 0x1000 = miss (CombatPackets.BuildRangedShot: bytes 81 00 / 00 10).
      const hit = s.block.ability === 0x0081 ? true : s.block.ability === 0x1000 ? false : undefined;
      out.push({ type: 'action', view, counter: s.block.counter, kind: s.block.kind, stance: s.block.stance, action: s.block.action, hit, target: s.block.target, pos: s.pos, time: s.time });
    }
    if (s.b10 && s.stance !== undefined) out.push({ type: 'deathPose', view, stance: s.stance, block: s.b10, pos: s.pos, yaw: s.yaw });
    else if (s.stance !== undefined) out.push({ type: 'stance', view, stance: s.stance });
    if (s.pos && !s.block) out.push({ type: 'position', view, pos: s.pos, yaw: s.yaw, time: s.time });
  }
  const a = ev.attrs;
  if (a) {
    const hp = u(a.Health);
    if (hp !== undefined) out.push({ type: 'health', view, health: hp, max: u(a.MaxHealth) });
    if (a.InnerStrengthAvailable) out.push({ type: 'innerStrength', view, value: u(a.InnerStrengthAvailable)!, max: u(a.InnerStrengthMax) });
    if (a.IsDead) out.push({ type: 'dead', view, dead: a.IsDead[0] !== 0 });
    if (a.EffectID) out.push({ type: 'effect', view, effectId: u(a.EffectID)!, counter: u(a.EffectCounter) });
    if (a.CombatantMode) out.push({ type: 'combatantMode', view, mode: a.CombatantMode[0] });
    if (a.ConditionStateFlags) out.push({ type: 'conditions', view, flags: u(a.ConditionStateFlags)! });
    if (a.CurrentState) out.push({ type: 'npcState', view, state: u(a.CurrentState)! });
    if (a.NoiseLevel) out.push({ type: 'noise', view, level: a.NoiseLevel[0] });
    if (a.CurCombatExclusiveAbility) out.push({ type: 'combatStyle', view, ability: u(a.CurCombatExclusiveAbility)! });
  }
  return out;
}
