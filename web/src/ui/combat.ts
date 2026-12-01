/**
 * Combat HUD components (separate from the Stage 5 panels so the .uia work can re-skin them): floating damage
 * numbers at the hit, a combat log, a buff bar from `80 bc` modifier records, the round / tactic display, and the
 * combat action buttons (engage, tactics, withdraw, fire, stand down). It is a `HudSink` for the combat controller
 * (src/combat/types.ts HudEvent) and is driven by nothing else.
 *
 *   const ui = new CombatHud(container, { name, abilityName, project, actions });
 *   controller sinks.hud = ui;          // ui.emit(e)
 *   ui.frame(viewProj, width, height);  // each frame: positions the floating numbers
 */
import type { EntityId, HudEvent, Vec3 } from '../combat/types';
import { RoundResult, Tactic } from '../net/combat';
import { h } from './dom';
import { healAmount, readabilityPrefs, showCombatText, type CombatTextKind } from './readability-prefs';

export const COMBAT_CSS = `
.mxo-combat { position: fixed; inset: 0; pointer-events: none; z-index: 11; }
.mxo-cp { pointer-events: auto; font: 12px/1.35 Tahoma, Verdana, ui-sans-serif, sans-serif; color: #cfe8d0; }
.mxo-combat > .mxo-cp { position: absolute; background: rgba(4, 14, 8, .82); border: 1px solid #2f6b3c; border-radius: 4px; }
.mxo-cp h3 { margin: 0; padding: 2px 8px; font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: #8fe39b; background: #0d2a15; border-bottom: 1px solid #2f6b3c; }
.mxo-combat > .clog { left: 8px; bottom: 236px; width: 340px; }
.mxo-cp.clog .lines { height: 120px; overflow: auto; padding: 3px 6px; font-size: 11px; }
/* In a host panel the log fills its rect and scrolls (the lines box must be the scroll container). */
.mxo-cp.clog.framed { height: 100%; display: flex; flex-direction: column; }
.mxo-cp.clog.framed .lines { flex: 1; min-height: 0; height: auto; }
.mxo-cp .hit { color: #ff9a7a; } .mxo-cp .got { color: #ff5a5a; } .mxo-cp .miss { color: #8a9a8a; }
.mxo-cp .round { color: #e0e090; } .mxo-cp .buffl { color: #8fd0ff; } .mxo-cp .sys { color: #b0c0b0; }
.mxo-combat > .cbar { left: 50%; bottom: 92px; transform: translateX(-50%); }
.mxo-cp.cbar { display: flex; gap: 4px; padding: 4px 6px; align-items: center; }
.mxo-cp button { font: inherit; color: #d8f5da; background: #0c2414; border: 1px solid #3a7a48; border-radius: 3px; padding: 2px 7px; cursor: pointer; }
.mxo-cp button:hover { background: #164226; } .mxo-cp button.on { background: #2a6a3a; border-color: #8fe39b; }
.mxo-combat > .cround { left: 50%; top: 96px; transform: translateX(-50%); }
.mxo-cp.cround { padding: 3px 10px; text-align: center; min-width: 260px; }
.mxo-cp.cround b { color: #e8ffe8; }
.mxo-combat > .buffs { left: 50%; top: 64px; transform: translateX(-102%); background: none; border: none; }
.mxo-cp.buffs { display: flex; gap: 3px; flex-wrap: wrap; max-width: 250px; min-height: 28px; }
.mxo-cp .buff { width: 26px; height: 26px; border: 1px solid #3a7a48; border-radius: 3px; background: #0c2414 center / cover no-repeat; position: relative; font-size: 9px; overflow: hidden; }
.mxo-cp .buff.debuff { border-color: #a04040; }
.mxo-cp .buff span { position: absolute; right: 1px; bottom: 0; color: #fff; text-shadow: 0 0 2px #000; }
.mxo-cp .buff i { position: absolute; left: 1px; top: 0; font-style: normal; color: #cfe; font-size: 8px; line-height: 9px; }
.mxo-combat .dmg { position: absolute; left: 0; top: 0; font: bold 20px/1 Tahoma, sans-serif; color: #ffd040; text-shadow: 0 0 3px #000, 0 0 6px #000; will-change: transform, opacity; transform-origin: center bottom; white-space: nowrap; }
.mxo-combat .dmg.incoming { color: #ff7070; }
.mxo-combat .dmg.miss { color: #c0c0c0; }
.mxo-combat .dmg.heal { color: #85efa7; }
.mxo-combat .dmg.xp { color: #a3ccff; }
.mxo-combat[data-safe-palette] .dmg.incoming { color: #e69f00; }
.mxo-combat[data-safe-palette] .dmg.outgoing { color: #f0e442; }
.mxo-combat[data-safe-palette] :is(.dmg.heal, .dmg.xp) { color: #56b4e9; }
`;

