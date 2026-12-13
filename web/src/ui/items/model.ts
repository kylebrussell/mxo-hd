/**
 * Stage 8 lane A model: what the inventory, loot, storage, ability-upgrade and attribute windows need beyond the HUD's
 * HudState (src/ui/state.ts), built only from server traffic: corpse loot (81 19 / 81 20 / 81 1a), central storage
 * (margin 07 code entries, 5e / 5f / 69 00 with the storage flag), upgrades (80 b8), attribute raises (80 b6), the
 * level-up advice (81 8c), the server's MODAL refusals, and the own view's RSIDescription / EffectID / EquippedItemID.
 */
import type { ProxyClient, ProxyEvent } from '../../net/client';
import { opcodeOf, parseChatLine } from '../../net/game';
import { SELF_VIEW_ATTRS, findAttributeUpdates, attrUint } from '../../net/attrs';
import { unhex } from '../../net/protocol';
import {
  parseLootWindow, parseLootAccepted, isLootClosed, parseUpgraded, parseAttributeReply, parseAdvice, parseStorageAdd,
  parseItemRemoved, parseStorageStatus, isStoredCode, storedCode, isAbilityDescriptor, abilityId, abilityLevel, parseExclusive, levelForExperience, attributePoints, FAILURE_STATUS, type LootItem,
} from '../../net/items';
import type { HudState } from '../state';

export interface LootWindow { titleId: number; info: number; items: LootItem[]; at: number; open: boolean; taken: number[]; infoTaken: number; listId?: number }
export interface StorageEntry { slot: number; goid: number; count: number }
export interface ModalLine { at: number; text: string }

export class ItemsModel {
  loot: LootWindow | null = null;
  /** What the next 81 20 answers: Take All (the corpse's Information comes with it) or a single row (81 1b). */
  lootPending: 'all' | 'one' | null = null;
  storage = new Map<number, StorageEntry>();
  upgrades: { at: number; ability: number; level: number; ok: boolean }[] = [];
  attributeReplies: { at: number; ok: boolean; raised: { attribute: number; level: number }[] }[] = [];
  /** The raise last sent (to apply its points on success: the shown values grow by the points). */
  pendingRaise: { attribute: number; points: number }[] | null = null;
  advice: { at: number; stringId: number }[] = [];
  levelUps: { at: number; from: number; to: number }[] = [];
  modal: ModalLine[] = [];
  exclusive = new Map<number, boolean>();
  /** The own RSIDescription as the server last sent it (creation, then own-view updates), and its history. */
  rsi: Uint8Array | null = null;
  rsiChanges: { at: number; rsi: Uint8Array }[] = [];
  /** EffectID / EffectCounter changes on the own view (ability execution FX, level-up FX). */
  effects: { at: number; effect: number; counter: number }[] = [];
  equippedItem = 0;
  /** The server's answers to central-storage moves (81 18): status 0 = done, else a refusal (net/items.ts STORAGE_STATUS). */
  storageStatus: { at: number; status: number }[] = [];
  /** Abilities that entered the archive this session (code uploads). */
  archived: { at: number; id: number; slot: number }[] = [];
  private lastLevel = 0;
  private lastCounter = -1;
  private listeners = new Set<() => void>();
  private off: () => void;

  constructor(readonly client: ProxyClient, readonly hud: HudState) {
    for (const c of client.creations) this.onCreation(c);
    for (const r of client.rpcs) if (r.src === 'self') this.onRpc(r.bytes, r.at);
    // Storage entries from the margin's known-abilities list (rows below 0x208 that hold stored code).
    this.fromMargin();
    this.lastLevel = hud.self.level;
    this.off = client.on((e) => this.onEvent(e));
  }

