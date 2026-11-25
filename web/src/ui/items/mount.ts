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
import { experienceForLevel, levelForExperience, rsiDiff, isAbilityDescriptor, EQUIP, PILLS, AUTO_SLOT, STORAGE_STATUS } from '../../net/items';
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
  /** The 06's district (901 = the Loading Area), the session phase, and the way out of the Loading Area (80 ff). */
  district?(): number | null;
  phase?(): string;
  leaveLoadingArea?(to: { logical: number; hardline: number }): boolean;
}

export interface ItemsE2eOptions {
  coat?: number; pill?: number; abilities?: number[]; level?: number;
  /** The ability upgraded and cast at an NPC from range (Logic Barrage 1.0, owned at level 0 by a new character). */
  ranged?: number;
  /** Skip the stack, ranged/loot and storage phases. */
  short?: boolean;
}

export interface ItemsMount {
  readonly windows: ItemsWindows | undefined;
  readonly effects: EffectWatcher;
  readonly selfLooks: { at: number; rsi: string }[];
  e2e(o?: ItemsE2eOptions): Promise<Record<string, unknown>>;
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


async function itemsE2e(o: ItemsHostOptions, opts: ItemsE2eOptions, looks: { at: number; rsi: string }[], effects: EffectWatcher) {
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
      levelUps: m.levelUps.map((l) => `${l.from}→${l.to}`), advice: m.advice.map((a) => a.stringId.toString(16)),
      toasts: w.toasts.length, feedback: st.chat.filter((c) => c.line.stringId === 0x60000089).length,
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
  // Hyper-Sprint (184): a self buff whose only prerequisite is Awakened 1. Not owned yet: buy-free through the dev
  // commands (?additem <ability code>, ?codeupload), so it arrives in the archive like an uploaded code (5e).
  hud.toggle('abilities', true);
  const pick = opts.abilities?.[0] ?? 184;
  const ab: Record<string, unknown> = { ability: pick };
  out.ability = ab;
  const owned = () => st.known.some((k) => k.id === pick && isAbilityDescriptor(k.descriptor));
  const loadedIds = () => new Set([...st.loaded.values()].map((a) => a.id));
  if (!owned()) {
    const mk = rpcMark();
    chat(`?additem ${(0x80000000 + pick * 1024) >>> 0}`);
    await client.waitFor(() => ([...st.inventory.values()].some((i) => i.goid === 46) ? true : undefined), 'the ability code in the bag', 8000).catch(() => undefined);
    chat('?codeupload');
    await client.waitFor(() => (owned() ? true : undefined), 'the ability in the archive', 8000).catch(() => undefined);
    ab.upload = { owned: owned(), rpc: [...new Set(opsSince(mk))], archived: m.archived.map((x) => x.id) };
  }
  if (owned() && loadedIds().has(pick)) {
    // Already in the loadout (new characters start with it): unload it first, so the load below is a real one.
    const mk = rpcMark();
    await w.abilities!.toggleLoad(pick);
    await client.waitFor(() => (!loadedIds().has(pick) ? true : undefined), 'the unload (80 b3)', 8000).catch(() => undefined);
    ab.unload = { ok: !loadedIds().has(pick), rpc: [...new Set(opsSince(mk))] };
  }
  if (owned()) {
    const mk = rpcMark(), modal0 = m.modal.length;
    await w.abilities!.toggleLoad(pick); // the window's Load: one 80 ae with Awakened too when it isn't loaded
    // Loaded, or the server's MODAL refusal of the load (other MODAL lines, e.g. another player's jack-out, don't count).
    const refused = () => m.modal.slice(modal0).some((x) => /abilit|memory|level|requir|prerequisite/i.test(x.text));
    await client.waitFor(() => (loadedIds().has(pick) || refused() ? true : undefined), 'the load answer', 8000).catch(() => undefined);
    ab.load = { ok: loadedIds().has(pick), rpc: [...new Set(opsSince(mk))], sent: cx.log.slice(-1).map((l) => `${l.text}: ${l.rpc}`), refusal: m.modal.slice(modal0).map((x) => x.text) };
    if (loadedIds().has(pick)) {
      await sleep(600);
      const mk2 = rpcMark(), fx0 = m.effects.length, played0 = effects.played.length;
      hud.send.target(null);
      hud.send.cast(pick);
      await client.waitFor(() => (rpcsSince(mk2).some((b) => b[0] === 0x80 && (b[1] === 0xbc || b[1] === 0xba)) ? true : undefined), 'the cast answer', 8000).catch(() => undefined);
      await sleep(1500);
      const recs = rpcsSince(mk2);
      ab.cast = {
        rpc: [...new Set(recs.map((b) => opcodeOf(b).toString(16)))], castBar: recs.some((b) => b[0] === 0x80 && b[1] === 0xac),
        buff: combat?.ui.activeBuffs().filter((b) => b.ability === pick) ?? null, cooldown: st.cooldowns.has(pick) ? +(((st.cooldowns.get(pick)!.until - performance.now()) / 1000).toFixed(1)) : null,
        effects: m.effects.slice(fx0).map((e) => e.effect.toString(16)), fxPlayed: effects.played.length - played0,
        refusals: recs.filter((b) => b[0] === 0x80 && b[1] === 0xba).map(hex), is: st.self.is,
      };
      const c = ab.cast as any;
      ab.pass = !c.refusals.length && (c.cooldown != null || (c.buff && c.buff.length > 0));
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
  // The server zeroes the coat part (and its colour) rather than restoring the creation coat (processUnmountItem), so
  // "restored" is informational; the check is that the coat is back in the bag and no longer on the RSI.
  const coatNow = m.rsi ? decodeRsi(m.rsi).coat : undefined;
  out.unequip = {
    rpc: opsSince(mark), rsiAfter: m.rsi && hex(m.rsi), restored: !!rsiBefore && !!m.rsi && hex(m.rsi) === hex(rsiBefore), looks: looks.length,
    inBag: !!has(coat), coat: coatNow, lookAfter: o.avatars()?.info(o.selfId)?.look ?? null,
  };
  (out.unequip as any).pass = !!has(coat) && !st.inventory.has(EQUIP.coat) && coatNow !== (eq.changed?.coat?.[1] ?? -1);

  let extra = true;
  if (!opts.short) {
    out.stack = await stackPhase(o, w, chat, rpcMark, opsSince);
    out.ranged = await rangedPhase(o, w, chat, rpcMark, rpcsSince, opts.ranged ?? 57);
    out.loot = await lootPhase(o, w, rpcMark, opsSince, (out.ranged as any).npc);
    // [followup2] a single-item take (81 1b): from a later corpse when the first held only Information
    if (!(out.loot as any).single && (out.ranged as any).pass) {
      const one = await singleLootPhase(o, w, rpcMark, opsSince, opts.ranged ?? 57);
      Object.assign(out.loot as any, { single: one, pass: (out.loot as any).pass && !!one.pass });
    }
    out.storage = await storagePhase(o, w, chat, rpcMark, opsSince);
    extra = !!((out.stack as any).pass && (out.ranged as any).pass && (out.loot as any).pass && (out.storage as any).pass);
  }

  out.log = cx.log.slice(-30).map((l) => `${l.text}: ${l.rpc}`);
  out.pass = !!((out.equip as any).pass && (out.pill as any).pass && (ab as any).pass && (out.attribute as any).pass && (out.unequip as any).pass && extra);
  return out;
}

type Chat = (t: string) => void;
const bagOf = (w: ItemsWindows) => [...w.cx.core.state.inventory.values()].filter((i) => i.slot >= 1 && i.slot <= 96);
const until = async <T>(f: () => T | undefined | null | false, ms: number, step = 100): Promise<T | undefined> => {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
};

/** Code Bit 1 ×3 through ?additem (5e, then 69 01 counts), split one off (68), merge it back (67), move the stack (65). */
async function stackPhase(o: ItemsHostOptions, w: ItemsWindows, chat: Chat, rpcMark: () => number, opsSince: (m: number) => string[]) {
  const st = w.cx.core.state, goid = 7332;
  const stacks = () => bagOf(w).filter((i) => i.goid === goid);
  const mark = rpcMark();
  const count0 = stacks().reduce((n, i) => n + i.count, 0);
  for (let i = 0; i < 3; i++) { chat(`?additem ${goid}`); await until(() => stacks().reduce((n, x) => n + x.count, 0) >= count0 + i + 1, 6000); }
  const s0 = stacks()[0];
  const out: Record<string, any> = { goid, added: s0 ? { slot: s0.slot, count: s0.count } : null };
  if (!s0 || s0.count < 2) return { ...out, pass: false, error: 'no stack of Code Bits' };
  // Split one off (shift-click splits half; one is what the client's split dialog would send for "1").
  w.cx.send.split(s0.slot, 1);
  const two = await until(() => (stacks().length >= 2 ? stacks() : undefined), 6000);
  out.split = two?.map((i) => `${i.slot}×${i.count}`) ?? null;
  // Merge it back by dropping it onto the stack (the inventory's drag path: same item → 67).
  if (two) { const [a, b] = two.sort((x, y) => x.count - y.count); w.inventory!.drop(a.slot, b.slot); }
  const merged = await until(() => (stacks().length === 1 ? stacks()[0] : undefined), 6000);
  out.merge = merged ? `${merged.slot}×${merged.count}` : null;
  // Move the stack to a free slot (65).
  let to = 0;
  for (let s = 96; s >= 1; s--) if (!st.inventory.has(s)) { to = s; break; }
  if (merged && to) w.inventory!.drop(merged.slot, to);
  const moved = await until(() => (st.inventory.get(to)?.goid === goid ? st.inventory.get(to) : undefined), 6000);
  out.move = moved ? `${merged?.slot} → ${moved.slot}×${moved.count}` : null;
  out.rpc = [...new Set(opsSince(mark))];
  out.pass = !!(two && two.length === 2 && merged && merged.count === s0.count && moved && moved.count === s0.count);
  return out;
}

/**
 * Upgrade the ranged ability by one level in the Upgrade window (80 b7 → 80 e7 / 80 e4 / 80 b8), load it from the
 * abilities window (80 ae; its prerequisite discipline comes along), weaken the NPCs (dev ?weaken 1) and cast it at the
 * nearest one from where we stand: 80 ac cast bar, 80 bd cooldown, the hit (81 67 / NPC view update), the NPC's death.
 */
async function rangedPhase(o: ItemsHostOptions, w: ItemsWindows, chat: Chat, rpcMark: () => number, rpcsSince: (m: number) => Uint8Array[], id: number) {
  const { cx } = w, st = cx.core.state, m = cx.model, hud = o.hud()!;
  const out: Record<string, any> = { ability: id };
  const known = () => st.known.find((k) => k.id === id && isAbilityDescriptor(k.descriptor));
  if (!known()) return { ...out, pass: false, error: 'ability not owned' };
  // Upgrade (the window's + then Accept), when it is below level 1.
  const level0 = known()!.level, info0 = st.info, up0 = m.upgrades.length;
  if (level0 < 1) {
    await cx.fields(id);
    w.levelup!.open(id, 'abilities');
    w.levelup!.request(id, 1);
    (w.levelup!.view.node('LevelUp_ApplyUpgrade')!.el as HTMLElement).click();
    await until(() => m.upgrades.length > up0, 8000);
    w.toggle('upgrade', false);
  }
  out.upgrade = { from: level0, to: known()!.level, info: [info0, st.info], reply: m.upgrades.slice(up0) };
  const loaded = () => [...st.loaded.values()].some((a) => a.id === id);
  if (!loaded()) { await w.abilities!.toggleLoad(id); await until(loaded, 8000); }
  out.loaded = loaded();
  if (!out.loaded) return { ...out, pass: false, error: 'not loaded', modal: m.modal.slice(-2) };

  chat('?weaken 1'); // dev: nearby NPCs to 1 health, so the hit kills (and drops loot)
  await sleep(1000);
  const f = o.selfPosition()!;
  const npc = [...o.world.entities.values()]
    .filter((e) => e.kind === 'npc' && e.pos && !e.dead && !/^Agent /.test(e.name ?? '') && Math.abs(e.pos[1] - f[1]) < 200)
    .map((e) => ({ e, d: Math.hypot(e.pos![0] - f[0], e.pos![2] - f[2]) }))
    .sort((a, b) => a.d - b.d)[0];
  if (!npc || npc.d > 1500) return { ...out, pass: false, error: 'no NPC in range', nearest: npc && Math.round(npc.d) };
  out.npc = { view: npc.e.view, name: npc.e.name, distance: Math.round(npc.d) };
  hud.send.target(npc.e.view);
  await sleep(400);
  const mark = rpcMark(), loot0 = m.loot?.at ?? 0, feet0 = [...o.selfPosition()!];
  hud.send.cast(id);
  await until(() => o.world.entities.get(npc.e.view)?.dead || (m.loot && m.loot.at !== loot0) || rpcsSince(mark).some((b) => b[0] === 0x80 && b[1] === 0xba), 12000);
  await sleep(800);
  const recs = rpcsSince(mark);
  const cd = st.cooldowns.get(id);
  out.cast = {
    rpc: [...new Set(recs.map((b) => opcodeOf(b).toString(16)))], castBar: recs.some((b) => b[0] === 0x80 && b[1] === 0xac),
    cooldown: cd ? +((cd.until - performance.now()) / 1000).toFixed(1) : null, refusals: recs.filter((b) => b[0] === 0x80 && b[1] === 0xba).map(hex),
    npcDead: !!o.world.entities.get(npc.e.view)?.dead || o.combat()?.checks().deaths.includes(npc.e.view) || false,
    loot: !!(m.loot && m.loot.at !== loot0),
    // The cast-time animation (own view, action 0x29) must not move us: it carries our position (views.ts readState).
    feetMoved: +Math.hypot(...o.selfPosition()!.map((v, i) => v - feet0[i]) as [number, number, number]).toFixed(2),
  };
  out.pass = out.upgrade.to >= 1 && !out.cast.refusals.length && out.cast.castBar && (out.cast.npcDead || out.cast.loot) && out.cast.feetMoved < 1;
  return out;
}

/** The kill's loot window (81 1a + 81 19), Take All (81 1f → 80 e4 / 5e / 69 / 81 20), the window closing. */
async function lootPhase(o: ItemsHostOptions, w: ItemsWindows, rpcMark: () => number, opsSince: (m: number) => string[], npc?: { view: number }) {
  const { cx } = w, st = cx.core.state, m = cx.model;
  const l = await until(() => (m.loot && m.loot.open ? m.loot : undefined), 8000);
  if (!l) return { pass: false, error: 'no loot window', npc };
  await sleep(500);
  const shown = { info: l.info, items: l.items.map((i) => i.goid), visible: !!w.loot && (w.loot.view.el as HTMLElement).offsetParent !== null };
  // One row first (its Take button: 81 1b, mxo-hd PR 1189): only that item comes, the Information stays on the corpse.
  const single = l.items.length ? await takeOneRow(w, rpcMark, opsSince) : null;
  const bag0 = new Map(bagOf(w).map((i) => [i.goid, (bagOfCount(w, i.goid))]));
  const info0 = st.info, mark = rpcMark(), taken0 = l.taken.length;
  const rest = l.items.map((i) => i.goid); // what Take All should bring (after the single take)
  (w.loot!.view.node('Container_Button_TakeAll')!.el as HTMLElement).click();
  await until(() => (l.taken.length > taken0 || l.infoTaken > 0 || !l.open ? true : undefined), 8000);
  await sleep(800);
  const gained = rest.filter((g) => bagOfCount(w, g) > (bag0.get(g) ?? 0));
  const out = { npc, shown, single, rpc: [...new Set(opsSince(mark))], info: [info0, st.info], claimed: l.taken.slice(taken0), gained, left: l.items.map((i) => i.goid), open: l.open, pass: false };
  out.pass = shown.visible && (st.info - info0 === shown.info) && rest.every((g) => gained.includes(g) || out.left.includes(g)) && (!single || !!single.pass);
  // Close it (81 1a) if the server left it open.
  if (l.open) cx.send.lootClose();
  return out;
}
/** The loot window's first row through its Take button (81 1b → 81 20): only that item, the Information stays. */
async function takeOneRow(w: ItemsWindows, rpcMark: () => number, opsSince: (m: number) => string[]) {
  const { cx } = w, st = cx.core.state, l = cx.model.loot!;
  const row = l.items[0];
  const b0 = bagOfCount(w, row.goid), i0 = st.info, info1 = l.info, sm = rpcMark(), t0 = l.taken.length, n0 = l.items.length;
  const btn = (w.loot!.view.el as HTMLElement).querySelector<HTMLElement>(`.uia-loot-row[data-goid="${row.goid}"] .uia-loot-take`);
  if (btn) btn.click(); else cx.send.lootOne(row);
  await until(() => (l.taken.length > t0 ? true : undefined), 8000);
  await until(() => (bagOfCount(w, row.goid) > b0 ? true : undefined), 4000);
  const r: Record<string, unknown> = {
    goid: row.goid, mission: row.mission, instance: row.instance, button: !!btn, rpc: [...new Set(opsSince(sm))], claimed: l.taken.slice(t0),
    bag: [b0, bagOfCount(w, row.goid)], rows: [n0, l.items.length], info: [i0, st.info], corpseInfo: [info1, l.info],
  };
  r.pass = (r.claimed as number[]).includes(row.goid) && bagOfCount(w, row.goid) > b0 && st.info === i0 && l.info === info1 && l.items.length === n0 - 1;
  return r;
}

/**
 * When the first kill's corpse held no item (NpcLoot.Roll: about one in four), kill more of the weakened NPCs with the
 * loaded ranged ability until a corpse has one, then take that row alone (takeOneRow), then the rest with Take All.
 */
async function singleLootPhase(o: ItemsHostOptions, w: ItemsWindows, rpcMark: () => number, opsSince: (m: number) => string[], id: number) {
  const { cx } = w, st = cx.core.state, m = cx.model, hud = o.hud()!;
  const tried: number[] = [];
  for (let k = 0; k < 6; k++) {
    const f = o.selfPosition()!;
    const npc = [...o.world.entities.values()]
      .filter((e) => e.kind === 'npc' && e.pos && !e.dead && !tried.includes(e.view) && !/^Agent /.test(e.name ?? '') && Math.abs(e.pos[1] - f[1]) < 200)
      .map((e) => ({ e, d: Math.hypot(e.pos![0] - f[0], e.pos![2] - f[2]) }))
      .sort((a, b) => a.d - b.d)[0];
    if (!npc || npc.d > 1500) return { pass: false, error: 'no more NPCs in range', kills: tried.length };
    tried.push(npc.e.view);
    hud.send.target(npc.e.view);
    await until(() => ((st.cooldowns.get(id)?.until ?? 0) <= performance.now() ? true : undefined), 8000);
    await sleep(400);
    const loot0 = m.loot?.at ?? 0;
    hud.send.cast(id);
    const l = await until(() => (m.loot && m.loot.at !== loot0 && m.loot.open ? m.loot : undefined), 10000);
    if (!l) continue;
    await sleep(500);
    if (!l.items.length) { cx.send.lootAll(); await sleep(600); if (l.open) cx.send.lootClose(); await sleep(300); continue; }
    const r = await takeOneRow(w, rpcMark, opsSince);
    cx.send.lootAll(); await sleep(800); if (l.open) cx.send.lootClose();
    return { ...r, kills: tried.length, npc: npc.e.name };
  }
  return { pass: false, error: 'no corpse with an item', kills: tried.length };
}
const bagOfCount = (w: ItemsWindows, goid: number) => bagOf(w).filter((i) => i.goid === goid).reduce((n, i) => n + i.count, 0);

/**
 * Central storage: a deposit outside the Loading Area is refused (81 18 InvalidTransaction, shown by the window); then
 * ?die, respawn (81 4c) into the Loading Area, deposit the Code Bits (62 … 01 → 5f, 5e storage entry, 81 18 0),
 * withdraw them (62 … 00 → 5f storage, 5e bag) and leave through Richland's hardline (80 ff).
 */
async function storagePhase(o: ItemsHostOptions, w: ItemsWindows, chat: Chat, rpcMark: () => number, opsSince: (m: number) => string[]) {
  const { cx } = w, st = cx.core.state, m = cx.model, hud = o.hud()!, goid = 7332;
  const out: Record<string, any> = {};
  const item = () => bagOf(w).find((i) => i.goid === goid);
  if (!item()) return { pass: false, error: 'no Code Bits to store' };
  w.toggle('storage', true);
  let s0 = m.storageStatus.length;
  cx.send.storage(item()!.slot, AUTO_SLOT, true);
  await until(() => m.storageStatus.length > s0, 6000);
  out.outside = { district: o.district?.() ?? null, status: m.storageStatus[s0]?.status.toString(16) ?? null, text: m.storageStatus[s0] ? STORAGE_STATUS[m.storageStatus[s0].status] : null };
  if (!o.district || !o.leaveLoadingArea) return { ...out, pass: false, error: 'no Loading Area hooks' };
  chat('?die');
  await sleep(1500);
  hud.send.respawn();
  const la = await until(() => o.district!() === 901, 40000, 250);
  out.loadingArea = !!la;
  if (!la) return { ...out, pass: false, error: 'not in the Loading Area' };
  await sleep(2500);
  // Deposit.
  const it = item()!, count = it.count;
  let mark = rpcMark();
  s0 = m.storageStatus.length;
  w.toggle('storage', true);
  cx.send.storage(it.slot, AUTO_SLOT, true);
  const stored = await until(() => [...m.storage.values()].find((e) => e.goid === goid && e.count >= count), 8000);
  out.deposit = { from: it.slot, stored: stored ?? null, bagLeft: item()?.count ?? 0, status: m.storageStatus.slice(s0).map((x) => x.status.toString(16)), rpc: [...new Set(opsSince(mark))] };
  // Withdraw.
  let to = 0;
  for (let s = 1; s <= 96; s++) if (!st.inventory.has(s)) { to = s; break; }
  mark = rpcMark();
  if (stored) cx.send.storage(stored.slot, to, false);
  const back = await until(() => (st.inventory.get(to)?.goid === goid ? st.inventory.get(to) : undefined), 8000);
  out.withdraw = { to, back: back ? back.count : 0, storageLeft: [...m.storage.values()].filter((e) => e.goid === goid).length, rpc: [...new Set(opsSince(mark))] };
  w.toggle('storage', false);
  // Out through Richland.Mara (Central), next to the observer.
  out.left = o.leaveLoadingArea({ logical: 1, hardline: 152 });
  out.backInWorld = !!(await until(() => o.district!() === 1 && o.phase?.() === 'world', 60000, 250));
  out.pass = out.outside.status === 'c00029c' && !!stored && out.deposit.bagLeft === 0 && back?.count === count && out.withdraw.storageLeft === 0 && out.backInWorld;
  return out;
}