export interface CombatHudOptions {
  /** Display name of an entity (view). */
  name(e: EntityId | undefined): string;
  /** Ability / buff name and icon (Stage 5 GameData). */
  ability?(id: number): Promise<{ name: string; icon?: string }>;
  /** World position for floating text over an entity (above its head), or undefined. */
  anchor(e: EntityId): Vec3 | undefined;
  /** The own player's entity (view 2). */
  self: EntityId;
  actions?: {
    engage?(): void; tactic?(t: Tactic): void; withdraw?(): void; fire?(): void; standDown?(): void;
  };
}

interface Floater {
  /** The DOM number (`?combattext=dom`); in canvas mode the text and its sprite. */
  el: HTMLElement | null; text: string; entity: EntityId; at: number; kind: CombatTextKind;
  sprite?: TextSprite;
  /** Where it was drawn last (CSS px: left, top, right, bottom), for checks. */
  box?: [number, number, number, number];
}
/** A floating number's text drawn once at its largest (the pop's 1.3x), in device px. */
interface TextSprite { canvas: HTMLCanvasElement | null; w: number; h: number; font: number; color: string; k: number; /** the text's width at scale 1, CSS px */ tw: number }

/** The .dmg CSS's colours (COMBAT_CSS) by kind, and with the safe palette. */
export function combatTextColor(kind: CombatTextKind, safePalette: boolean): string {
  if (safePalette) {
    if (kind === 'incoming') return '#e69f00';
    if (kind === 'outgoing') return '#f0e442';
    if (kind === 'heal' || kind === 'xp') return '#56b4e9';
  }
  return kind === 'incoming' ? '#ff7070' : kind === 'miss' ? '#c0c0c0' : kind === 'heal' ? '#85efa7' : kind === 'xp' ? '#a3ccff' : '#ffd040';
}
/** The largest scale a number is drawn at (the pop at its start: 1 + 1.5 x 0.2). */
const POP_MAX = 1.3;

export function stackCombatText(anchorY: number, scaledHeight: number, availableY = Infinity) {
  const bottom = Math.min(anchorY, availableY);
  return { bottom, nextBottom: bottom - scaledHeight - 6 };
}
interface Buff { record: number; ability: number; kind: number; stat: number; value: number; until: number | null; el: HTMLElement }

/** `80 bc` kinds shown in the buff bar: stat buffs, states, linked records (tactic/style). Passives (0x45 ...) are counted only. */
export const BUFF_KINDS = new Set([0x15, 0x19, 0x1d]);
const TACTIC_NAMES = ['Speed', 'Power', 'Grab', 'Block'];

let cssInjected = false;

export class CombatHud {
  readonly root: HTMLElement;
  private lines: HTMLElement;
  private roundEl: HTMLElement;
  private buffsEl: HTMLElement;
  private floaters: Floater[] = [];
  /**
   * docs/PERF.md "HUD round 5": the floating numbers draw into one canvas (each text a sprite drawn once); as DOM
   * elements moved by transform, every frame of a fight made the browser layerize the page again. `?combattext=dom`
   * (or `textDomMode`) keeps the DOM numbers.
   */
  textDomMode = typeof location !== 'undefined' && new URLSearchParams(location.search).get('combattext') === 'dom';
  private textCanvas: HTMLCanvasElement | null = null;
  private textDrawn = false;
  /** What the last frame drew (device px: x0, y0, x1, y1): only that is cleared. */
  private textDirty = [0, 0, 0, 0];
  private textCtx: CanvasRenderingContext2D | null = null;
  private buffs = new Map<number, Buff>();
  private health = new Map<EntityId, number>();
  private reading = readabilityPrefs();
  private tacticButtons = new Map<Tactic, HTMLButtonElement>();
  /** Everything shown, for checks: damage numbers by entity, log lines, buffs, rounds. */
  readonly shown = { damage: [] as { entity: EntityId; amount: number; at: number }[], log: [] as string[], rounds: 0, passives: 0, buffsOn: 0, buffsOff: 0 };
  inCombat = false;
  tactic: Tactic | null = null;

