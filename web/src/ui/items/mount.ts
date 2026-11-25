/**
 * Stage 8 lane A outside the HUD windows, mounted once by play.ts:
 *  - **Live outfit:** when the server sends the own view's RSIDescription (after an equip / unequip, 63 / 64), the own
 *    avatar is rebuilt with it (`avatars.set(self, {kind: 'self', rsi})`). Other players' avatars already follow their
 *    RSIDescription updates through the entity store (play.ts `world.on('update')`).
 *  - **Ability effects:** EffectID / EffectCounter changes on the own view and on other characters play that FX once
 *    on the character (src/combat/effects.ts) through the combat FX renderer.
 *  - **`?e2e=items`** (`itemsE2e`): equip an outfit item and see the own RSI change, on the own avatar and in the
 *    observer's view; use a pill through the cast path and see its buff; load an ability and cast it; allocate an
 *    attribute point; then take the outfit off again.
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '..';
import type { Avatars } from '../../game/avatars';
import type { EntityStore } from '../../game/entities';
import type { CombatMount } from '../../combat/mount';
import { EffectWatcher } from '../../combat/effects';
import { attrUint } from '../../net/attrs';
import { opcodeOf } from '../../net/game';
import { experienceForLevel, levelForExperience, rsiDiff, isAbilityDescriptor, EQUIP, PILLS } from '../../net/items';
import { decodeRsi } from '../../formats/rsil';
import { currentItems, type ItemsWindows } from '.';

type V3 = [number, number, number];
export interface ItemsHostOptions {
  client(): ProxyClient | undefined;
  hud(): Hud | undefined;
  avatars(): Avatars | undefined;
  combat(): CombatMount | undefined;
  world: EntityStore;
  /** The observer's entity store (the proxy's --observer session), and our view id in it. */
  watch?: EntityStore;
  observerView?(): number | null;
  selfId: number;
  handle(): string | null;
  selfPosition(): V3 | null;
  log?(s: string): void;
}

export interface ItemsMount {
  readonly windows: ItemsWindows | undefined;
  readonly effects: EffectWatcher;
  readonly selfLooks: { at: number; rsi: string }[];
  e2e(o?: { coat?: number; pill?: number; abilities?: number[]; level?: number }): Promise<Record<string, unknown>>;
  dispose(): void;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function mountItems(o: ItemsHostOptions): ItemsMount {
  const log = o.log ?? (() => {});
  const posOf = (id: number): V3 | undefined => (id === o.selfId ? o.selfPosition() ?? undefined : (o.avatars()?.info(id)?.pos as V3 | null) ?? o.world.entities.get(id)?.pos ?? undefined);
  const effects = new EffectWatcher((entity, effect) => {
    const c = o.combat();
    if (!c) return false;
    c.fx.play(effect, { anchor: () => posOf(entity) });
    return true;
  });
  const selfLooks: { at: number; rsi: string }[] = [];

  // Other characters' effects, from the entity store's attribute updates.
  const offWorld = o.world.on((what, e) => {
    if (what === 'remove') { effects.forget(e.view); return; }
    const c = e.attrs.EffectCounter;
    if (!c) return;
    effects.observe(e.view, attrUint(e.attrs.EffectID), c[0], what === 'add');
  });

  // The own view: follow the HUD's items model (one per HUD; re-subscribe when the HUD is remounted).
  let bound: ItemsWindows | undefined, offModel: (() => void) | undefined, seenRsi = 0, seenFx = 0;
  const bind = () => {
    if (currentItems === bound) return;
    offModel?.(); bound = currentItems; offModel = undefined;
    if (!bound) return;
    const m = bound.cx.model;
    seenRsi = m.rsiChanges.length; seenFx = m.effects.length;
    offModel = m.on(() => {
      for (; seenRsi < m.rsiChanges.length; seenRsi++) {
        const r = m.rsiChanges[seenRsi].rsi;
        const prev = selfLooks[selfLooks.length - 1];
        selfLooks.push({ at: performance.now(), rsi: hex(r) });
        o.avatars()?.set(o.selfId, { kind: 'self', rsi: r, name: o.handle() });
        if (prev) log(`items: own RSI changed (${Object.entries(rsiDiff(hexBytes(prev.rsi), r)).map(([k, [a, b]]) => `${k} ${a}→${b}`).join(', ')}): avatar rebuilt`);
      }
      for (; seenFx < m.effects.length; seenFx++) { const f = m.effects[seenFx]; effects.observe(o.selfId, f.effect, f.counter); }
    });
  };
  const timer = setInterval(bind, 250);
  bind();

  return {
    get windows() { return currentItems; }, effects, selfLooks,
    e2e: (opts) => itemsE2e(o, opts ?? {}, selfLooks, effects),
    dispose() { clearInterval(timer); offModel?.(); offWorld(); },
  };
}

const hexBytes = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));

