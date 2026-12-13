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
import { formatAbilityRefusal } from '../net/combat-feedback';
import { h } from './dom';
import { healAmount, readabilityPrefs, showCombatText, type CombatTextKind } from './readability-prefs';
import { COMBAT_ACTIONS_RECT } from './uia/combat-panels';
import { BUFF_HUD_RECT, BUFF_ICON_SIZE, buffDurationSweep, formatBuffTooltip, statValueUnit } from './uia/buff-hud';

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
.mxo-cp .round { color: #e0e090; } .mxo-cp .sys { color: #b0c0b0; }
.mxo-combat > .cbar { left: 50%; bottom: 92px; transform: translateX(-50%); }
.mxo-cp.cbar { display: flex; gap: 4px; padding: 3px 6px; align-items: center; justify-content: center; flex-wrap: nowrap; white-space: nowrap; }
.mxo-cp.cbar.in-uia :is([data-act="engage"], [data-act="fire"]) { display: none; }
.mxo-cp button { font: inherit; color: #d8f5da; background: #0c2414; border: 1px solid #3a7a48; border-radius: 3px; padding: 2px 7px; cursor: pointer; white-space: nowrap; }
.mxo-cp button:hover { background: #164226; } .mxo-cp button.on { background: #2a6a3a; border-color: #8fe39b; }
.mxo-combat > .cround { left: 50%; top: 96px; transform: translateX(-50%); }
.mxo-cp.cround { padding: 3px 10px; text-align: center; min-width: 260px; }
.mxo-cp.cround b { color: #e8ffe8; }
.mxo-combat > .buffs { left: 50%; top: 64px; transform: translateX(-102%); background: none; border: none; }
/* Stock BuffsHud.uia BuffHud_List (client.dll 0x6205e96f..0x6205ea22, ./uia/buff-hud.ts): 32x32 icons, 10 per row, CUIWipe cover sweep. */
.mxo-cp.buffs { display: flex; gap: 0; flex-wrap: wrap; align-content: flex-start; width: ${BUFF_HUD_RECT.w}px; min-height: ${BUFF_ICON_SIZE}px; }
.mxo-cp .buff { width: ${BUFF_ICON_SIZE}px; height: ${BUFF_ICON_SIZE}px; background: transparent center / cover no-repeat; position: relative; font-size: 9px; overflow: hidden; }
.mxo-cp .buff .uia-buff-wipe { position: absolute; inset: 0; pointer-events: none; }
.mxo-cp .buff .uia-buff-wipe.uia-hidden { display: none; }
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
  /** Item name and icon (GameData.item): a buff bar entry from an equipment record (stockBypass) names its item. */
  item?(goid: number): Promise<{ name: string; icon?: string }>;
  /** An ability's GOB fields (GameData.abilityFields): the buff bar lists what listedInBuffBar says. */
  abilityFields?(id: number): Promise<Record<string, number>>;
  /** Client string table lookup (`GameData.str`) for stock BuffsHud tooltip headers and units. */
  str?(id: number): string | undefined;
  /** World position for floating text over an entity (above its head), or undefined. */
  anchor(e: EntityId): Vec3 | undefined;
  /** The own player's entity (view 2). */
  self: EntityId;
  hasTarget?(): boolean;
  isTarget?(id: EntityId): boolean;
  actions?: {
    engage?(): void; tactic?(t: Tactic): void; withdraw?(): void; fire?(): void; standDown?(): void;
  };
  /** Optional sink for combat log lines (e.g. Chat_Window_Main's System pane on the stock `.uia` HUD). */
  onLog?(text: string, cls: string): void;
}

interface Floater { el: HTMLElement; entity: EntityId; at: number; kind: CombatTextKind }

export function stackCombatText(anchorY: number, scaledHeight: number, availableY = Infinity) {
  const bottom = Math.min(anchorY, availableY);
  return { bottom, nextBottom: bottom - scaledHeight - 6 };
}
/**
 * One `80 bc` record on the own player: a numeric modifier (locator type 0: a stat change of `ability`) or an ability
 * grant (type 3: `ability` is the source, `stat` the granted ability). `kind` is the u16 after `80 bc`: its low byte the
 * record's flags byte, its high byte the locator type. `until` is null when the record's seconds are 0.
 */
export interface BuffRecord { record: number; ability: number; kind: number; stat: number; value: number; until: number | null; /** Total duration in seconds (`80 bc` f32); 0 / omitted when untimed. */ seconds?: number }

const abilityLabel = (name?: string) => name && !/^ability \d+$/i.test(name) ? name : 'Ability';

/** One icon of the buff bar: an ability and its records. */
export interface BuffEntry {
  ability: number;
  records: BuffRecord[];
  /** The latest end of its timed records (performance.now() ms), null when none is timed. */
  until: number | null;
  /** Duration in seconds for the latest timed record (`null` when untimed). */
  seconds: number | null;
  /** Every record lowers its stat. */
  debuff: boolean;
}

/**
 * The buff bar's entries: one per ability, as the stock BuffsHud shows them. client.dll viewbuffshud.cpp's add-entry
 * (0x6205e6a0, called for each record by the refresh at 0x6205e750) looks the ability id up in the ids it already
 * listed (this+0x68, a std::find at 0x6205de30) and adds nothing when it's there. So sitting (ability 671, six stat records)
 * would be one icon, not six. In the order the abilities first appear. Only the records `listed` passes count
 * (listedInBuffBar): add-entry filters before it looks the id up.
 */
export function buffEntries(records: Iterable<BuffRecord>, listed?: (r: BuffRecord) => boolean): BuffEntry[] {
  const byAbility = new Map<number, BuffEntry>();
  for (const r of records) {
    if (listed && !listed(r)) continue;
    let e = byAbility.get(r.ability);
    if (!e) byAbility.set(r.ability, e = { ability: r.ability, records: [], until: null, seconds: null, debuff: true });
    e.records.push(r);
    if (r.until !== null && (e.until === null || r.until > e.until)) {
      e.until = r.until;
      e.seconds = r.seconds && r.seconds > 0 ? r.seconds : null;
    }
    if (!(r.value < 0)) e.debuff = false;
  }
  return [...byAbility.values()];
}

/** Ability/StatusCategory: client.dll isABuffAbility (0x62515ef0) 'UBF0', isADebuffAbility (0x62515f30) 'UDB0'. */
export const STATUS_BUFF = 0x30464255, STATUS_DEBUFF = 0x30424455;

/**
 * The record's add-entry flag. The `80 bc` dispatcher (0x625ebb90) copies the record's flags byte (the u8 after `80 bc`)
 * into the stored modifier (+0x2c, map node +0x40; 0x625eb8a0) or grant (+0xc, node +0x20; 0x625e97e0), and the refresh
 * (0x6205e750) passes `(byte & 6) == 6` for a modifier, `byte & 2` for a grant. Retail sets it on the equipment records:
 * 0x56 modifiers (16,450 of 16,466 captured have an item GOID source; all untimed) and 0x46 grants.
 */
export function stockBypass(kind: number): boolean {
  const byte = kind & 0xff, loc = kind >>> 8;
  return loc === 0 ? (byte & 6) === 6 : loc === 3 ? (byte & 2) !== 0 : false;
}

/**
 * Whether the stock bar can list an ability (for records without the add-entry flag), from its GOB fields. client.dll
 * BuffsHud add-entry (0x6205e6a0) returns when
 *   - 0x62517a10 is true: the template's bool HideFromBuffedUI (the tactics, CurrentTacticAbility, the
 *     Daze/Staggered/OffBalance effects, PVPEffectAbility, the event slots, the philosophy traits ...), or
 *   - 0x625174e0 is true: 0x625158d0 (the template's u8 AbilityClass) == 4, the condition-state abilities (stun, mez,
 *     root, concealed, stealth, sitting ...). Their conditions show as the state icons under the player and target
 *     windows (src/ui/uia/conditions.ts) instead;
 * and its row builder (0x6205e4d0) adds no row unless isABuffAbility or isADebuffAbility holds (Ability/StatusCategory
 * UBF0 or UDB0). That leaves out the loaded passives (0x45/0x55 records), whose abilities have no status category.
 * All lookups go through the template ((id & 0xfff | 0xffe00000) << 10) and only for ids up to 0x1000.
 */
export function buffBarAbility(ability: number, fields: Record<string, number>): boolean {
  if (ability > 0x1000 || fields['Ability/HideFromBuffedUI'] || fields['Ability/AbilityClass'] === 4) return false;
  const cat = fields['Ability/StatusCategory'];
  return cat === STATUS_BUFF || cat === STATUS_DEBUFF;
}

/**
 * Whether the stock bar lists a record: with the add-entry flag (stockBypass) only while it's timed (seconds > 0; the
 * row then uses the source id as it is, an item template); without it, by its ability (buffBarAbility).
 */
export function listedInBuffBar(r: BuffRecord, fields: Record<string, number>): boolean {
  return stockBypass(r.kind) ? r.until !== null : buffBarAbility(r.ability, fields);
}

const signed = (v: number) => (v > 0 ? '+' : '') + v;

/**
 * Without the GOB fields (no install or no HUD) the bar falls back to the kinds the server's buffs use: stat buffs,
 * states, linked records. With them it follows the stock rule (listedInBuffBar).
 */
export const BUFF_KINDS = new Set([0x15, 0x19, 0x1d]);
const TACTIC_NAMES = ['Speed', 'Power', 'Grab', 'Block'];

let cssInjected = false;

/** A roll result can disagree with damage, especially on a double hit or a finishing move. */
export function roundOutcome(dealt: number, taken: number, withdrew: boolean) {
  if (dealt && taken) return 'Both hit';
  if (dealt) return 'You hit';
  if (taken) return 'You took a hit';
  return withdrew ? 'Withdrawing' : 'No hits';
}

export class CombatHud {
  readonly root: HTMLElement;
  private lines: HTMLElement;
  private roundEl: HTMLElement;
  private buffsEl: HTMLElement;
  private floaters: Floater[] = [];
  /** The player's modifier and grant records (key: locator type << 16 | record), and the bar's icon per ability. */
  private buffs = new Map<number, BuffRecord>();
  private buffIcons = new Map<number, { el: HTMLElement; wipe: HTMLElement; until: number | null; seconds: number | null; lastBg: string; name?: string }>();
  /** Resolved stat display name + unit for BuffsHud tooltips (`0x621ebd1d` + `0x62517b60`); `null` = loading/none. */
  private statInfoBy = new Map<number, { name: string; unit: string } | null>();
  /**
   * listedInBuffBar per record, with the ability's GOB fields from o.abilityFields. Until an ability's fields are in,
   * its records are left out (sitting's six would otherwise flash up); a failed lookup reads as no fields.
   */
  private fieldsBy = new Map<number, Record<string, number> | null>();
  private listed = (r: BuffRecord): boolean => {
    if (stockBypass(r.kind)) return r.until !== null;
    if (!this.o.abilityFields) return r.kind >>> 8 === 0 && BUFF_KINDS.has(r.kind);
    const known = this.fieldsBy.get(r.ability);
    if (known !== undefined) return known !== null && listedInBuffBar(r, known);
    this.fieldsBy.set(r.ability, null);
    this.o.abilityFields(r.ability).then((f) => f, () => ({})).then((f) => {
      this.fieldsBy.set(r.ability, f);
      this.renderBuffs();
    });
    return false;
  };
  private health = new Map<EntityId, number>();
  private reading = readabilityPrefs();
  private tacticButtons = new Map<Tactic, HTMLButtonElement>();
  /** Everything shown, for checks: damage numbers (RPC 45 / 81 68), 81 67 ability floaters, log lines, buffs, rounds. */
  readonly shown = {
    damage: [] as { entity: EntityId; amount: number; at: number }[],
    abilityFloaters: [] as { entity: EntityId; text: string; kind: CombatTextKind; amount?: number; at: number }[],
    log: [] as string[], rounds: 0, passives: 0, buffsOn: 0, buffsOff: 0,
  };
  inCombat = false;
  private opponent?: EntityId;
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
      h('button', { 'data-act': 'engage', title: 'Close combat with the target (G)', onclick: () => a.engage?.() }, 'Engage'),
      ...([Tactic.Speed, Tactic.Power, Tactic.Grab, Tactic.Block] as Tactic[]).map((t) => {
        const b = h('button', { 'data-act': TACTIC_NAMES[t].toLowerCase(), title: `${TACTIC_NAMES[t]} tactic (T cycles)`, onclick: () => a.tactic?.(t) }, TACTIC_NAMES[t]) as HTMLButtonElement;
        this.tacticButtons.set(t, b);
        return b;
      }),
      h('button', { 'data-act': 'withdraw', title: 'Withdraw (Q)', onclick: () => a.withdraw?.() }, 'Withdraw'),
      h('button', { 'data-act': 'fire', title: 'Free fire at the target (R)', onclick: () => a.fire?.() }, 'Fire'),
      h('button', { 'data-act': 'stand-down', title: 'Stand down (X)', onclick: () => a.standDown?.() }, 'Stand down'));
    this.root.append(this.logEl, this.roundEl, this.buffsEl, bar);
  }

  /**
   * The panels, for a host HUD to place (Stage 5/.uia `hud.addPanel`): until then they sit in this component's own
   * overlay. Design-space rects at 800×600 next to the client's layouts.
   */
  panels(): { id: string; el: HTMLElement; rect: { x: number; y: number; w: number; h: number }; title?: string }[] {
    return [
      { id: 'combat-log', el: this.logEl, rect: { x: 4, y: 330, w: 250, h: 110 }, title: 'Combat' },
      { id: 'combat-round', el: this.roundEl, rect: { x: 260, y: 113, w: 280, h: 24 } },
      { id: 'combat-buffs', el: this.buffsEl, rect: { x: 210, y: 46, w: 190, h: 28 } },
      { id: 'combat-actions', el: this.barEl, rect: { ...COMBAT_ACTIONS_RECT } },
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
    this.barEl.classList.toggle('in-uia', !!skin);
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
    this.o.onLog?.(text, cls);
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
        this.opponent = e.fighters.find(f => f.entity !== this.o.self)?.entity;
        this.log(`Combat: ${e.fighters.map((f) => n(f.entity)).join(' vs ')}`, 'round');
        this.roundEl.style.display = '';
        this.roundEl.textContent = 'Interlock';
        break;
      case 'combatEnd':
        this.inCombat = false;
        this.log('Combat over.', 'round');
        setTimeout(() => { if (!this.inCombat) this.roundEl.style.display = 'none'; }, 3000);
        break;
      case 'round': {
        this.shown.rounds++;
        const pt = TACTIC_NAMES[e.playerTactic] ?? e.playerTactic, ot = TACTIC_NAMES[e.opponentTactic] ?? e.opponentTactic;
        const outcome = roundOutcome(e.damageToTarget, e.damageToPlayer, !!(e.result & RoundResult.WITHDRAW));
        if (e.target !== undefined && (e.result & RoundResult.NO_HIT) && !(e.result & RoundResult.WITHDRAW)) {
          this.floater(e.target, 'miss', 'miss');
        }
        this.roundEl.style.display = '';
        this.roundEl.innerHTML = '';
        this.roundEl.append(h('b', {}, `Round ${e.round + 1}`), ` · ${pt} vs ${ot} · `, h('b', {}, outcome));
        this.log(`Round ${e.round + 1} · ${pt} vs ${ot} · ${outcome}`, 'round');
        break;
      }
      case 'nextMove':
        this.setTactic(e.tactic as Tactic);
        if (e.withdrawing) this.log('Withdrawing…');
        break;
      case 'damage': this.damage(e.entity, e.amount, e.absorbed); break;
      case 'health': this.updateHealth(e.entity, e.health); break;
      case 'death':
        this.seedHealth(e.entity, 0);
        // An already defeated NPC streaming into view isn't a new combat result.
        if (e.entity === this.o.self || e.entity === this.opponent || this.o.isTarget?.(e.entity)) {
          this.log(`${n(e.entity)} ${e.entity === this.o.self ? 'have' : 'has'} been defeated.`, e.entity === this.o.self ? 'got' : 'hit');
          if (e.entity === this.opponent) this.opponent = undefined;
        }
        break;
      case 'revive': this.log(`${n(e.entity)} ${e.entity === this.o.self ? 'are' : 'is'} back on their feet.`); break;
      case 'targetLock': if (e.locked) this.log(`Locked on ${n(e.target)}`); break;
      case 'refused': this.ability(e.ability).then((a) => {
        const text = formatAbilityRefusal({ abilityName: a, error: e.error });
        if (text) this.log(text, 'refused');
      }); break;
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
    return this.o.ability ? this.o.ability(id).then((a) => abilityLabel(a.name), () => 'Ability') : Promise.resolve('Ability');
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

  /** Floating combat text driven by an `81 67` ability message (kept separate from shown.damage so RPC 45 / 81 68 checks().damage.match stays exact). */
  abilityFloater(entity: EntityId, text: string, kind: CombatTextKind, amount?: number) {
    this.shown.abilityFloaters.push({ entity, text, kind, amount, at: performance.now() });
    if (this.shown.abilityFloaters.length > 200) this.shown.abilityFloaters.shift();
    this.floater(entity, text, kind);
  }

  private updateHealth(entity: EntityId, health: number) {
    const amount = healAmount(this.health.get(entity), health);
    this.seedHealth(entity, health);
    if (amount) this.floater(entity, `+${amount} HP`, 'heal');
  }

  private floater(entity: EntityId, text: string, kind: CombatTextKind) {
    if (!showCombatText(this.reading.prefs.combat, kind)) return;
    const el = h('div', { class: 'dmg ' + kind }, text);
    el.style.opacity = '0';
    this.root.append(el);
    this.floaters.push({ el, entity, kind, at: performance.now() });
  }

  private modifier(e: Extract<HudEvent, { type: 'modifier' }>) {
    // The dispatcher (0x625ebb90) keeps locator types 0 (modifiers) and 3 (grants); which show is listedInBuffBar's call.
    const loc = e.kind >>> 8, key = loc << 16 | e.record;
    if (loc !== 0 && loc !== 3) { this.shown.passives++; return; }
    if (!e.on) {
      this.shown.buffsOff++;
      if (this.buffs.delete(key)) this.renderBuffs();
      return;
    }
    this.shown.buffsOn++;
    this.buffs.set(key, {
      record: e.record, ability: e.ability, kind: e.kind, stat: e.stat, value: e.value,
      until: e.seconds > 0 ? performance.now() + e.seconds * 1000 : null,
      seconds: e.seconds > 0 ? e.seconds : 0,
    });
    this.renderBuffs();
  }

  private ensureStatInfo(stat: number): { name: string; unit: string } | undefined {
    if (!stat || !this.o.ability) return undefined;
    const cached = this.statInfoBy.get(stat);
    if (cached !== undefined) return cached ?? undefined;
    this.statInfoBy.set(stat, null);
    Promise.all([
      this.o.ability(stat).catch(() => ({ name: `ability ${stat}` })),
      this.o.abilityFields ? this.o.abilityFields(stat).catch((): Record<string, number> => ({})) : Promise.resolve<Record<string, number>>({}),
    ]).then(([a, fields]) => {
      if (!a.name || a.name === `ability ${stat}`) return;
      this.statInfoBy.set(stat, { name: a.name, unit: statValueUnit(fields['Ability/ValueType'], this.o.str) });
      this.renderBuffs();
    });
    return undefined;
  }

  private updateBuffWipe(icon: { wipe: HTMLElement; until: number | null; seconds: number | null; lastBg: string }, now: number) {
    const timer = icon.until !== null && icon.seconds && icon.seconds > 0 ? { until: icon.until, seconds: icon.seconds } : null;
    const sweep = buffDurationSweep(timer, now);
    const activeStr = sweep.active ? '1' : '0';
    if (icon.wipe.dataset.active !== activeStr) {
      icon.wipe.dataset.active = activeStr;
      icon.wipe.classList.toggle('uia-hidden', !sweep.active);
    }
    // docs/PERF.md "HUD round 5": write background/dataset only when the quantized 0.25 deg angle changes.
    if (icon.lastBg !== sweep.background) {
      icon.lastBg = sweep.background;
      icon.wipe.style.background = sweep.background;
    }
    const degStr = String(sweep.clearDeg);
    if (icon.wipe.dataset.clearDeg !== degStr) icon.wipe.dataset.clearDeg = degStr;
  }

  /** The bar: one 32x32 icon per ability (buffEntries), with stock CUIWipe cover sweep and stock tooltip. */
  private renderBuffs() {
    const now = performance.now();
    const entries = buffEntries(this.buffs.values(), this.listed);
    for (const [ability, icon] of this.buffIcons) {
      if (!entries.some((x) => x.ability === ability)) { icon.el.remove(); this.buffIcons.delete(ability); }
    }
    entries.forEach((x, i) => {
      let icon = this.buffIcons.get(x.ability);
      if (!icon) {
        const wipe = h('div', { class: 'uia-buff-wipe uia-hidden', 'data-active': '0', 'data-clear-deg': '360' });
        const el = h('div', { class: 'buff', 'data-ability': String(x.ability) }, h('i', {}, ''), wipe);
        const made = icon = { el, wipe, until: null as number | null, seconds: null as number | null, lastBg: '', name: undefined as string | undefined };
        this.buffIcons.set(x.ability, made);
        // a flagged record's source is an item template (stockBypass; the row builder uses the id as it is)
        (x.ability > 0x1000 && this.o.item ? this.o.item(x.ability) : this.o.ability?.(x.ability))?.then((a) => {
          if (this.buffIcons.get(x.ability) !== made) return;
          made.name = a.name;
          if (a.icon) el.style.backgroundImage = `url(${a.icon})`; else (el.firstChild as HTMLElement).textContent = a.name.slice(0, 6);
          this.renderBuffs();
        }, () => {});
      }
      icon.until = x.until;
      icon.seconds = x.seconds;
      icon.el.classList.toggle('debuff', x.debuff);
      const abFields = this.fieldsBy.get(x.ability);
      const noteId = abFields?.['Ability/MouseOverTextAddition'];
      const tip = formatBuffTooltip({
        name: icon.name ?? `ability ${x.ability}`,
        note: noteId ? this.o.str?.(noteId) : undefined,
        records: x.records,
        statInfo: (stat) => this.ensureStatInfo(stat),
        str: this.o.str,
      });
      if (icon.el.title !== tip) icon.el.title = tip;
      this.updateBuffWipe(icon, now);
      if (this.buffsEl.children[i] !== icon.el) this.buffsEl.insertBefore(icon.el, this.buffsEl.children[i] ?? null);
    });
  }

  /** The bar's icons: ability, how many modifier records it groups, seconds left (null when untimed). */
  buffBar() {
    const now = performance.now();
    return buffEntries(this.buffs.values(), this.listed).map((x) => ({ ability: x.ability, records: x.records.length, remaining: x.until === null ? null : Math.max(0, (x.until - now) / 1000) }));
  }

  /** Active buffs (the modifier records behind the bar). */
  activeBuffs() { return [...this.buffs.values()].map((b) => ({ record: b.record, ability: b.ability, kind: b.kind, stat: b.stat, value: b.value, remaining: b.until ? Math.max(0, (b.until - performance.now()) / 1000) : null })); }

  /** Each frame: floating numbers rise and fade over 1.4 s above their entity; buff timers count down. */
  frame(viewProj: Float32Array | null | undefined, width: number, height: number) {
    this.barEl.classList.toggle('has-target', this.inCombat || !!this.o.hasTarget?.());
    const now = performance.now();
    // The .uia HUD, built after control (docs/PERF.md "Laptop load, step 1"), empties the container this overlay was
    // put in (its panels had already moved into the HUD's frames): the floating numbers went with it and were never
    // seen in game. Back on the page, outside the HUD's zoom (the numbers are placed in the game canvas's CSS pixels).
    if (!this.root.isConnected && this.floaters.length && typeof document !== 'undefined') document.body.append(this.root);
    const { combat, textScale, safePalette } = this.reading.prefs;
    if (this.root.hasAttribute('data-safe-palette') !== safePalette) this.root.toggleAttribute('data-safe-palette', safePalette);
    this.floaters = this.floaters.filter((f) => {
      if (now - f.at < 1400 && showCombatText(combat, f.kind)) return true;
      f.el.remove();
      return false;
    });
    // Start with the newest line under each target. Older lines rise above it
    // with room for the largest font and the initial pop animation.
    const available = new Map<EntityId, number>();
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      const p = this.o.anchor(f.entity);
      if (!p || !viewProj) { f.el.style.opacity = '0'; continue; }
      const m = viewProj;
      const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
      const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
      const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
      if (w <= 1) { f.el.style.opacity = '0'; continue; }
      const t = (now - f.at) / 1400;
      const pop = 1 + 1.5 * Math.max(0, 0.2 - t);
      const fontSize = combat.size * textScale * (f.kind === 'miss' ? 0.75 : 1);
      const sx = (x / w * 0.5 + 0.5) * width;
      const sy = (0.5 - y / w * 0.5) * height - t * 60;
      const { bottom, nextBottom } = stackCombatText(sy, fontSize * pop, available.get(f.entity));
      available.set(f.entity, nextBottom);
      f.el.style.fontSize = fontSize + 'px';
      f.el.style.transform = `translate(${sx}px, ${bottom}px) translate(-50%, -100%) scale(${pop})`;
      f.el.style.opacity = String(t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3);
    }
    for (const b of this.buffIcons.values()) {
      if (b.until === null) continue;
      this.updateBuffWipe(b, now);
    }
  }
}