  constructor(container: HTMLElement, private o: CombatHudOptions) {
    if (!cssInjected) { document.head.append(h('style', {}, COMBAT_CSS)); cssInjected = true; }
    this.root = h('div', { class: 'mxo-combat' });
    container.append(this.root);
    this.lines = h('div', { class: 'lines' });
    this.logEl = h('div', { class: 'mxo-cp clog' }, h('h3', {}, 'Combat log'), this.lines);
    this.roundEl = h('div', { class: 'mxo-cp cround', style: { display: 'none' } });
    this.buffsEl = h('div', { class: 'mxo-cp buffs' });
    const a = o.actions ?? {};
    const bar = this.barEl = h('div', { class: 'mxo-cp cbar' },
      h('button', { title: 'Close combat with the target (G, 40)', onclick: () => a.engage?.() }, 'Engage'),
      ...([Tactic.Speed, Tactic.Power, Tactic.Grab, Tactic.Block] as Tactic[]).map((t) => {
        const b = h('button', { title: `${TACTIC_NAMES[t]} tactic (T cycles, 42)`, onclick: () => a.tactic?.(t) }, TACTIC_NAMES[t]) as HTMLButtonElement;
        this.tacticButtons.set(t, b);
        return b;
      }),
      h('button', { title: 'Withdraw (Q, 44 01)', onclick: () => a.withdraw?.() }, 'Withdraw'),
      h('button', { title: 'Free fire at the target (R, 3d 01, 41)', onclick: () => a.fire?.() }, 'Fire'),
      h('button', { title: 'Stand down (X, 3d 00)', onclick: () => a.standDown?.() }, 'Stand down'));
    this.root.append(this.logEl, this.roundEl, this.buffsEl, bar);
  }

  /**
   * The panels, for a host HUD to place (Stage 5/.uia `hud.addPanel`): until then they sit in this component's own
   * overlay. Design-space rects at 800×600 next to the client's layouts.
   */
  panels(): { id: string; el: HTMLElement; rect: { x: number; y: number; w: number; h: number }; title?: string }[] {
    return [
      { id: 'combat-log', el: this.logEl, rect: { x: 4, y: 330, w: 250, h: 110 }, title: 'Combat' },
      { id: 'combat-round', el: this.roundEl, rect: { x: 260, y: 70, w: 280, h: 22 } },
      { id: 'combat-buffs', el: this.buffsEl, rect: { x: 210, y: 46, w: 190, h: 28 } },
      { id: 'combat-actions', el: this.barEl, rect: { x: 230, y: 505, w: 340, h: 26 } },
    ];
  }

  /** The host HUD's look (uia view): log colours and font from the client's colormap. */
  applySkin(skin: { color(name: string, fallback?: string): string; font: { small: number; family: string } } | undefined) {
    const set = (cls: string, name: string, fb: string) => this.root.ownerDocument.querySelectorAll<HTMLElement>(`.mxo-cp .${cls}`).forEach((el) => { el.style.color = skin ? skin.color(name, fb) : ''; });
    this.colors = skin ? {
      hit: skin.color('Text_Chat_System_Combat_Dmg_Other', '#ff9a7a'), got: skin.color('Text_Chat_System_Combat_Dmg_Self', '#ff5a5a'),
      miss: skin.color('Text_Chat_System_Combat_Miss', '#8a9a8a'), round: skin.color('Text_Chat_System_Combat', '#e0e090'),
    } : null;
    for (const [cls, name, fb] of [['hit', 'Text_Chat_System_Combat_Dmg_Other', '#ff9a7a'], ['got', 'Text_Chat_System_Combat_Dmg_Self', '#ff5a5a'],
      ['miss', 'Text_Chat_System_Combat_Miss', '#8a9a8a'], ['round', 'Text_Chat_System_Combat', '#e0e090']] as const) set(cls, name, fb);
    for (const el of [this.logEl, this.roundEl, this.barEl]) {
      el.style.fontFamily = skin ? skin.font.family : '';
      el.style.fontSize = skin ? skin.font.small + 'px' : '';
    }
    this.logEl.classList.toggle('framed', !!skin);
    this.logEl.querySelector('h3')!.style.display = skin ? 'none' : '';
  }
  private colors: Record<string, string> | null = null;
  private logEl: HTMLElement;
  private barEl: HTMLElement;