/** Hyper-Speed and the other self buffs the server knows (AbilityBuffs.Retail), tried in this order. */
const SELF_BUFFS = [12, 184, 217, 271, 327, 72, 345, 6];

async function itemsE2e(o: ItemsHostOptions, opts: { coat?: number; pill?: number; abilities?: number[]; level?: number }, looks: { at: number; rsi: string }[], effects: EffectWatcher) {
  const log = o.log ?? (() => {});
  const client = o.client(), hud = o.hud();
  if (!client || !hud) throw new Error('not in world');
  const w = await client.waitFor(() => (currentItems?.cx.core.client === client ? currentItems : undefined), 'the items windows (uia HUD)', 30000);
  const { cx } = w;
  const st = hud.state, m = cx.model;
  const out: Record<string, unknown> = {};
  const rpcMark = () => client.rpcs.length;
  const rpcsSince = (mark: number) => client.rpcs.slice(mark).filter((r) => r.src === 'self').map((r) => r.bytes);
  const opsSince = (mark: number) => rpcsSince(mark).map((b) => opcodeOf(b).toString(16));
  const chat = (t: string) => { log(`items: ${t}`); client.chat(t); };
  const freeSlot = () => { for (let s = 1; s <= 96; s++) if (!st.inventory.has(s)) return s; return -1; };

  // ---------------------------------------------------------------- level: raise to `level` through ?addexp (level-up path)
  const target = opts.level ?? 20;
  const level0 = st.self.level, exp0 = st.exp;
  if (levelForExperience(st.exp, 1) < target) {
    const need = experienceForLevel(target) - st.exp;
    const mark = rpcMark();
    chat(`?addexp ${need}`);
    await client.waitFor(() => (st.self.level >= target ? true : undefined), `level ${target}`, 20000);
    await sleep(500);
    out.levelUp = {
      from: level0, to: st.self.level, exp: [exp0, st.exp], maxHealth: st.self.maxHealth, isMax: st.self.isMax,
      levelUps: m.levelUps.map((l) => `${l.from}→${l.to}`), advice: m.advice.map((a) => cx.core.data.str(a.stringId) ?? a.stringId.toString(16)),
      toasts: w.toasts.map((t) => t.text.split('\n')[0]), feedback: st.chat.filter((c) => c.line.stringId === 0x60000089).length,
      ops: [...new Set(opsSince(mark))],
    };
  } else out.levelUp = { skipped: `already level ${st.self.level}` };

  // ---------------------------------------------------------------- equip an outfit item
  const female = !!(m.rsi && decodeRsi(m.rsi).sex);
  const coat = opts.coat ?? (female ? 10698 : 47260);
  const pill = opts.pill ?? 39412;
  const has = (goid: number) => [...st.inventory.values()].find((i) => i.goid === goid && i.slot >= 1 && i.slot <= 96);
  for (const g of [coat, pill]) {
    if (has(g)) continue;
    chat(`?additem ${g}`);
    await client.waitFor(() => has(g), `item ${g} in the bag`, 10000);
  }
  hud.toggle('inventory', true);
  const coatSlot = has(coat)!.slot;
  const rsiBefore = m.rsi ? m.rsi.slice() : null;
  const lookBefore = o.avatars()?.info(o.selfId)?.look ?? null;
  const obsView = o.observerView?.() ?? null;
  const obsBefore = obsView != null ? o.watch?.entities.get(obsView)?.attrs.RSIDescription : undefined;
  const obsBeforeHex = obsBefore ? hex(obsBefore) : null;
  let mark = rpcMark();
  w.inventory!.activate(coatSlot); // the double-click path: 63 <slot> 6b
  await client.waitFor(() => (st.inventory.get(EQUIP.coat)?.goid === coat ? true : undefined), 'the coat on the paper doll (65 → 0x65)', 10000);
  await client.waitFor(() => (m.rsi && rsiBefore && hex(m.rsi) !== hex(rsiBefore) ? true : undefined), 'the own RSIDescription update', 5000);
  const obsAfter = obsView != null ? await client.waitFor(() => { const a = o.watch?.entities.get(obsView)?.attrs.RSIDescription; return a && hex(a) !== obsBeforeHex ? a : undefined; }, "the observer's view of our RSI", 8000).catch(() => undefined) : undefined;
  await sleep(300);
  await o.avatars()?.settled();
  const selfInfo = o.avatars()?.info(o.selfId);
  out.equip = {
    item: coat, from: coatSlot, female, rpc: opsSince(mark),
    rsiBefore: rsiBefore && hex(rsiBefore), rsiAfter: m.rsi && hex(m.rsi), changed: rsiBefore && m.rsi ? rsiDiff(rsiBefore, m.rsi) : null,
    selfAvatar: { lookBefore, lookAfter: selfInfo?.look ?? null, avatar: selfInfo?.avatar ?? false, failed: selfInfo?.failed ?? null },
    observer: { view: obsView, before: obsBeforeHex, after: obsAfter ? hex(obsAfter) : null, matchesOwn: !!obsAfter && !!m.rsi && hex(obsAfter).slice(0, 26) === hex(m.rsi).slice(0, 26) },
  };
  const eq = out.equip as any;
  eq.pass = !!eq.changed && Object.keys(eq.changed).some((k) => k.startsWith('coat')) && eq.selfAvatar.lookAfter !== lookBefore && eq.selfAvatar.avatar && (obsView == null || eq.observer.matchesOwn);

  // ---------------------------------------------------------------- use a pill through the cast path
  const pillSlot = has(pill)!.slot, pillCount = has(pill)!.count;
  const maxBefore = st.self.maxHealth;
  const ability = PILLS[pill]?.ability ?? 0;
  mark = rpcMark();
  const combat = o.combat();
  w.inventory!.activate(pillSlot); // 80 b9 <ability> … [34]=08 [35]=slot [36]=01
  await client.waitFor(() => (st.self.maxHealth > maxBefore || rpcsSince(mark).some((b) => b[0] === 0x80 && b[1] === 0xba) ? true : undefined), 'the pill (MaxHealth up, or a refusal)', 8000).catch(() => undefined);
  await sleep(600);
  const buff = combat?.ui.activeBuffs().find((b) => b.ability === ability);
  out.pill = {
    item: pill, slot: pillSlot, ability, rpc: opsSince(mark), maxHealth: [maxBefore, st.self.maxHealth],
    count: [pillCount, st.inventory.get(pillSlot)?.count ?? 0], buff: buff ?? null, cooldown: st.cooldowns.get(ability) ? +(((st.cooldowns.get(ability)!.until - performance.now()) / 1000).toFixed(1)) : null,
    refusals: rpcsSince(mark).filter((b) => b[0] === 0x80 && b[1] === 0xba).map(hex),
  };
  const pl = out.pill as any;
  pl.pass = st.self.maxHealth === maxBefore + (PILLS[pill]?.amount ?? 0) && (!combat || !!buff) && pl.count[1] === pl.count[0] - 1;

  // ---------------------------------------------------------------- load an ability and cast it
  hud.toggle('abilities', true);
  const known = st.known.filter((k) => isAbilityDescriptor(k.descriptor));
  const loadedIds = () => new Set([...st.loaded.values()].map((a) => a.id));
  const pick = (opts.abilities ?? SELF_BUFFS).find((id) => known.some((k) => k.id === id) && !loadedIds().has(id)) ?? (opts.abilities ?? SELF_BUFFS).find((id) => known.some((k) => k.id === id));
  const ab: Record<string, unknown> = { ability: pick ?? null };
  out.ability = ab;
  if (pick != null) {
    const k = known.find((x) => x.id === pick)!;
    if (loadedIds().has(pick)) {
      const slot = [...st.loaded].find(([, a]) => a.id === pick)![0];
      hud.send.unload(pick, slot);
      await client.waitFor(() => (!loadedIds().has(pick) ? true : undefined), 'unload first', 5000).catch(() => undefined);
    }
    const tryLoad = async () => {
      const mk = rpcMark(), modal0 = m.modal.length;
      hud.send.load(pick, k.level, k.slot);
      await client.waitFor(() => (loadedIds().has(pick) || m.modal.length > modal0 ? true : undefined), 'the load answer', 6000).catch(() => undefined);
      return { ok: loadedIds().has(pick), rpc: opsSince(mk), refusal: m.modal.slice(modal0).map((x) => x.text) };
    };
    let first = await tryLoad();
    ab.load = first;
    if (!first.ok && first.refusal.some((t) => /memory/i.test(t))) {
      // Make room: unload the costliest loaded ability that isn't Awakened, then try again.
      const costs = await Promise.all([...st.loaded].map(async ([slot, a]) => ({ slot, id: a.id, cost: (await cx.fields(a.id))['Ability/InventoryMemCost'] ?? 0 })));
      const drop = costs.filter((c) => c.id !== 2).sort((a, b) => b.cost - a.cost)[0];
      if (drop) {
        hud.send.unload(drop.id, drop.slot);
        await client.waitFor(() => (!loadedIds().has(drop.id) ? true : undefined), 'unload for memory', 5000).catch(() => undefined);
        ab.madeRoom = drop;
        first = await tryLoad();
        ab.retry = first;
      }
    }
    if (first.ok) {
      await sleep(600);
      const mk = rpcMark(), fx0 = m.effects.length, played0 = effects.played.length;
      hud.send.target(null);
      hud.send.cast(pick);
      await client.waitFor(() => (rpcsSince(mk).some((b) => b[0] === 0x80 && (b[1] === 0xbc || b[1] === 0xbd || b[1] === 0xba)) ? true : undefined), 'the cast answer', 8000).catch(() => undefined);
      await sleep(1500);
      const recs = rpcsSince(mk);
      ab.cast = {
        rpc: [...new Set(recs.map((b) => opcodeOf(b).toString(16)))], castBar: recs.some((b) => b[0] === 0x80 && b[1] === 0xac),
        buff: combat?.ui.activeBuffs().filter((b) => b.ability === pick) ?? null, cooldown: st.cooldowns.has(pick),
        effects: m.effects.slice(fx0).map((e) => e.effect.toString(16)), fxPlayed: effects.played.length - played0,
        refusals: recs.filter((b) => b[0] === 0x80 && b[1] === 0xba).map(hex),
      };
      const c = ab.cast as any;
      ab.pass = !c.refusals.length && (c.castBar || c.cooldown || (c.buff && c.buff.length > 0));
    }
  }

  // ---------------------------------------------------------------- allocate an attribute point (Upgrade window, Attributes)
  const attr = 0x51; // Reason
  const before = st.attributes.get(attr) ?? 0;
  const pool = m.attributePool();
  w.levelup!.open(undefined, 'attributes');
  w.levelup!.requestRaise(attr, 1);
  mark = rpcMark();
  const replies0 = m.attributeReplies.length;
  (w.levelup!.view.node('LevelUp_ApplyAttributes')!.el as HTMLElement).click();
  await client.waitFor(() => (m.attributeReplies.length > replies0 ? true : undefined), 'the 80 b6 answer', 6000).catch(() => undefined);
  const reply = m.attributeReplies[replies0];
  out.attribute = { attribute: 'Reason', before, after: st.attributes.get(attr), poolBefore: pool, poolAfter: m.attributePool(), reply: reply ?? null, rpc: opsSince(mark), modal: m.modal.slice(-1).map((x) => x.text) };
  (out.attribute as any).pass = !!reply?.ok && st.attributes.get(attr) === before + 1;

  // ---------------------------------------------------------------- take the coat off again (64)
  mark = rpcMark();
  w.inventory!.activate(EQUIP.coat);
  await client.waitFor(() => (!st.inventory.has(EQUIP.coat) ? true : undefined), 'the coat back in the bag', 8000).catch(() => undefined);
  await sleep(500);
  out.unequip = { rpc: opsSince(mark), rsiAfter: m.rsi && hex(m.rsi), restored: !!rsiBefore && !!m.rsi && hex(m.rsi) === hex(rsiBefore), looks: looks.length };

  out.log = cx.log.slice(-20).map((l) => `${l.text}: ${l.rpc}`);
  out.pass = !!((out.equip as any).pass && (out.pill as any).pass && (ab as any).pass && (out.attribute as any).pass);
  return out;
}