  on(f: () => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  private changed() { for (const f of this.listeners) f(); }
  dispose() { this.off(); this.listeners.clear(); }

  /** Level from experience, as the server counts it for memory and attribute points. */
  expLevel() { return levelForExperience(this.hud.exp, 1); }
  /** Attribute points spent (margin 02's list, plus raises accepted since) and still free. */
  attributePool() {
    const spent = [...(this.hud.margin?.background?.spent.values() ?? [])].reduce((a, b) => a + b, 0);
    const total = attributePoints(this.expLevel());
    return { spent, total, free: Math.max(0, total - spent) };
  }

  private fromMargin() {
    this.storage.clear();
    for (const k of this.hud.margin?.known ?? []) if (isStoredCode(k.descriptor)) { const c = storedCode(k.descriptor); this.storage.set(k.slot, { slot: k.slot, ...c }); }
  }

  private onEvent(e: ProxyEvent) {
    if (e.t === 'margin') { queueMicrotask(() => { this.fromMargin(); this.changed(); }); return; }
    if (e.t === 'creation') { this.onCreation(e); return; }
    if (e.t === 'rpc' && e.src === 'self') { const r = this.client.rpcs.at(-1)!; if (this.onRpc(r.bytes, r.at)) this.changed(); return; }
    if (e.t === 'view' && e.src === 'self') {
      const view = this.client.views.at(-1)!;
      const attrs = view.selfAttrs;
      if (attrs) { if (this.applyAttrGet((k) => attrs[k])) this.changed(); return; }
      if (this.onView(view.bytes)) this.changed();
    }
  }

  private onCreation(e: Extract<ProxyEvent, { t: 'creation' }>) {
    if (e.src !== 'self' || e.view !== 2) return;
    if (e.attrs.RSIDescription) this.setRsi(unhex(e.attrs.RSIDescription));
    if (e.attrs.EquippedItemID) this.equippedItem = attrUint(unhex(e.attrs.EquippedItemID)) ?? 0;
    if (e.attrs.EffectCounter) this.lastCounter = unhex(e.attrs.EffectCounter)[0];
    if (e.attrs.Level) this.lastLevel = unhex(e.attrs.Level)[0];
  }

  private setRsi(b: Uint8Array) {
    if (this.rsi && this.rsi.length === b.length && this.rsi.every((x, i) => x === b[i])) return false;
    this.rsi = b.slice();
    this.rsiChanges.push({ at: performance.now(), rsi: this.rsi });
    return true;
  }

  /** RSI, equipped item, effect and level from one attribute map (a parsed view, or one byte-scan hit). */
  private applyAttrGet(get: (name: string) => Uint8Array | undefined): boolean {
    let any = false;
    const rsi = get('RSIDescription');
    if (rsi && rsi.length === 15 && this.setRsi(rsi)) any = true;
    const eq = attrUint(get('EquippedItemID'));
    if (eq !== undefined) { this.equippedItem = eq; any = true; }
    const fx = attrUint(get('EffectID')), counter = attrUint(get('EffectCounter'));
    if (fx !== undefined && counter !== undefined && counter !== this.lastCounter) {
      this.lastCounter = counter;
      this.effects.push({ at: performance.now(), effect: fx, counter });
      any = true;
    }
    const level = attrUint(get('Level'));
    if (level !== undefined && level <= 50) {
      if (this.lastLevel && level > this.lastLevel) this.levelUps.push({ at: performance.now(), from: this.lastLevel, to: level });
      this.lastLevel = level;
      any = true;
    }
    return any;
  }

  onView(section: Uint8Array): boolean {
    let any = false;
    for (const u of findAttributeUpdates(section, 2, 0x02, SELF_VIEW_ATTRS)) {
      if (this.applyAttrGet((k) => u.values.get(k))) any = true;
    }
    return any;
  }

  onRpc(b: Uint8Array, at: number): boolean {
    const op = opcodeOf(b);
    switch (op) {
      case 0x8119: { const l = parseLootWindow(b); if (!l) return false; this.loot = { ...l, at, open: true, taken: [], infoTaken: 0 }; return true; }
      case 0x8120: {
        const a = parseLootAccepted(b);
        if (!a || !this.loot) return !!a;
        this.loot.taken.push(...a.claimed);
        // Each claimed row leaves the list: the mission item by its 0x08 flag, an item by GOID (one copy per row).
        for (const r of a.rows) {
          const mission = (r.instance >>> 24) === 0x08;
          let i = this.loot.items.findIndex((x) => x.goid === r.goid && x.mission === mission);
          if (i < 0) i = this.loot.items.findIndex((x) => x.goid === r.goid);
          if (i >= 0) this.loot.items.splice(i, 1);
        }
        // The 81 20 InfoAmount is always 0 (LootPackets): the Information is credited (80 e4) only by Take All.
        if (this.lootPending !== 'one') { this.loot.infoTaken += this.loot.info; this.loot.info = 0; }
        this.lootPending = null;
        return true;
      }
      case 0x811a: if (isLootClosed(b) && this.loot) { this.loot.open = false; return true; } return false;
      case 0x80b8: {
        const u = parseUpgraded(b);
        if (!u) return false;
        const ok = u.status === 0;
        this.upgrades.push({ at, ability: u.ability, level: u.level, ok });
        // The new level applies to the archive row and, when loaded, to the loadout (the server sends no 80 b2 for it).
        if (ok) {
          for (const k of this.hud.known) if (k.id === u.ability && isAbilityDescriptor(k.descriptor)) { k.level = u.level; k.descriptor = (0x80000000 | (u.ability << 10) | u.level) >>> 0; }
          for (const a of this.hud.loaded.values()) if (a.id === u.ability) a.level = u.level;
        }
        return true;
      }
      case 0x80b6: {
        const r = parseAttributeReply(b);
        if (!r) return false;
        const ok = r.status !== FAILURE_STATUS && r.status === 0;
        this.attributeReplies.push({ at, ok, raised: r.raised });
        if (ok && this.pendingRaise) {
          const bg = this.hud.margin?.background;
          for (const p of this.pendingRaise) {
            this.hud.attributes.set(p.attribute, (this.hud.attributes.get(p.attribute) ?? 0) + p.points);
            if (bg) bg.spent.set(p.attribute, (bg.spent.get(p.attribute) ?? 0) + p.points);
          }
        }
        this.pendingRaise = null;
        return true;
      }
      case 0x8118: { const x = parseStorageStatus(b); if (!x) return false; this.storageStatus.push({ at, status: x.status }); return true; }
      case 0x818c: { const a = parseAdvice(b); if (!a) return false; this.advice.push({ at, stringId: a.stringId }); return true; }
      case 0x80bd: { const x = parseExclusive(b); if (!x) return false; this.exclusive.set(x.ability, x.on); return true; }
      case 0x5e: {
        // Central storage: 5e <slot> 00000000 <code value> 00 (bag adds carry a goid at 3).
        const s = parseStorageAdd(b);
        if (s && isStoredCode(s.value)) { this.storage.set(s.slot, { slot: s.slot, ...storedCode(s.value) }); return true; }
        // An uploaded ability enters the archive (CodeStorageHandler: 5e <archive slot> 00000000 <descriptor | 1> 00).
        if (s && isAbilityDescriptor(s.value) && !this.hud.known.some((k) => k.slot === s.slot)) {
          this.hud.known.push({ slot: s.slot, descriptor: s.value, id: abilityId(s.value), level: abilityLevel(s.value) });
          this.archived.push({ at, id: abilityId(s.value), slot: s.slot });
          return true;
        }
        return false;
      }
      case 0x5f: { const r = parseItemRemoved(b); if (r && !r.bag) { this.storage.delete(r.slot); return true; } return false; }
      case 0x69: {
        // 69 00 <slot u16> <value u32> 00 00: a storage entry's new count.
        if (b[1] !== 0x00 || b.length < 9) return false;
        const slot = b[2] | (b[3] << 8), value = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
        if (isStoredCode(value)) { this.storage.set(slot, { slot, ...storedCode(value) }); return true; }
        return false;
      }
      case 0x2e: {
        const l = parseChatLine(b);
        if (l && l.kind === 'system' && l.channel === 'modal' && l.text) { this.modal.push({ at, text: l.text }); return true; }
        return false;
      }
      default: return false;
    }
  }
}