  destroy() { this.root.remove(); }

  log(text: string, cls = 'sys') {
    const time = new Date().toTimeString().slice(0, 8);
    const line = h('div', { class: cls }, h('span', { style: { color: '#6a8a70' } }, time + ' '), text);
    if (this.colors?.[cls]) line.style.color = this.colors[cls];
    this.lines.append(line);
    while (this.lines.childElementCount > 200) this.lines.firstElementChild!.remove();
    this.lines.scrollTop = this.lines.scrollHeight;
    this.shown.log.push(text);
    if (this.shown.log.length > 500) this.shown.log.shift();
  }

  setTactic(t: Tactic | null) {
    this.tactic = t;
    for (const [k, b] of this.tacticButtons) b.classList.toggle('on', k === t);
  }

  /** HudSink. */
  emit(e: HudEvent): void {
    const n = (x: EntityId | undefined) => this.o.name(x);
    switch (e.type) {
      case 'combatStart':
        this.inCombat = true;
        this.log(`Combat: ${e.fighters.map((f) => n(f.entity)).join(' vs ')}`, 'round');
        this.roundEl.style.display = '';
        this.roundEl.textContent = 'Interlock';
        break;
      case 'combatEnd':
        this.inCombat = false;
        this.log(`Combat over (${e.reason === 'final' ? 'final round' : 'view closed'})`, 'round');
        setTimeout(() => { if (!this.inCombat) this.roundEl.style.display = 'none'; }, 3000);
        break;
      case 'round': {
        this.shown.rounds++;
        const pt = TACTIC_NAMES[e.playerTactic] ?? e.playerTactic, ot = TACTIC_NAMES[e.opponentTactic] ?? e.opponentTactic;
        const what = e.resultNames.filter((x) => x !== 'oneHit').join(', ');
        if (e.target !== undefined && (e.result & RoundResult.NO_HIT) && !(e.result & RoundResult.WITHDRAW)) {
          this.floater(e.target, 'miss', 'miss');
        }
        this.roundEl.style.display = '';
        this.roundEl.innerHTML = '';
        this.roundEl.append(h('b', {}, `Round ${e.round + 1}`), ` · you ${pt} (${e.playerRoll}) vs ${ot} (${e.opponentRoll}) · `,
          h('b', {}, e.won ? 'you win' : 'they win'), what ? ` · ${what}` : '');
        this.log(`Round ${e.round + 1}: ${pt} ${e.playerRoll} vs ${ot} ${e.opponentRoll}, ${e.won ? 'won' : 'lost'}${what ? ' (' + what + ')' : ''}` +
          `${e.damageToTarget ? `, ${n(e.target)} takes ${e.damageToTarget}` : ''}${e.damageToPlayer ? `, you take ${e.damageToPlayer}` : ''}`, 'round');
        break;
      }
      case 'nextMove':
        this.setTactic(e.tactic as Tactic);
        if (e.withdrawing) this.log('Withdrawing…');
        break;
      case 'damage': this.damage(e.entity, e.amount, e.absorbed); break;
      case 'health': this.updateHealth(e.entity, e.health); break;
      case 'death': this.seedHealth(e.entity, 0); this.log(`${n(e.entity)} ${e.entity === this.o.self ? 'have' : 'has'} been defeated.`, e.entity === this.o.self ? 'got' : 'hit'); break;
      case 'revive': this.log(`${n(e.entity)} ${e.entity === this.o.self ? 'are' : 'is'} back on their feet.`); break;
      case 'targetLock': if (e.locked) this.log(`Locked on ${n(e.target)}`); break;
      case 'refused': this.ability(e.ability).then((a) => this.log(`${a} refused (error ${e.error})`, 'miss')); break;
      case 'cast': this.ability(e.ability).then((a) => this.log(`Casting ${a} (${e.seconds.toFixed(1)} s)`, 'buff')); break;
      case 'modifier': this.modifier(e); break;
      case 'combatLog': this.log(e.text, e.hit ? (e.attackerIsYou ? 'hit' : 'got') : 'miss'); break;
      case 'shot':
        this.log(`${n(e.shooter)} ${e.shooter === this.o.self ? 'fire' : 'fires'} at ${n(e.target)}${e.hit === undefined ? '' : e.hit ? ': hit' : ': miss'}`, e.hit ? (e.shooter === this.o.self ? 'hit' : 'got') : 'miss');
        if (e.hit === false && e.target !== undefined) this.floater(e.target, 'miss', 'miss');
        break;
      case 'specialMotion': this.ability(e.ability).then((a) => this.log(`${n(e.caster)}: ${a} at ${n(e.target)}`, e.caster === this.o.self ? 'hit' : 'got')); break;
      case 'loot': this.log('Loot available'); break;
      case 'openerStart': this.log(`${e.fighters.map((f) => n(f.entity)).join(' → ')}: ${e.name}`, 'hit'); break;
      default: break;
    }
  }

