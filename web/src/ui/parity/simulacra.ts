/**
 * The stock Simulacra window (docs/PARITY-GAPS.md #16; docs/CODER-PETS.md), as client.dll 7.6005's viewsimulacra.cpp
 * (view 0x41) drives it:
 *  - Server 81 76 registers a simulacrum (46 bytes: reserved, SimulacraID u8, name[32], status[10]) and opens the window
 *    (consumer 0x625de800, SVOp); 81 78 <id> <status[10]> updates it; 81 77 <id> removes it, closing the window when
 *    the last one goes (SVCl). Status: reserved, Health u16, MaxHealth u16, CurrentCommand u8, CurrentStance u8,
 *    Level u8, Buffer u16.
 *  - The window (0x620f0690): the name, "%I" level (tooltip "Level: %I"), Health and Buffer bars (tooltips "Health"
 *    / "Buffer" with "%U/%U"), the current command lit among Stay (0) / Attack (2) / Follow (3) and the stance among
 *    Defensive (0) / Aggressive (1) / Passive (2) (0x620ef180 / 0x620ef200).
 *  - Buttons (dispatcher 0x620f0070), all for the current simulacrum (ID 0xfe): Stay 81 7a fe 00, Deactivate
 *    81 7a fe 01, Follow 81 7a fe 03, Attack 81 7b fe 02 <view u16> <spawn u16> (the selected target), Defensive /
 *    Aggressive / Passive 81 7c fe 05 00|01|02. A press lights its button at once (0x620efa60), the server's 81 78
 *    confirms it. Close (SVCl) closes the window.
 */
import type { UiaLayout } from '../../formats/uia';
import { Win, type WinHost } from '../s8social/win';
import { fillParams, layoutTextures } from '../uia/render';

export const SIMULACRA_LAYOUT = { rid: 0x6a000000, root: 'Simulacra_Window_Main' } as const;
export const CURRENT = 0xfe;
export const COMMAND = { stay: 0, deactivate: 1, attack: 2, follow: 3, mode: 5 } as const;
export const STANCE = { defensive: 0, aggressive: 1, passive: 2 } as const;
export const SIM_STR = { level: 0x24000112, levelTip: 0x7a000274, pair: 0x8000003e, health: 0x010003c5, buffer: 0x02000072 } as const;
export const SIM_FALLBACK: Record<number, string> = { [SIM_STR.level]: '%I', [SIM_STR.levelTip]: 'Level: %I', [SIM_STR.pair]: '%U/%U', [SIM_STR.health]: 'Health', [SIM_STR.buffer]: 'Buffer' };

export interface SimStatus { health: number; maxHealth: number; command: number; stance: number; level: number; buffer: number }
export interface Simulacrum extends SimStatus { id: number; name: string }

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const status = (b: Uint8Array, o: number): SimStatus => ({ health: u16(b, o + 1), maxHealth: u16(b, o + 3), command: b[o + 5], stance: b[o + 6], level: b[o + 7], buffer: u16(b, o + 8) });

export type SimRecord = { kind: 'register'; sim: Simulacrum } | { kind: 'update'; id: number; status: SimStatus } | { kind: 'remove'; id: number };
export function parseSimulacra(b: Uint8Array): SimRecord | null {
  if (b[0] !== 0x81) return null;
  if (b[1] === 0x76 && b.length >= 46) {
    let end = 4;
    while (end < 36 && b[end]) end++;
    const name = String.fromCharCode(...b.subarray(4, end));
    return { kind: 'register', sim: { id: b[3], name, ...status(b, 36) } };
  }
  if (b[1] === 0x78 && b.length >= 13) return { kind: 'update', id: b[2], status: status(b, 3) };
  if (b[1] === 0x77 && b.length >= 3) return { kind: 'remove', id: b[2] };
  return null;
}

export const orderRecord = (command: number, id = CURRENT) => new Uint8Array([0x81, 0x7a, id, command]);
export const attackRecord = (view: number, spawn: number, id = CURRENT) => new Uint8Array([0x81, 0x7b, id, COMMAND.attack, view & 0xff, view >> 8, spawn & 0xff, spawn >> 8]);
export const stanceRecord = (stance: number, id = CURRENT) => new Uint8Array([0x81, 0x7c, id, COMMAND.mode, stance]);

export interface SimulacraDeps {
  send(b: Uint8Array, note: string): void;
  /** The selected target's view and spawn (Attack), or null. */
  target(): { view: number; spawn: number } | null;
  str(id: number): string | undefined;
  changed(): void;
}

