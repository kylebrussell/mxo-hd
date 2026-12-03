/**
 * [parity] PARITY-GAPS #26 (part 2): the stock targeting and combat slash commands, as client.dll's command switch runs
 * them. The words come from the 116 ids its table holds (0x62254020 fills them; the switch 0x62256600..0x6225a2cc jumps
 * by string id), and every line below is the client's own string:
 *
 *   /targetenemy  0x600000d2 -> 0x622380b0  the first entry of the target manager's enemy list (0x622357a0) that may be
 *                 targeted: living hostile characters within 5000 (0x622303a0, 0x459c4000), nearest first (rebuilt by
 *                 0x622355a0, sorted by 0x62234860). None: "No enemy target in range." (0x60000085); the target stays.
 *   /targetdamage 0x600000d3 -> 0x62259838  sends `3b` (0x62133600, no body). The server's answer picks the target; the
 *                 server has no handler yet (PARITY-GAPS "Server gaps").
 *   /attack       0x600000cd -> 0x62259488  the `TbFC` action ("Close Combat", 0x01000019): engage the target
 *   /fire         0x600000ce -> 0x62259474  the `TbFr` action ("Fire!", 0xb200000d): Free Attack at the target
 *   /use <slot> [page]  0x600000d0 -> 0x6225935c  the tool bar's slot (1..10) on that page, else the shown one
 *                 (0x62261490: page < 20, slot < 10, else nothing); no slot: nothing
 *   /assist [handle]    0x60000062 -> 0x62258ebe  the named character (0x62234b10) or the target; none: "Not a valid
 *                 target." (0x600000d8); yourself: "You cannot assist yourself." (0x600000d9); else `81 50 <handle>`
 *                 (0x62241da0: the comm handle, view u16, spawn u8, 00). The server answers with the target; it has no
 *                 handler yet (PARITY-GAPS "Server gaps").
 *   /range        0x600000c7 -> 0x6225949c  "[%s] is %I meters away." (0x600000cf), ceil(distance / 100) (0x6286db58,
 *                 ceil); no target: "Not a valid target."; a nameless object is "object" (0x7a0001da)
 *   /face         0x6000005f -> 0x622590f7  turn to the target (the movement manager 0x629eca58, 0x6221c3d0); a hostile
 *                 player: "This command does not work on hostile players." (0xc60027b8); no target: nothing
 *   /loc          0x600000bd -> 0x62259647  "In: %s." (0x600000be) and "X: %I  Y: %I  Z: %I" (0x60000009), each
 *                 coordinate * 0.01 + 0.5 truncated (0x62872fa8, 0x6286daf0). The "In:" line names the zone object
 *                 the chat window holds (0x6211bb40, +0x94 / +0x90); which name that is isn't traced, so the web prints
 *                 only the coordinates (the stock client also skips the line when it has no zone).
 */
import * as E from '../../net/economy';

type V3 = readonly [number, number, number] | readonly number[];

export const COMBAT_CMD_STR = {
  notValidTarget: 0x600000d8, assistSelf: 0x600000d9, noEnemy: 0x60000085, range: 0x600000cf, object: 0x7a0001da,
  hostilePlayer: 0xc60027b8, locIn: 0x600000be, locXyz: 0x60000009,
} as const;
const FALLBACK: Record<number, string> = {
  [COMBAT_CMD_STR.notValidTarget]: 'Not a valid target.',
  [COMBAT_CMD_STR.assistSelf]: 'You cannot assist yourself.',
  [COMBAT_CMD_STR.noEnemy]: 'No enemy target in range.',
  [COMBAT_CMD_STR.range]: '[%s] is %I meters away.',
  [COMBAT_CMD_STR.object]: 'object',
  [COMBAT_CMD_STR.hostilePlayer]: 'This command does not work on hostile players.',
  [COMBAT_CMD_STR.locIn]: 'In: %s.',
  [COMBAT_CMD_STR.locXyz]: 'X: %I  Y: %I  Z: %I',
};
/** The target manager's enemy range (0x622303a0 checks 5000 against the target's offset). */
export const ENEMY_RANGE = 5000;
/** The tool bar's pages and slots (0x62261490's bounds). */
export const USE_PAGES = 20, USE_SLOTS = 10;

export interface CmdEntity { view: number; spawn: number; kind: string; name: string; pos: V3 | null; dead?: boolean }
export interface CombatCommandHost {
  sys(text: string): void;
  str(id: number): string | undefined;
  rpc(b: Uint8Array): void;
  self(): { view: number; name: string; feet: V3 | null };
  entities(): CmdEntity[];
  target(): number | null;
  setTarget(view: number): void;
  /** Whether you may fight this character: a living NPC that isn't a mission friend, a flagged or duelling player. */
  hostile(e: CmdEntity): boolean;
  engage(): void;
  fire(): void;
  /** The tool bar's shown page (0-based) and casting the slot on a page. */
  pane(): number;
  castSlot(page: number, slot: number): void;
  face(pos: V3): void;
  /** The zone's name for /loc's "In: %s." line, or null (client.dll 0x6211bb40's zone object isn't traced yet). */
  district?(): string | null;
}