  private ability(id: number): Promise<string> {
    return this.o.ability ? this.o.ability(id).then((a) => a.name, () => `ability ${id}`) : Promise.resolve(`ability ${id}`);
  }

  private damage(entity: EntityId, amount: number, absorbed: number) {
    this.shown.damage.push({ entity, amount, at: performance.now() });
    this.floater(entity, String(amount), entity === this.o.self ? 'incoming' : 'outgoing');
    this.log(`${this.o.name(entity)} ${entity === this.o.self ? 'take' : 'takes'} ${amount} damage${absorbed ? ` (${Math.abs(absorbed)} absorbed)` : ''}`, entity === this.o.self ? 'got' : 'hit');
  }

  seedHealth(entity: EntityId, health: number | undefined) {
    if (health === undefined) this.health.delete(entity);
    else this.health.set(entity, health);
  }

  gainExperience(amount: number) {
    if (amount > 0) this.floater(this.o.self, `+${amount} XP`, 'xp');
  }

  private updateHealth(entity: EntityId, health: number) {
    const amount = healAmount(this.health.get(entity), health);
    this.seedHealth(entity, health);
    if (amount) this.floater(entity, `+${amount} HP`, 'heal');
  }

  private floater(entity: EntityId, text: string, kind: CombatTextKind) {
    if (!showCombatText(this.reading.prefs.combat, kind)) return;
    let el: HTMLElement | null = null;
    if (this.textDomMode) {
      el = h('div', { class: 'dmg ' + kind }, text);
      el.style.opacity = '0';
      this.root.append(el);
    }
    this.floaters.push({ el, text, entity, kind, at: performance.now() });
  }

  private modifier(e: Extract<HudEvent, { type: 'modifier' }>) {
    if (!BUFF_KINDS.has(e.kind)) { this.shown.passives++; return; }
    const old = this.buffs.get(e.record);
    if (!e.on) {
      this.shown.buffsOff++;
      if (old) { old.el.remove(); this.buffs.delete(e.record); }
      return;
    }
    this.shown.buffsOn++;
    old?.el.remove();
    const el = h('div', { class: 'buff' + (e.value < 0 ? ' debuff' : ''), title: `ability ${e.ability} · stat ${e.stat} ${e.value > 0 ? '+' : ''}${e.value}` },
      h('i', {}, ''), h('span', {}, ''));
    const b: Buff = { record: e.record, ability: e.ability, kind: e.kind, stat: e.stat, value: e.value, until: e.seconds > 0 ? performance.now() + e.seconds * 1000 : null, el };
    this.buffs.set(e.record, b);
    this.buffsEl.append(el);
    this.o.ability?.(e.ability).then((a) => {
      el.title = `${a.name} · stat ${e.stat} ${e.value > 0 ? '+' : ''}${e.value}${e.seconds > 0 ? ` · ${e.seconds.toFixed(0)} s` : ''}`;
      if (a.icon) el.style.backgroundImage = `url(${a.icon})`; else (el.firstChild as HTMLElement).textContent = a.name.slice(0, 6);
    }, () => {});
    this.log(`Buff on: ability ${e.ability} (stat ${e.stat} ${e.value > 0 ? '+' : ''}${e.value})`, 'buffl');
  }