/** The registered simulacra (the client keeps a list; the window shows the latest). */
export class SimulacraModel {
  readonly sims = new Map<number, Simulacrum>();
  current: number | null = null;
  /** Records sent (for checks). */
  readonly sent: { what: string; at: number }[] = [];
  /** The command / stance lit before the server's 81 78 confirms it. */
  pending: { command?: number; stance?: number } = {};
  constructor(private d: SimulacraDeps) {}
  get sim() { return this.current != null ? this.sims.get(this.current) ?? null : null; }
  onRpc(b: Uint8Array): boolean {
    const r = parseSimulacra(b);
    if (!r) return false;
    if (r.kind === 'register') { this.sims.set(r.sim.id, r.sim); this.current = r.sim.id; this.pending = {}; }
    else if (r.kind === 'update') { const s = this.sims.get(r.id); if (s) Object.assign(s, r.status); this.pending = {}; }
    else { this.sims.delete(r.id); if (this.current === r.id) this.current = [...this.sims.keys()].pop() ?? null; }
    this.d.changed();
    return true;
  }
  private send(b: Uint8Array, what: string) { this.sent.push({ what, at: performance.now() }); this.d.send(b, what); }
  order(command: number) { this.pending.command = command; this.send(orderRecord(command), `81 7a fe ${command}`); this.d.changed(); }
  attack() {
    const t = this.d.target();
    if (!t) return false;
    this.pending.command = COMMAND.attack;
    this.send(attackRecord(t.view, t.spawn), `81 7b fe 02 view ${t.view} spawn ${t.spawn}`);
    this.d.changed();
    return true;
  }
  stance(stance: number) { this.pending.stance = stance; this.send(stanceRecord(stance), `81 7c fe 05 ${stance}`); this.d.changed(); }
  str(id: number, ...a: (string | number)[]) { const t = this.d.str(id) ?? SIM_FALLBACK[id] ?? ''; return a.length ? fillParams(t, ...a) : t; }
}

const BUTTONS: [string, (m: SimulacraModel) => void][] = [
  ['Simulacra_Button_Stay', (m) => m.order(COMMAND.stay)], ['Simulacra_Button_Deactivate', (m) => m.order(COMMAND.deactivate)],
  ['Simulacra_Button_Follow', (m) => m.order(COMMAND.follow)], ['Simulacra_Button_Attack', (m) => { m.attack(); }],
  ['Simulacra_Button_Defensive', (m) => m.stance(STANCE.defensive)], ['Simulacra_Button_Aggressive', (m) => m.stance(STANCE.aggressive)],
  ['Simulacra_Button_Passive', (m) => m.stance(STANCE.passive)],
];
const COMMAND_BUTTON: Record<number, string> = { [COMMAND.stay]: 'Simulacra_Button_Stay', [COMMAND.attack]: 'Simulacra_Button_Attack', [COMMAND.follow]: 'Simulacra_Button_Follow' };
const STANCE_BUTTON: Record<number, string> = { [STANCE.defensive]: 'Simulacra_Button_Defensive', [STANCE.aggressive]: 'Simulacra_Button_Aggressive', [STANCE.passive]: 'Simulacra_Button_Passive' };

export class SimulacraWindow {
  win: Win | null = null;
  /** Closed by its own Close (SVCl) until the next registration. */
  private closedFor: number | null = null;
  private shownFor: number | null = null;
  constructor(private host: WinHost, readonly m: SimulacraModel, private layout: () => Promise<UiaLayout | null>) {}
  get isOpen() { return !!this.win?.isOpen; }

  /** Toggles Simulacra.uia when the player has an active simulacrum (Compass Character -> Simulacra, TSim). */
  toggle() {
    if (this.isOpen) { this.closedFor = this.m.current; this.win?.show(false); return; }
    if (this.m.sim) { this.closedFor = null; void this.sync(); }
  }

  /** Call on every model change: opens on a registration, closes when the last simulacrum goes. */
  async sync() {
    const s = this.m.sim;
    if (!s) { this.win?.show(false); this.shownFor = null; return; }
    if (this.closedFor === s.id) return;
    if (!this.win) {
      const l = await this.layout();
      if (!l || this.win) { this.render(); return; }
      // Its art is its own textures: have them before the window is skinned (Win only starts loading them).
      await this.host.ctx().art.preload(layoutTextures(l)).catch(() => undefined);
      if (this.win) { this.render(); return; }
      const w = (this.win = new Win(this.host, 'simulacra', l, [SIMULACRA_LAYOUT.root]));
      for (const [n, f] of BUTTONS) w.view.onClick(n, () => f(this.m));
      w.view.onClick('Simulacra_Button_Close', () => { this.closedFor = this.m.current; this.win?.show(false); });
    }
    if (this.shownFor !== s.id) { this.shownFor = s.id; this.closedFor = null; }
    this.win.show(true);
    this.render();
  }
  render() {
    const s = this.m.sim, w = this.win;
    if (!s || !w?.isOpen) return;
    const v = w.view;
    v.text('Simulacra_Label_Name', s.name);
    v.text('Simulacra_StaticText_Level', this.m.str(SIM_STR.level, s.level));
    const lv = v.node('Simulacra_StaticText_Level');
    if (lv) lv.el.title = this.m.str(SIM_STR.levelTip, s.level);
    v.progress('Simulacra_Progress_Health', s.maxHealth ? s.health / s.maxHealth : 0);
    const hp = v.node('Simulacra_Progress_Health');
    if (hp) hp.el.title = `${this.m.str(SIM_STR.health)}\n${this.m.str(SIM_STR.pair, s.health, s.maxHealth)}`;
    v.progress('Simulacra_Progress_Buffer', 0); // the Buffer's maximum is never sent (its meaning is not established)
    const bf = v.node('Simulacra_Progress_Buffer');
    if (bf) bf.el.title = `${this.m.str(SIM_STR.buffer)}\n${this.m.str(SIM_STR.pair, s.buffer, 0)}`;
    const command = this.m.pending.command ?? s.command, stance = this.m.pending.stance ?? s.stance;
    for (const [c, n] of Object.entries(COMMAND_BUTTON)) v.checked(n, Number(c) === command);
    for (const [c, n] of Object.entries(STANCE_BUTTON)) v.checked(n, Number(c) === stance);
  }
  reset() { this.win?.show(false); this.win = null; this.shownFor = null; this.closedFor = null; }
}