export const cmdStr = (id: number, str?: (id: number) => string | undefined) => str?.(id) ?? FALLBACK[id] ?? '';
/** Fills %s / %I / %d in order, as the client's formatter does for these lines. */
export function fill(fmt: string, ...args: (string | number)[]): string {
  let i = 0;
  return fmt.replace(/%[1-9]?[sIdU]/g, () => String(args[i++] ?? ''));
}
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The enemies /targetenemy picks from: hostile, living, within ENEMY_RANGE, nearest first. */
export function enemyList(h: Pick<CombatCommandHost, 'self' | 'entities' | 'hostile'>): CmdEntity[] {
  const me = h.self();
  if (!me.feet) return [];
  const feet = me.feet;
  return h.entities()
    .filter((e) => e.view !== me.view && !e.dead && e.pos && (e.kind === 'npc' || e.kind === 'player') && h.hostile(e) && dist(e.pos, feet) <= ENEMY_RANGE)
    .sort((a, b) => dist(a.pos!, feet) - dist(b.pos!, feet));
}

export function targetEnemy(h: CombatCommandHost): void {
  const e = enemyList(h)[0];
  if (!e) { h.sys(cmdStr(COMBAT_CMD_STR.noEnemy, h.str)); return; }
  if (h.target() !== e.view) h.setTarget(e.view);
}

/** `3b`: /targetdamage (0x62133600). */
export const targetDamageRecord = () => new Uint8Array([0x3b]);
/** `81 50 <view u16> <spawn u8> 00`: /assist (0x62241da0). */
export function assistRecord(handle: number): Uint8Array {
  const b = new Uint8Array(6); b[0] = 0x81; b[1] = 0x50; new DataView(b.buffer).setUint32(2, handle >>> 0, true); return b;
}

const byName = (h: CombatCommandHost, name: string) => {
  const n = name.toLowerCase(), me = h.self();
  if (me.name && me.name.toLowerCase() === n) return { view: me.view, spawn: 0, kind: 'player', name: me.name, pos: me.feet } as CmdEntity;
  return h.entities().find((e) => e.name.toLowerCase() === n) ?? null;
};
const targetEntity = (h: CombatCommandHost) => { const t = h.target(); return t == null ? null : h.entities().find((e) => e.view === t) ?? null; };

export function assist(h: CombatCommandHost, name: string): void {
  const t = name.trim() ? byName(h, name.trim()) : targetEntity(h);
  if (!t) { h.sys(cmdStr(COMBAT_CMD_STR.notValidTarget, h.str)); return; }
  if (t.view === h.self().view) { h.sys(cmdStr(COMBAT_CMD_STR.assistSelf, h.str)); return; }
  h.rpc(assistRecord(E.handleOf(t.view, t.spawn)));
}

export function range(h: CombatCommandHost): void {
  const t = targetEntity(h), feet = h.self().feet;
  if (!t || !t.pos || !feet) { h.sys(cmdStr(COMBAT_CMD_STR.notValidTarget, h.str)); return; }
  const name = t.name || cmdStr(COMBAT_CMD_STR.object, h.str);
  h.sys(fill(cmdStr(COMBAT_CMD_STR.range, h.str), name, Math.ceil(dist(t.pos, feet) / 100)));
}

export function face(h: CombatCommandHost): void {
  const t = targetEntity(h);
  if (!t || !t.pos) return;
  if (t.kind === 'player' && h.hostile(t)) { h.sys(cmdStr(COMBAT_CMD_STR.hostilePlayer, h.str)); return; }
  h.face(t.pos);
}

/** /use <slot> [page]: both 1-based, as typed (`_wtoi` - 1). */
export function useSlot(h: CombatCommandHost, args: string): void {
  const [a, b] = args.trim().split(/\s+/).filter(Boolean);
  if (!a) return;
  const slot = (parseInt(a, 10) || 0) - 1;
  const page = b ? (parseInt(b, 10) || 0) - 1 : h.pane();
  if (page < 0 || page >= USE_PAGES || slot < 0 || slot >= USE_SLOTS) return;
  h.castSlot(page, slot);
}

/** /loc's two lines. */
export function locLines(feet: V3, district: string | null, str?: (id: number) => string | undefined): string[] {
  const c = (v: number) => Math.trunc(v * 0.01 + 0.5);
  const out: string[] = [];
  if (district) out.push(fill(cmdStr(COMBAT_CMD_STR.locIn, str), district));
  out.push(fill(cmdStr(COMBAT_CMD_STR.locXyz, str), c(feet[0]), c(feet[1]), c(feet[2])));
  return out;
}