  /** The floating numbers' last boxes (CSS px: left, top, right, bottom) of a kind, oldest first; for checks. */
  textBoxes(kind?: CombatTextKind): [number, number, number, number][] {
    const out: [number, number, number, number][] = [];
    for (const f of this.floaters) {
      if (kind && f.kind !== kind) continue;
      if (f.el) { const r = f.el.getBoundingClientRect(); out.push([r.left, r.top, r.right, r.bottom]); } else if (f.box) out.push(f.box);
    }
    return out;
  }

  private textCanvasFor(width: number, height: number, dpr: number): HTMLCanvasElement | null {
    if (!this.floaters.length && !this.textDrawn) return this.textCanvas;
    if (!this.textCanvas) {
      const cv = document.createElement('canvas');
      cv.className = 'mxo-combat-text';
      Object.assign(cv.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none' });
      this.root.prepend(cv);
      this.textCanvas = cv;
    }
    const cv = this.textCanvas;
    const W = Math.max(1, Math.round(width * dpr)), H = Math.max(1, Math.round(height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; this.textDrawn = false; }
    // a resize clears the canvas, and the context keeps working
    return cv;
  }

  /** Active buffs (records shown in the bar). */
  activeBuffs() { return [...this.buffs.values()].map((b) => ({ record: b.record, ability: b.ability, kind: b.kind, stat: b.stat, value: b.value, remaining: b.until ? Math.max(0, (b.until - performance.now()) / 1000) : null })); }

  /** Each frame: floating numbers rise and fade over 1.4 s above their entity; buff timers count down. */
  frame(viewProj: Float32Array | null | undefined, width: number, height: number) {
    const now = performance.now();
    // The .uia HUD, built after control (docs/PERF.md "Laptop load, step 1"), empties the container this overlay was
    // put in (its panels had already moved into the HUD's frames): the floating numbers went with it and were never
    // seen. Back on the page, outside the HUD's zoom (the numbers are placed in the game canvas's CSS pixels).
    if (!this.root.isConnected && typeof document !== 'undefined' && (this.floaters.length || this.textDrawn)) document.body.append(this.root);
    const { combat, textScale, safePalette } = this.reading.prefs;
    if (this.root.hasAttribute('data-safe-palette') !== safePalette) this.root.toggleAttribute('data-safe-palette', safePalette);
    this.floaters = this.floaters.filter((f) => {
      if (now - f.at < 1400 && showCombatText(combat, f.kind)) return true;
      f.el?.remove();
      return false;
    });
    // the mode switched (same-page A/B): the numbers change hands
    for (const f of this.floaters) {
      if (this.textDomMode && !f.el) { f.el = h('div', { class: 'dmg ' + f.kind }, f.text); f.el.style.opacity = '0'; this.root.append(f.el); }
      else if (!this.textDomMode && f.el) { f.el.remove(); f.el = null; }
    }
    const dpr = globalThis.devicePixelRatio || 1;
    const cv = this.textDomMode ? null : this.textCanvasFor(width, height, dpr);
    const g = cv ? this.textCtx ??= cv.getContext('2d', { desynchronized: typeof location !== 'undefined' && new URLSearchParams(location.search).get('ctdesync') === '1' }) : null;
    const dirty = this.textDirty;
    if (cv && g && this.textDrawn) { g.clearRect(dirty[0], dirty[1], dirty[2] - dirty[0], dirty[3] - dirty[1]); this.textDrawn = false; }
    dirty[0] = dirty[1] = Infinity; dirty[2] = dirty[3] = -Infinity;
    // Start with the newest line under each target. Older lines rise above it
    // with room for the largest font and the initial pop animation.
    const available = new Map<EntityId, number>();
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      const p = this.o.anchor(f.entity);
      f.box = undefined;
      if (!p || !viewProj) { if (f.el) f.el.style.opacity = '0'; continue; }
      const m = viewProj;
      const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
      const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
      const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
      if (w <= 1) { if (f.el) f.el.style.opacity = '0'; continue; }
      const t = (now - f.at) / 1400;
      const pop = 1 + 1.5 * Math.max(0, 0.2 - t);
      const fontSize = combat.size * textScale * (f.kind === 'miss' ? 0.75 : 1);
      const sx = (x / w * 0.5 + 0.5) * width;
      const sy = (0.5 - y / w * 0.5) * height - t * 60;
      const { bottom, nextBottom } = stackCombatText(sy, fontSize * pop, available.get(f.entity));
      available.set(f.entity, nextBottom);
      const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
      if (f.el) {
        f.el.style.fontSize = fontSize + 'px';
        f.el.style.transform = `translate(${sx}px, ${bottom}px) translate(-50%, -100%) scale(${pop})`;
        f.el.style.opacity = String(alpha);
        continue;
      }
      if (!g) continue;
      const color = combatTextColor(f.kind, safePalette);
      if (!f.sprite || f.sprite.font !== fontSize || f.sprite.color !== color || f.sprite.k !== dpr) f.sprite = textSprite(f.text, fontSize, color, dpr);
      const sp = f.sprite;
      if (!sp.canvas) continue;
      // the DOM number's box (line height 1: the font size tall) scaled by the pop about its bottom centre; the
      // sprite's text is centred on the box's middle
      const s = pop / POP_MAX, dw = sp.w * s, dh = sp.h * s;
      const mid = bottom - (fontSize * pop) / 2;
      g.globalAlpha = alpha;
      const dx = Math.round(sx * dpr - dw / 2), dy = Math.round(mid * dpr - dh / 2), rw = Math.round(dw), rh = Math.round(dh);
      g.drawImage(sp.canvas, dx, dy, rw, rh);
      dirty[0] = Math.min(dirty[0], dx - 1); dirty[1] = Math.min(dirty[1], dy - 1); dirty[2] = Math.max(dirty[2], dx + rw + 1); dirty[3] = Math.max(dirty[3], dy + rh + 1);
      this.textDrawn = true;
      const bw = sp.tw * pop, bh = fontSize * pop;
      f.box = [sx - bw / 2, bottom - bh, sx + bw / 2, bottom];
    }
    if (g) g.globalAlpha = 1;
    // an empty canvas leaves the page (a full-window layer still costs the compositor a blend)
    if (cv) { const show = this.textDrawn ? '' : 'none'; if (cv.style.display !== show) cv.style.display = show; }
    for (const b of this.buffs.values()) {
      if (b.until === null) continue;
      const s = Math.max(0, (b.until - now) / 1000);
      // written on a change only (the same text every frame replaced the text node: a layout and paint per frame)
      const text = s >= 1 ? s.toFixed(0) : '', span = b.el.lastChild as HTMLElement;
      if (span.textContent !== text) span.textContent = text;
    }
  }
}

/**
 * A floating number as the .dmg CSS draws it: bold Tahoma at `font` px in its colour, with 0 0 3px and 0 0 6px black
 * shadows; drawn at POP_MAX x the device pixel ratio so the pop only ever scales it down, with room for the shadows.
 */
function textSprite(text: string, font: number, color: string, dpr: number): TextSprite {
  const k = POP_MAX * dpr, px = font * k, pad = Math.ceil(8 * k);
  const c = document.createElement('canvas');
  const g0 = c.getContext('2d');
  if (!g0) return { canvas: null, w: 0, h: 0, font, color, k: dpr, tw: 0 };
  const css = `bold ${px}px Tahoma, sans-serif`;
  g0.font = css;
  const tw = Math.ceil(g0.measureText(text).width);
  c.width = tw + 2 * pad; c.height = Math.ceil(px) + 2 * pad;
  const g = c.getContext('2d')!;
  g.font = css; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = color;
  g.shadowColor = '#000';
  g.shadowBlur = 6 * k; g.fillText(text, c.width / 2, c.height / 2);
  g.shadowBlur = 3 * k; g.fillText(text, c.width / 2, c.height / 2);
  return { canvas: c, w: c.width, h: c.height, font, color, k: dpr, tw: tw / k };
}
