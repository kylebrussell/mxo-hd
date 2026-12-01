/**
 * play.html?e2e=social: lane C against the disposable server, with a second client (WebScout) in an iframe and the
 * proxy's observer (WebWatcher). Each step acts through the windows (their widgets are clicked) or the chat input's
 * command path, and checks the server's answer:
 *   vendor   — sell a granted item (money delta = the server's price), buy, sell, buy back; a second vendor's tool
 *   trade    — two clients: an item and information one way, both accept, both inventories and wallets change
 *   compile  — the Code Compiler Tool's session (80 b9 969 → 80 bc), Health Pill 1.0 from its five fragments (81 2e → 81 2f)
 *   groups   — team invite / accept / promote / boot; crew founded with the second client, first mate, bank, faction
 *              founded and disbanded, kick, crew disbanded
 *   faction  — [parity] PARITY-GAPS #13: a crew with WebScout founds a faction; Faction.uia's welcome text and buttons,
 *              Deposit / Withdraw in DepositWithdraw.uia (78 01), More → FactionMembers.uia (rank headers, our crew as the
 *              leading one, no menu on it), Status / Alignment / Members tabs, Leave answered No, Disband (77 01)
 *   chat     — area, tell, team, crew, faction, broadcast (?message), a chat room, ignore (filtered client-side), /who
 *   emote    — /clap: the server's animation block on our view, the observer's view of us and the peer's view of us
 *   mood     — /mood drunk (35 16): our own view, the observer's and the peer's views of us in the mood (Demeanor 22) and our
 *              avatar on Stand_Idle1_Drunk, the client's success line; again: "You're already in that mood."; a mood above
 *              our level gets the client's level line; /mood off puts it all back
 *   info     — /setbackground saves a 600-byte background (81 ab/ac, 81 96 → 81 97); WebScout's /details WebRunner shows it
 *              (81 92 → 81 93, 81 98); ours on WebScout; an unknown handle (0x0c0001f6); /getbackground; a short inline save
 *   duel     — WebScout challenges (51: our Dueling Challenge box), we click No (53 "declined"); WebScout asks again
 *              within the minute (53 must wait); we challenge back, WebScout clicks Yes (55 on both); /duel stop is a
 *              surrender (56 on both, the 81 9d result line)
 */
import type { ProxyClient } from '../../net/client';
import type { ViewParse } from '../../net/views';
import type { Hud } from '../index';
import { useVendorRecord, type SocialMount } from './mount';
import { handleOf } from '../../net/economy';
import { demeanorId, demeanorOfStance, moodChoices } from './moods';
import { abilityLoadRecord, parseChatLine } from '../../net/game';

type V3 = [number, number, number];
export interface SocialE2eOptions {
  social: SocialMount;
  hud: Hud;
  client: ProxyClient;
  /** The observer's entity store and its view of us. */
  watch: { parsed: Set<(r: ViewParse, list: Uint8Array) => void> };
  observerView(): number | null;
  feet(): V3;
  walkTo(x: number, z: number): Promise<unknown>;
  log(s: string): void;
  /** The play.html URL for the second client. */
  peerUrl: string;
  /** The world props layer (vendor NPCs are drawn there) and a page snapshot for evidence (?snap). */
  props?(): { drawnNear(pos: readonly number[], radius?: number): any[] } | undefined;
  snap?(name: string): Promise<unknown>;
}
const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
const click = (el: HTMLElement | undefined, what: string) => { if (!el) throw new Error('no widget ' + what); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };

export async function socialE2e(o: SocialE2eOptions) {
  const { social, hud, client, log } = o;
  const st = hud.state, m = social.model;
  const out: Record<string, any> = { steps: {} as Record<string, any> };
  // &steps=duel,trade,…: only those (the second client always joins).
  const only = params.get('steps')?.split(',').filter(Boolean);
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    if (only && name !== 'peer' && !only.includes(name)) return;
    const t = performance.now();
    try { const r = await f(); out.steps[name] = { ...r, ms: Math.round(performance.now() - t) }; log(`social e2e ${name}: ${JSON.stringify(r)}`); }
    catch (e) { out.steps[name] = { pass: false, error: (e as Error).message, ms: Math.round(performance.now() - t) }; log(`social e2e ${name} failed: ${(e as Error).message}`); }
  };
  const chat = (t: string) => hud.core.submitChat(t, 'area');
  const bagHas = (goid: number) => [...st.inventory.values()].find((i) => i.goid === goid && i.slot >= 1 && i.slot <= 96);
  const grant = async (goid: number) => {
    const before = [...st.inventory.values()].filter((i) => i.goid === goid).reduce((n, i) => n + i.count, 0);
    chat(`?additem ${goid}`);
    await until(() => [...st.inventory.values()].filter((i) => i.goid === goid).reduce((n, i) => n + i.count, 0) > before, `?additem ${goid}`, 8000);
    return bagHas(goid)!;
  };
  /** The next money change (80 e7, then 80 e4) after `since`. */
  const moneyAfter = (since: number) => until(() => m.money.find((c) => c.at > since && c.total !== undefined), 'a money update', 8000);

  // ---------------------------------------------------------------- vendor and money
  await step('vendor', async () => {
    const glasses = await grant(44010); // EFGlasses_A1_C5_8: VendorPrice 760,500
    const vw = social.vendor;
    // A vendor NPC drawn in the world (a .sidgo designer static, mxo-hd PR 1184): the nearest to the spawn. Walk up to
    // it, click it (target), press E: the client sends 80 c8 <its static id> 02 00 and the server opens its stock.
    const npc = await until(() => { const f = o.feet(); return f && social.vendors.near(f, 6000, 3000)[0]; }, 'a vendor NPC near the spawn', 20000);
    const drawn = await until(() => o.props?.()?.drawnNear(npc.pos, 50).find((p: any) => p.mxoId === npc.mxoId), 'the vendor NPC drawn (props)', 20000).catch(() => null);
    const front: [number, number] = [npc.pos[0] + Math.sin(npc.yaw) * 160, npc.pos[2] + Math.cos(npc.yaw) * 160];
    await o.walkTo(front[0], front[1]).catch(() => null);
    const fAt = o.feet();
    social.targetVendor(npc);
    const targeted = hud.state.staticTarget?.mxoId === npc.mxoId;
    if (params.has('snap')) await o.snap?.('vendor-npc');
    const opensAt = performance.now();
    // Watch what E sends (the client's rpc), then press it.
    const sentUse: string[] = [];
    const rpc0 = client.rpc.bind(client);
    (client as any).rpc = (b: Uint8Array) => { if (b[0] === 0x80 && b[1] === 0xc8) sentUse.push(Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')); return rpc0(b); };
    const key = (type: string) => window.dispatchEvent(new KeyboardEvent(type, { code: 'KeyE', key: 'e', bubbles: true }));
    try {
      key('keydown'); await sleep(80); key('keyup');
      await until(() => m.vendor && m.vendor.openedAt >= opensAt, 'the vendor window (81 0d) after E', 10000);
    } finally { (client as any).rpc = rpc0; }
    const v = m.vendor!;
    const want = Array.from(useVendorRecord(npc.mxoId), (x) => x.toString(16).padStart(2, '0')).join('');
    const usedRecord = sentUse.includes(want);
    await until(() => vw.isOpen, 'Vendor.uia');
    const w = vw.win!.view;
    const r: Record<string, unknown> = {
      npc: { mxoId: '0x' + npc.mxoId.toString(16), goid: npc.goid, label: npc.label, pos: npc.pos.map((x) => Math.round(x)), drawn: drawn ? { model: drawn.model } : null,
        walkedTo: fAt ? Math.round(Math.hypot(fAt[0] - npc.pos[0], fAt[2] - npc.pos[2])) : null, targeted, sent: sentUse, usedRecord },
      stock: v.items, info0: st.info,
    };
    // Appraise, then sell the granted glasses.
    vw.sel = { kind: 'bag', id: glasses.slot }; vw.render();
    let t = performance.now();
    click(w.node('Vendor_Appraise')?.el, 'Vendor_Appraise');
    const quote = await until(() => m.vendorLog.find((x) => x.at > t && x.kind === 'appraise'), 'the appraisal (81 12 01)');
    r.appraise = { goid: quote.goid, price: quote.price, infoUnchanged: st.info === r.info0 };
    t = performance.now();
    click(w.node('Vendor_Sell')?.el, 'Vendor_Sell');
    const sold = await until(() => m.vendorLog.find((x) => x.at > t && x.kind === 'sell'), 'the sale (81 12 00)');
    const sm = await moneyAfter(t);
    await until(() => !st.inventory.has(glasses.slot), 'the sold item to leave the bag (5f)');
    r.sell = { price: sold.price, delta: sm.delta, reason: sm.reason, total: sm.total, info: st.info };
    // Buy the cheapest item in stock.
    const prices = (await Promise.all(v.items.map(async (g) => ({ g, p: (await hud.data.item(g)).price ?? 100 })))).sort((a, b) => a.p - b.p);
    const pick = prices[0].g;
    const info1 = st.info;
    vw.sel = { kind: 'stock', id: pick }; vw.render();
    t = performance.now();
    click(w.node('Vendor_Buy')?.el, 'Vendor_Buy');
    const bought = await until(() => m.vendorLog.find((x) => x.at > t && x.kind === 'buy'), 'the purchase (81 0f)');
    const bm = await moneyAfter(t);
    const item = await until(() => bagHas(pick), 'the bought item (5e)');
    r.buy = { goid: pick, gobPrice: prices[0].p, price: bought.price, delta: bm.delta, infoDelta: st.info - info1 };
    // Sell it and buy it back.
    vw.sel = { kind: 'bag', id: item.slot }; vw.render();
    t = performance.now();
    click(w.node('Vendor_Sell')?.el, 'Vendor_Sell');
    const sold2 = await until(() => m.vendorLog.find((x) => x.at > t && x.kind === 'sell'), 'the second sale');
    await until(() => m.lastSale, 'the buy back row');
    const info2 = st.info;
    t = performance.now();
    click(w.node('Vendor_BuyBack')?.el, 'Vendor_BuyBack');
    const back = await until(() => m.vendorLog.find((x) => x.at > t && (x.kind === 'buyback' || x.kind === 'refused')), 'the buy back (81 0f 01)');
    await until(() => bagHas(pick), 'the bought-back item');
    r.buyback = { kind: back.kind, price: back.price, soldFor: sold2.price, infoDelta: st.info - info2, rowCleared: !m.lastSale };
    click(w.node('Vendor_Close')?.el, 'Vendor_Close');
    await sleep(300);
    r.closed = !vw.isOpen;
    // The tools vendor (dev opener ?clientactions vendor, the same stock/session path): buy the Code Compiler Tool.
    social.commands.chat('?clientactions vendor', 0x10);
    const v2 = await until(() => m.vendor && m.vendor.items.includes(1271) && m.vendor, 'the tools vendor');
    const info3 = st.info;
    t = performance.now();
    vw.sel = { kind: 'stock', id: 1271 }; vw.render();
    click(vw.win!.view.node('Vendor_Buy')?.el, 'Vendor_Buy');
    const tool = await until(() => m.vendorLog.find((x) => x.at > t && x.kind === 'buy'), 'the compiler purchase');
    await until(() => bagHas(1271), 'the Code Compiler Tool');
    r.tool = { stock: v2.items.length, price: tool.price, infoDelta: st.info - info3 };
    vw.close();
    const pass = (r.sell as any).delta === sold.price && sold.price > 0 && (r.appraise as any).infoUnchanged && (r.appraise as any).price === sold.price
      && (r.buy as any).delta === -bought.price && (r.buy as any).infoDelta === -bought.price && bought.price === (r.buy as any).gobPrice
      && back.kind === 'buyback' && (r.buyback as any).infoDelta === -back.price && back.price === sold2.price && (r.buyback as any).rowCleared
      && (r.tool as any).infoDelta === -tool.price && (r.closed as boolean) && !!drawn && targeted && usedRecord;
    return { pass, ...r };
  });

  // ---------------------------------------------------------------- the second client
  let peer: any = null;
  const frame = document.createElement('iframe');
  await step('peer', async () => {
    Object.assign(frame.style, { position: 'fixed', right: '8px', bottom: '8px', width: '480px', height: '300px', zIndex: '50', border: '1px solid #3f3', background: '#000' });
    frame.src = o.peerUrl;
    document.body.append(frame);
    const win = await until(() => (frame.contentWindow as any)?.mxoSocial && (frame.contentWindow as any).mxoHud?.state.self.name === 'WebScout' && (frame.contentWindow as any), 'WebScout in world', 120000, 500);
    peer = { win, social: win.mxoSocial as SocialMount, hud: win.mxoHud as Hud };
    // Stand next to WebRunner (the server's trade range is 30 m).
    const f = o.feet();
    await win.mxoPlay.walkTo(f[0] + 120, f[2] + 60).catch(() => null);
    const scout = await until(() => [...st.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebScout'), 'WebRunner to see WebScout', 20000);
    return { pass: true, scoutView: scout.view, at: win.mxoPlay.state?.feet ?? null };
  });
  if (!peer) { out.pass = false; return out; }
  const P = peer as { win: any; social: SocialMount; hud: Hud };
  const pst = P.hud.state, pm = P.social.model;
  const scout = () => [...st.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebScout')!;
  const peerLine = (pred: (l: any) => boolean, what: string, ms = 8000) => until(() => pst.chat.find((e) => !e.mine && pred(e.line)), what, ms);

  // ---------------------------------------------------------------- trade
  await step('trade', async () => {
    const bit = await grant(7332); // Code Bit 1
    const peerBits0 = [...pst.inventory.values()].filter((i) => i.goid === 7332).reduce((n, i) => n + i.count, 0);
    const info0 = st.info, pinfo0 = pst.info;
    hud.send.target(scout().view);
    await sleep(200);
    if (!social.startTrade()) throw new Error('could not start the trade');
    await until(() => m.trade, 'our trade window (81 83)');
    await until(() => pm.trade, "WebScout's trade window (81 84)");
    await until(() => social.trade.isOpen && P.social.trade.isOpen, 'Trading.uia on both');
    social.trade.addItem(bit.slot, 1);
    social.trade.setInfo(250);
    await until(() => pm.trade && pm.trade.theirs.items.length === 1 && pm.trade.theirs.info === 250 && pm.trade, 'WebScout to see the offer (81 86)');
    await until(() => m.trade && m.trade.mine.items.length === 1 && m.trade.mine.info === 250, 'our own offer echoed');
    click(social.trade.win!.view.node('Trading_Check_Self_Accept')?.el, 'our accept');
    await until(() => pm.trade?.theirs.accepted, 'WebScout to see our accept (81 87 1d)');
    click(P.social.trade.win!.view.node('Trading_Check_Self_Accept')?.el, "WebScout's accept");
    const done = await until(() => m.lastTrade?.status !== undefined && m.lastTrade.status !== 'open' && m.lastTrade, 'the trade to finish', 10000);
    const pdone = await until(() => pm.lastTrade?.status !== undefined && pm.lastTrade.status !== 'open' && pm.lastTrade, "WebScout's trade to finish");
    await until(() => [...pst.inventory.values()].filter((i) => i.goid === 7332).reduce((n, i) => n + i.count, 0) > peerBits0, 'the Code Bit in WebScout\'s bag', 6000);
    await sleep(300);
    const r = { status: done.status, peerStatus: pdone.status, result: done.result, peerResult: pdone.result, infoDelta: st.info - info0, peerInfoDelta: pst.info - pinfo0, windowsClosed: !social.trade.isOpen && !P.social.trade.isOpen };
    return { pass: done.status === 'complete' && pdone.status === 'complete' && r.infoDelta === -250 && r.peerInfoDelta === 250 && done.result!.given === 1 && pdone.result!.received === 1 && r.windowsClosed, ...r };
  });

  // ---------------------------------------------------------------- compile
  await step('compile', async () => {
    const r: Record<string, unknown> = {};
    // Compile Items (969) is granted by CompileAbility (277). Load it with its prerequisite closure (hds
    // AbilityPrerequisites over data/ability_catalog.json: 277 <- 275 <- 276 5, 297 4, 512 4 <- 18 <- 27, 36, 37 2,
    // 1008 2 <- 2), bottom-up: the server refuses a batch whose archived parents are trained above the character's level
    // (Awakened and Write Code are 50 in the template), so those two load alone first, as roots.
    const loaded = () => [...st.loaded.values()].some((a) => a.id === 969 || a.id === 277);
    const isLoaded = (id: number) => [...st.loaded.values()].some((a) => a.id === id);
    if (!loaded()) {
      r.known277 = st.known.some((k) => k.id === 277);
      const loads: Record<string, unknown>[] = [];
      for (const batch of [[2], [37], [1008, 27, 36, 18, 276, 297, 512, 275, 277]]) {
        const rows = batch.filter((id) => !isLoaded(id)).map((id) => st.known.filter((k) => k.id === id).sort((a, b) => b.level - a.level)[0]).filter(Boolean)
          // An ability loads into its own archive slot (the slot margin 07 lists it under), as the server checks.
          .map((k) => ({ slot: k.slot, id: k.id, level: k.level }));
        if (!rows.length) continue;
        const t = performance.now();
        client.rpc(abilityLoadRecord(rows));
        const ok = await until(() => rows.every((x) => isLoaded(x.id)), `abilities ${rows.map((x) => x.id)} loaded (80 b2)`, 6000).catch(() => false);
        const refusal = [...st.chat].reverse().find((e) => e.line.kind === 'system' && e.at >= t)?.line.text;
        loads.push({ ids: rows.map((x) => x.id), ok: !!ok, ...(ok ? {} : { refusal }) });
        if (!ok) break;
      }
      r.loads = loads;
    }
    r.loaded = loaded();
    const fragments = [2435, 2438, 7458, 2472, 2454];
    for (const g of fragments) if (!bagHas(g)) await grant(g);
    const c = social.compile;
    if (!c.activate()) throw new Error('no compiler');
    const info0 = st.info;
    const opened = await until(() => m.compile.open, 'the Compile session (80 bc 969/968)', 6000).catch(() => false);
    r.session = opened;
    if (!opened) {
      // The seeded characters don't own Compile Items (969, granted by CompileAbility 277, which needs the Coder
      // chain): the server refuses the session. Check that refusal, that 81 2e without a session is refused by the
      // server (81 2f result 0), then compile through the server's own dev path (?compile, CraftingHandler.Compile).
      const refusal = [...st.chat].reverse().find((e) => e.line.kind === 'system' && /Compile Items requires/i.test(e.line.text));
      r.refusal = refusal?.line.text;
      let t = performance.now();
      if (!(await c.compile(2399))) throw new Error('no recipe or tool for 81 2e');
      const native = await until(() => m.compileResults.find((x) => x.at > t), 'the 81 2f refusal', 6000).catch(() => null);
      const nativeMsg = [...st.chat].reverse().find((e) => e.line.kind === 'system' && e.at >= t && /compile request/i.test(e.line.text));
      r.native = native ? { result: native.result, item: native.item, message: nativeMsg?.line.text } : null;
      t = performance.now();
      chat('?compile 2399');
      const dev = await until(() => [...st.chat].reverse().find((e) => e.line.kind === 'system' && e.at >= t && /Compiled|Missing|full/i.test(e.line.text)), 'the ?compile answer', 6000);
      await until(() => bagHas(2399), 'Health Pill 1.0 in the bag (5e)', 5000).catch(() => null);
      r.dev = { message: dev.line.text, pill: !!bagHas(2399), fragmentsLeft: fragments.filter((g) => bagHas(g)).length };
      return { pass: !!refusal && native?.result === 0 && native.item === 2399 && /Compiled/.test(dev.line.text) && !!bagHas(2399) && (r.dev as any).fragmentsLeft === 0, nativeSession: false, ...r };
    }
    await until(() => c.isOpen, 'Compile.uia');
    c.sel = 2399; c.render();
    let tries = 0, res: { result: number; slot: number; item: number; at: number } | undefined;
    for (; tries < 8; tries++) {
      const t = performance.now();
      click(c.win!.view.node('Crafting_Button_Action')?.el, 'Compile');
      res = await until(() => m.compileResults.find((x) => x.at > t), 'the compile result (81 2f)', 8000);
      if (res.result === 1) break;
      await sleep(300);
      if (!c.ready(2399)) break;
    }
    const msg = [...st.chat].reverse().find((e) => e.line.kind === 'system' && /Compiled|Failed to compile|Missing|Not enough/i.test(e.line.text));
    if (res?.result === 1) await until(() => bagHas(2399), 'Health Pill 1.0 in the bag (5e)', 5000);
    r.result = { ...res, tries: tries + 1, message: msg?.line.text, infoDelta: st.info - info0, pill: !!bagHas(2399), fragmentsLeft: fragments.filter((g) => bagHas(g)).length };
    click(c.win!.view.node('Crafting_Button_Close')?.el, 'Crafting_Button_Close');
    const closed = await until(() => !m.compile.open, 'the session to close (80 bc off)', 5000).catch(() => false);
    r.closed = !!closed;
    return { pass: res?.result === 1 && !!bagHas(2399) && (r.result as any).fragmentsLeft === 0 && (r.result as any).infoDelta < 0 && !!closed, ...r };
  });

  // ---------------------------------------------------------------- chat channels (area, tell, broadcast, room, ignore, who)
  const chatResults: Record<string, boolean> = {};
  await step('chat', async () => {
    const tag = Date.now().toString(36);
    chat(`area ${tag}`);
    chatResults.area = !!(await peerLine((l) => l.channel === 'area' && l.from === 'WebRunner' && l.text === `area ${tag}`, 'the area line').catch(() => null));
    chat(`/tell WebScout tell ${tag}`);
    chatResults.tell = !!(await peerLine((l) => l.channel === 'tell' && l.from === 'WebRunner' && l.text === `tell ${tag}`, 'the tell').catch(() => null));
    chat(`?message bc${tag}`);
    chatResults.broadcast = !!(await peerLine((l) => l.kind === 'system' && l.text.includes(`bc${tag}`), 'the broadcast').catch(() => null));
    chat(`/roomcreate r${tag}`);
    await until(() => m.rooms.has(`r${tag}`), 'room created and entered (81 c1, 81 c3)', 6000);
    P.hud.core.submitChat(`/roomenter r${tag}`, 'area');
    await until(() => pm.rooms.has(`r${tag}`), 'WebScout in the room (81 c3)', 6000);
    chat(`/room r${tag} room ${tag}`);
    chatResults.room = !!(await peerLine((l) => l.channel === 'room' && l.room === `r${tag}` && l.text === `room ${tag}`, 'the room line').catch(() => null));
    // Ignore: WebScout ignores WebRunner, so WebRunner's next area line never shows there (the client filters).
    P.hud.core.submitChat('/ignore WebRunner', 'area');
    await until(() => pm.ignored.has('webrunner'), 'the ignore (80 e1)', 6000);
    const before = pst.chat.length;
    chat(`ignored ${tag}`);
    await sleep(1500);
    chatResults.ignore = !pst.chat.slice(before).some((e) => e.line.text === `ignored ${tag}`);
    // A tell to someone you ignore is blocked by your own client, with the stock line (no 29 is sent).
    const sent29 = P.hud.core.client.sent.rpcs;
    const blockAt = pst.chat.length;
    P.hud.core.submitChat('/tell WebRunner blocked', 'area');
    await sleep(200);
    const block = pst.chat.slice(blockAt).find((e) => e.line.kind === 'system' && /blocking communication/.test(e.line.text));
    chatResults.ignoreBlocksTell = !!block && P.hud.core.client.sent.rpcs === sent29;
    // While ignored, a tell from WebRunner: mxo-hd PR 1193 refuses it (2c … 54 00 00 0e); older builds deliver it.
    const tellAt = performance.now();
    chat(`/tell WebScout ignored tell ${tag}`);
    await sleep(1200);
    const refusal = st.chat.find((e) => e.at > tellAt && e.line.kind === 'system' && e.line.text === 'Your message could not be delivered.');
    out.ignoredTell = refusal ? 'refused (2c 0e000054)' : pst.chat.some((e) => e.line.text === `ignored tell ${tag}`) ? 'delivered and shown (ignore filter failed)'
      : 'not refused (a server before PR 1193); delivered and dropped by the ignore filter';
    // Un-ignore the stock way: Buddy List > Ignore > Un-Ignore (80 e2); the client has no /ignorex.
    const pdoc: Document = P.win.document;
    if (!P.win.document.querySelector('[data-ignored]')) click(pdoc.querySelector<HTMLElement>('[data-name="Chat_Text_Button_Community"]') ?? undefined, 'the chat window Community button');
    const un = await until(() => pdoc.querySelector<HTMLElement>('[data-ignored="WebRunner"] .uia-unignore'), 'Buddy List > Ignore > WebRunner', 6000);
    click(un, 'Un-Ignore');
    await until(() => !pm.ignored.has('webrunner'), 'the unignore (80 e3)', 6000);
    chatResults.unignoreFromBuddyList = true;
    // A free-text emote: 28 type 0x20, relayed to the others like area chat; the observer and the peer see it.
    const emAt = performance.now();
    const rpcsAt = client.rpcs.length;
    chat('/em waves happily');
    const isEmote = (l: any) => l && l.channel === 'emote' && l.from === 'WebRunner' && l.text === 'waves happily';
    chatResults.emoteText = !!(await until(() => client.rpcs.slice(rpcsAt).some((r) => r.src === 'observer' && isEmote(parseChatLine(r.bytes))), 'the observer 2e 20 emote line', 8000).catch(() => null))
      && !!(await peerLine(isEmote, "WebScout's emote line").catch(() => null))
      && st.chat.some((e) => e.at >= emAt && e.mine && e.line.channel === 'emote');
    chat('/who');
    chatResults.who = !!(await until(() => m.who.some((p) => p.handle === 'WebScout'), '/who (81 53)', 6000).catch(() => null));
    return { pass: Object.values(chatResults).every(Boolean), ...chatResults };
  });

  // ---------------------------------------------------------------- team, crew, faction (+ their chat channels)
  await step('groups', async () => {
    const r: Record<string, unknown> = {};
    const tag = Date.now().toString(36);
    const me = st.self.charId, scoutId = pst.self.charId;
    // Team: invite, accept, team chat, promote, the new leader boots us.
    await social.team.toggle(true);
    social.team.invite('WebScout');
    await until(() => pst.invites.find((i) => i.inviter === 'WebRunner'), 'the team invite (80 8f)');
    P.hud.send.answerInvite('WebRunner', true);
    await until(() => st.team && st.team.members.size === 2 && pst.team && pst.team.members.size === 2, 'a two-member team on both');
    chat(`/tc team ${tag}`);
    chatResults.team = !!(await peerLine((l) => l.channel === 'team' && l.text === `team ${tag}`, 'the team line').catch(() => null));
    // Our own team line is drawn in the stock team colour (src/ui/uia/chat-colors.ts: Text_Mission_Team, as client.dll).
    r.teamLineColor = await until(() => {
      const row = [...document.querySelectorAll<HTMLElement>('.uia-chatlines > *')].reverse().find((e) => e.textContent?.includes(`team ${tag}`));
      if (!row) return null;
      const want = o.hud.skin?.color('Text_Mission_Team');
      if (!want) return { pass: false, why: 'no Text_Mission_Team in the colormap' };
      const probe = document.createElement('span'); probe.style.color = want; document.body.append(probe);
      const w = getComputedStyle(probe).color; probe.remove(); probe.style.color = '';
      probe.style.color = row.dataset.color ?? ''; document.body.append(probe);
      const got = getComputedStyle(probe).color; probe.remove();
      return { pass: got === w, got, want: w };
    }, 'our team line in the chat list', 6000).catch((e) => ({ pass: false, why: (e as Error).message }));
    chatResults.teamColor = (r.teamLineColor as { pass: boolean }).pass;
    o.log(`social e2e team line colour: ${JSON.stringify(r.teamLineColor)}`);
    social.team.sel = scoutId; social.team.render();
    click(social.team.win!.view.node('MissionTeam_Button_MakeLeader')?.el, 'Promote');
    await until(() => m.teamLeader === scoutId && pm.teamLeader === scoutId, 'WebScout as leader on both (75 03)');
    P.social.team.boot(me);
    await until(() => !st.team && pst.team && pst.team.members.size === 1, 'WebRunner booted (72 03)', 8000);
    r.team = { formed: true, promoted: true, booted: true };
    P.social.team.leave();
    social.team.toggle(false);
    // Crew: founded with WebScout as its first recruit (80 84 → 80 88 → 6f → 80 85 / 80 86).
    const crewName = `Web${tag}`.slice(0, 20);
    await social.crew.toggle(true);
    const crewMark = client.rpcs.length;
    social.crew.found(crewName, 'WebScout');
    await until(() => pm.invites.find((i) => i.kind === 'crew'), 'the crew invite (80 88)');
    P.social.invites.answer('crew', 'WebRunner', true);
    await until(() => m.crew && m.crew.members.length === 2 && pm.crew && pm.crew.members.length === 2, 'the crew on both (80 86)', 10000)
      .catch((e) => { throw new Error(`${(e as Error).message}; ours ${JSON.stringify(m.crew && { n: m.crew.name, members: m.crew.members.map((x) => x.handle) })}, peer's ${JSON.stringify(pm.crew && { n: pm.crew.name, members: pm.crew.members.map((x) => x.handle) })}; our rpcs ${client.rpcs.slice(crewMark).filter((r) => r.src !== 'observer').map((r) => [...r.bytes.slice(0, 6)].map((b) => b.toString(16).padStart(2, '0')).join('')).join(' ')}`); });
    r.crew = { name: m.crew!.name, captain: m.crew!.captain === me, members: m.crew!.members.map((x) => x.handle) };
    chat(`/cc crew ${tag}`);
    chatResults.crew = !!(await peerLine((l) => l.channel === 'crew' && l.text === `crew ${tag}`, 'the crew line').catch(() => null));
    social.crew.firstMate(scoutId);
    await until(() => m.crew?.firstMate === scoutId && pm.crew?.firstMate === scoutId, 'the first mate on both (80 87)');
    const info0 = st.info;
    social.crew.bank(100, true);
    await until(() => m.crew && m.crew.money >= 100 && pm.crew && pm.crew.money >= 100, 'the crew bank deposit (79)', 8000);
    await until(() => st.info === info0 - 100, 'our information after the deposit', 4000).catch(() => null);
    (r.crew as any).bank = { money: m.crew!.money, infoDelta: st.info - info0 };
    // Faction: founded by the captain; the whole crew is in it, so faction chat reaches WebScout.
    await social.faction.toggle(true);
    social.faction.found(`F${tag}`.slice(0, 20));
    await until(() => m.faction && m.faction.name && pm.faction, 'the faction on both (7c)', 10000);
    r.faction = { name: m.faction!.name, crews: m.faction!.crews.map((c) => c.name) };
    chat(`/fc faction ${tag}`);
    chatResults.faction = !!(await peerLine((l) => l.channel === 'faction' && l.text === `faction ${tag}`, 'the faction line').catch(() => null));
    social.faction.disband();
    await until(() => !m.faction && !pm.faction, 'the faction disbanded (77 01)', 8000);
    (r.faction as any).disbanded = true;
    social.faction.toggle(false);
    // Kick WebScout, then disband the crew.
    social.crew.kick(scoutId);
    await until(() => !pm.crew && m.crew && m.crew.members.length === 1, 'WebScout kicked (72 02)', 8000);
    social.crew.disband();
    await until(() => !m.crew, 'the crew disbanded (77 02)', 8000);
    (r.crew as any).kicked = true; (r.crew as any).disbanded = true;
    social.crew.toggle(false);
    return { pass: !!chatResults.team && !!chatResults.teamColor && !!chatResults.crew && !!chatResults.faction && (r.crew as any).captain && (r.crew as any).bank.money >= 100, ...r, chat: { team: chatResults.team, crew: chatResults.crew, faction: chatResults.faction } };
  });

  // ---------------------------------------------------------------- [parity] PARITY-GAPS #13: the stock faction windows
  await step('faction', async () => {
    const r: Record<string, any> = {};
    const tag = Date.now().toString(36);
    const fw = social.faction, panels = fw.panels;
    if (!panels) throw new Error('no faction panels');
    const scoutId = pst.self.charId;
    // What we send (the proxy client counts records but keeps no bytes).
    const out: Uint8Array[] = [];
    const rpc0 = client.rpc;
    client.rpc = (b: Uint8Array | string) => { if (typeof b !== 'string') out.push(b); return rpc0.call(client, b); };
    const sent = (since: number, op: number[]) => out.slice(since).some((b) => op.every((x, i) => b[i] === x));
    const amountWin = () => [...document.querySelectorAll<HTMLElement>('.s8-win')].find((el) => el.querySelector('[data-name="Bank_Edit_DepositAmount"]'));
    const box = () => [...document.querySelectorAll<HTMLElement>('.s8-win')].find((el) => { const y = el.querySelector('[data-name="MB_Button_Yes"]'); return !!y && !y.classList.contains('uia-hidden'); });
    const nodeText = (root: Element | undefined, name: string) => root?.querySelector(`[data-name="${name}"]`)?.textContent?.trim() ?? null;
    const clickIn = (root: Element | undefined, name: string) => click(root?.querySelector<HTMLElement>(`[data-name="${name}"]`) ?? undefined, name);
    try {
      // A crew we captain with WebScout in it, and a faction it founds (reruns clear leftovers first).
      if (m.faction) { social.faction.disband(); await until(() => !m.faction, 'a leftover faction disbanded', 8000); }
      if (!m.crew || m.crew.captain !== st.self.charId || m.crew.members.length < 2) {
        if (m.crew) { if (m.crew.captain === st.self.charId) social.crew.disband(); else social.crew.leave(); await until(() => !m.crew, 'a leftover crew gone', 8000); }
        if (pm.crew) { P.social.crew.leave(); await until(() => !pm.crew, "WebScout's leftover crew gone", 8000).catch(() => null); }
        social.crew.found(`Wf${tag}`.slice(0, 20), 'WebScout');
        await until(() => pm.invites.find((i) => i.kind === 'crew'), 'the crew invite (80 88)');
        P.social.invites.answer('crew', 'WebRunner', true);
        await until(() => m.crew && m.crew.members.length === 2 && pm.crew, 'the crew on both (80 86)', 10000);
      }
      social.faction.found(`Fw${tag}`.slice(0, 20));
      await until(() => m.faction && m.faction.name && m.faction.crews.length && pm.faction, 'the faction on both (7c)', 10000);
      const f = () => m.faction!;
      const ownRank = f().crews.find((c) => c.crewId === m.crew?.crewId)?.rank ?? 0;
      r.founded = { name: f().name, crews: f().crews.map((c) => ({ name: c.name, rank: c.rank, captain: c.masterHandle })) };

      // 1. Faction.uia: the welcome text for our rank, Recruit off with no target, Leave on, Withdraw on at rank 1.
      st.target = null;
      await fw.toggle(true);
      fw.render();
      await sleep(300);
      const fv = fw.win!.view;
      r.faction = {
        text: nodeText(fv.el, 'Faction_Label_Text'), leader: nodeText(fv.el, 'Faction_Label_Leader'),
        recruitOff: fv.node('Faction_Button_Recruit')!.el.classList.contains('off'), leaveOn: !fv.node('Faction_Button_Leave')!.el.classList.contains('off'),
        withdrawOn: !fv.node('Faction_Button_Withdraw')!.el.classList.contains('off'),
      };
      // 2. Deposit 150 in DepositWithdraw.uia (it opens at min(info, 100)), then withdraw it all (Ctrl+Up to the balance).
      const info0 = st.info, money0 = f().money;
      let mark = out.length;
      clickIn(fv.el, 'Faction_Button_Deposit');
      const dep = await until(amountWin, 'the deposit amount (DepositWithdraw.uia)', 3000);
      const depIn = dep.querySelector<HTMLInputElement>('input')!;
      r.deposit = { title: nodeText(dep, 'Bank_Title'), total: nodeText(dep, 'Bank_Label_BalanceAmount'), start: depIn.value };
      depIn.value = '150'; depIn.dispatchEvent(new Event('input', { bubbles: true }));
      clickIn(dep, 'Bank_Button_OK');
      await until(() => f().money === money0 + 150 && st.info === info0 - 150, 'the deposit (78 01 … 01)', 8000);
      r.deposit.sent = sent(mark, [0x78, 0x01, 150, 0, 0, 0, 1]);
      r.deposit.money = f().money;
      mark = out.length;
      clickIn(fv.el, 'Faction_Button_Withdraw');
      const wd = await until(amountWin, 'the withdraw amount', 3000);
      const wdIn = wd.querySelector<HTMLInputElement>('input')!;
      r.withdraw = { title: nodeText(wd, 'Bank_Title'), total: nodeText(wd, 'Bank_Label_BalanceAmount'), start: wdIn.value };
      wd.querySelector<HTMLElement>('[data-name="Bank_Button_Up"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      r.withdraw.upTo = wdIn.value;
      clickIn(wd, 'Bank_Button_OK');
      await until(() => f().money === money0 && st.info === info0, 'the withdrawal back (78 01 … 00)', 8000);
      r.withdraw.sent = sent(mark, [0x78, 0x01, 150, 0, 0, 0, 0]);
      r.withdraw.infoDelta = st.info - info0;

      // 3. More → FactionMembers.uia: the name, "%I Members", the five rank headers, our crew as the leading one.
      clickIn(fv.el, 'Faction_Button_More');
      await until(() => panels.wins.members?.isOpen, 'FactionMembers.uia', 3000);
      await sleep(200);
      const mv = panels.wins.members!.view;
      const tree = mv.node('Faction_Tree_Members')!.el;
      r.members = {
        name: nodeText(mv.el, 'Faction_Label_RightFactionName'), count: nodeText(mv.el, 'Faction_Label_MemberCount'),
        heads: [...tree.querySelectorAll('.fac-head')].map((e) => e.textContent?.trim()), crews: [...tree.querySelectorAll('.fac-crew')].map((e) => e.textContent?.trim()),
        disbandOn: !mv.node('Faction_Button_Disband')!.el.classList.contains('off'),
      };
      // Our own crew gets no menu (0x620b3620).
      tree.querySelector<HTMLElement>('.fac-crew')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      await sleep(300);
      r.members.ownMenu = !!panels.menu?.isOpen;
      // 4. Status (our title-bar button), its Alignment tab, Alignment's Members tab.
      click(mv.el.querySelector<HTMLElement>('.fac-tabs [data-page="status"]') ?? undefined, 'Status');
      await until(() => panels.wins.status?.isOpen && !panels.wins.members?.isOpen, 'FactionStatus.uia', 3000);
      await sleep(200);
      const sv = panels.wins.status!.view;
      r.status = { balance: nodeText(sv.el, 'Faction_Label_Balance') };
      clickIn(sv.el, 'Faction_Button_Alignment');
      await until(() => panels.wins.alignment?.isOpen && !panels.wins.status?.isOpen, 'FactionAlignment.uia', 3000);
      clickIn(panels.wins.alignment!.view.el, 'Faction_Button_Members');
      await until(() => panels.wins.members?.isOpen && !panels.wins.alignment?.isOpen, 'back to the members', 3000);
      r.tabs = true;
      // 5. Leave, answered No: nothing is sent.
      mark = out.length;
      clickIn(fv.el, 'Faction_Button_Leave');
      const leaveBox = await until(box, 'the leave question (MessageBox.uia)', 3000);
      r.leave = { text: nodeText(leaveBox, 'MB_Text') };
      clickIn(leaveBox, 'MB_Button_No');
      await sleep(500);
      r.leave.sent = sent(mark, [0x71, 0x01]);
      // 6. Disband from the members window: asked, "Disbanding Faction.", 77 01, gone on both, the windows closed.
      mark = out.length;
      const chat0 = st.chat.length;
      clickIn(mv.el, 'Faction_Button_Disband');
      const disBox = await until(box, 'the disband question', 3000);
      r.disband = { text: nodeText(disBox, 'MB_Text') };
      clickIn(disBox, 'MB_Button_Yes');
      await until(() => !m.faction && !pm.faction, 'the faction disbanded (77 01)', 8000);
      await sleep(300);
      r.disband.sent = sent(mark, [0x77, 0x01]);
      r.disband.line = st.chat.slice(chat0).some((e) => e.line.text === 'Disbanding Faction.');
      r.disband.closed = !panels.isOpen;
      void fw.toggle(false);

      const pass = r.faction.recruitOff && r.faction.leaveOn && r.faction.withdrawOn === (ownRank === 1)
        && /^Welcome WebRunner\./.test(r.faction.text ?? '')
        && r.deposit.sent && r.deposit.start === String(Math.min(info0, 100)) && r.deposit.title === 'Faction Info Bank Deposit'
        && r.withdraw.sent && r.withdraw.upTo === '150' && r.withdraw.infoDelta === 0 && r.withdraw.title === 'Faction Info Bank Withdraw'
        && r.members.heads.length === 5 && r.members.crews.length === 1 && /^WebRunner \(Wf\w+\) - L$/.test(r.members.crews[0] ?? '') && !r.members.ownMenu
        && r.members.count === '1 Members' && r.tabs && !r.leave.sent && r.disband.sent && r.disband.line && r.disband.closed;
      return { pass, ownRank, ...r };
    } finally {
      client.rpc = rpc0;
      // Leave no crew behind.
      if (m.crew && m.crew.captain === st.self.charId) {
        if (pm.crew) { social.crew.kick(scoutId); await until(() => !pm.crew, 'WebScout kicked (72 02)', 8000).catch(() => null); }
        social.crew.disband();
        await until(() => !m.crew, 'the crew disbanded (77 02)', 8000).catch(() => null);
      }
    }
  });

  // ---------------------------------------------------------------- emote
  await step('emote', async () => {
    const ov = o.observerView();
    const seen: { view: number; action: number }[] = [];
    const f = (r: ViewParse) => { for (const e of r.events) if (e.type === 'update' && e.state?.block?.action === 0x25 && e.state.block.emote !== undefined) seen.push({ view: e.view, action: e.state.block.emote }); };
    o.watch.parsed.add(f);
    const t = performance.now();
    const peerBefore = P.social.player.played.length; // the iframe has its own clock: count, don't compare times
    chat('/clap');
    const own = await until(() => social.player.played.find((p) => p.at > t && p.view === 2), 'our own view\'s clap block');
    const myViewAtPeer = [...pst.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebRunner')?.view;
    const atPeer = await until(() => P.social.player.played.slice(peerBefore).find((p) => p.view === myViewAtPeer && p.action === own.action), "WebScout's view of our clap", 6000).catch(() => null);
    const atObserver = await until(() => seen.find((s) => s.view === ov && s.action === own.action), "the observer's view of our clap", 6000).catch(() => null);
    o.watch.parsed.delete(f);
    await sleep(600);
    const cov = social.player.coverage();
    return {
      pass: own.action === 4 && !!own.clip && own.played && !!atPeer && !!atObserver,
      action: own.action, name: own.name, clip: own.clip, playedOnSelf: own.played, peer: atPeer ? { view: atPeer.view, clip: atPeer.clip, played: atPeer.played } : null,
      observer: atObserver ? { view: atObserver.view, action: atObserver.action } : null, clipCoverage: { total: cov.total, hit: cov.hit, missingSample: cov.missing.slice(0, 12) },
    };
  });

  // ---------------------------------------------------------------- moods
  await step('mood', async () => {
    const ov = o.observerView();
    const myViewAtPeer = [...pst.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebRunner')?.view;
    const seen: { view: number; d: number }[] = [];
    const f = (r: ViewParse) => { for (const e of r.events) if (e.type === 'update' && e.state?.stance !== undefined && !e.state.b10) seen.push({ view: e.view, d: demeanorOfStance(e.state.stance) }); };
    o.watch.parsed.add(f);
    const r: Record<string, unknown> = {};
    try {
      const DRUNK = demeanorId('Drunk');
      // 1. /mood drunk: 35 16 → our own view (02 00 01 01 00 16), the observer's and WebScout's views of us.
      let t = performance.now();
      chat('/mood drunk');
      await until(() => social.player.demeanors.get(2) === DRUNK, 'our own view in the Drunk mood (02 00 01 01 00 16)');
      const own = await until(() => social.player.moodLog.find((m) => m.at >= t && m.view === 2 && m.demeanor === DRUNK && m.idle), 'our avatar on the Drunk idle', 8000);
      const atPeer = myViewAtPeer !== undefined ? await until(() => P.social.player.demeanors.get(myViewAtPeer) === DRUNK, "WebScout's view of us in the Drunk mood (<view> 01 01 00 16)", 6000).catch(() => false) : false;
      const atObserver = await until(() => seen.some((x) => x.view === ov && x.d === DRUNK), "the observer's view of us in the Drunk mood", 6000).catch(() => false);
      r.drunk = { idle: own.idle, peer: atPeer, observer: atObserver, line: st.chat.find((c) => c.at >= t && /successfully changed your RSI's mood/.test(c.line.text))?.line.text };
      // Again: the client's "You're already in that mood.", nothing sent.
      t = performance.now();
      chat('/mood drunk');
      r.same = await until(() => st.chat.find((c) => c.at >= t && /^You're already in that mood\.$/.test(c.line.text))?.line.text, 'the same-mood line', 3000);
      // 2. A mood above our level: the client's own refusal, nothing sent.
      const lvl = st.self.level;
      const high = moodChoices((id) => hud.data.str(id)).find((m) => m.level > lvl);
      if (high) {
        t = performance.now();
        const before = social.player.demeanors.get(2);
        chat(`/mood ${high.word}`);
        r.refused = await until(() => st.chat.find((c) => c.at >= t && /^You must be level \d+ before you can use that mood\.$/.test(c.line.text))?.line.text, `the level line for /mood ${high.word}`, 3000);
        await sleep(800);
        if (social.player.demeanors.get(2) !== before) throw new Error(`/mood ${high.word} changed the mood below level ${high.level}`);
      } else r.refused = `level ${lvl}: every mood allowed`;
      // 3. /mood off: back to None everywhere.
      t = performance.now();
      chat('/mood off');
      await until(() => social.player.demeanors.get(2) === 0, 'our own view back to no mood');
      const plain = await until(() => social.player.moodLog.find((m) => m.at >= t && m.view === 2 && m.demeanor === 0 && m.idle), 'our avatar back on the plain idle', 8000);
      const peerPlain = myViewAtPeer !== undefined ? await until(() => P.social.player.demeanors.get(myViewAtPeer) === 0, "WebScout's view of us back to no mood", 6000).catch(() => false) : false;
      r.normal = { idle: plain.idle, peer: peerPlain };
      return { pass: own.idle === 'Stand_Idle1_Drunk' && !!atPeer && !!atObserver && !!(r.drunk as any).line && !!r.same && !!r.refused && plain.idle === 'Stand_Idle1' && !!peerPlain, ...r };
    } finally { o.watch.parsed.delete(f); }
  });

  // ---------------------------------------------------------------- player Info and backgrounds
  await step('info', async () => {
    const me = (window as any).mxoParity, peerParity = (P.win as any).mxoParity;
    if (!me?.playerInfo || !peerParity?.playerInfo) throw new Error('no parity mount on one of the pages');
    const r: Record<string, unknown> = {};
    const TOKEN = `BG${Date.now() % 1000000}`;
    const LONG = `LONG BG START ${TOKEN} ` + 'Raised in the slums of Richland, freed by a red pill. '.repeat(11) + 'LONG BG END';
    const lineAfter = (t: number, re: RegExp, what: string, ms = 8000) => until(() => st.chat.find((c) => c.at >= t && re.test(c.line.text))?.line.text, what, ms);
    const editorText = () => me.infoWin.editor?.view.node('EDITBG_text_input')?.el.querySelector('textarea') as HTMLTextAreaElement | null;
    const save = async (text: string) => {
      chat('/setbackground');
      await until(() => me.infoWin.editor?.isOpen && me.info.own !== null && editorText()?.dataset.filled === '1', 'the Background Editor with the saved text (81 94 → 81 95)');
      const before = editorText()!.value;
      editorText()!.value = text;
      const t = performance.now();
      click(me.infoWin.editor.view.node('EDITBG_text_update')?.el, 'Apply');
      const line = await lineAfter(t, /^Background update(d successfully| failed)\.$/, 'the save result (81 97)');
      if (line !== 'Background updated successfully.') throw new Error(`the save was refused: ${line}`);
      await until(() => !me.infoWin.editor.isOpen, 'the editor to close after the save');
      return before;
    };
    // 1. A long background (81 ab / 81 ac / 81 96 00 00 01).
    r.previous = (await save(LONG)).slice(0, 30);
    r.saved = { bytes: LONG.length, records: me.info.log.length };
    // 2. WebScout: /details WebRunner shows it.
    P.hud.core.submitChat('/details WebRunner', 'area');
    await until(() => peerParity.info.details?.handle === 'WebRunner' && peerParity.info.background?.includes(TOKEN), "WebScout's Info on us with the new background (81 92 → 81 93, 81 98)", 10000);
    await until(() => peerParity.infoWin.info?.isOpen && peerParity.infoWin.info.view.node('InfoPlayer_Handle')?.el.textContent === 'WebRunner', "WebScout's InfoPanel_Player");
    const pv = peerParity.infoWin.info.view;
    r.peerSees = { handle: pv.node('InfoPlayer_Handle')?.el.textContent, name: pv.node('InfoPlayer_FullName')?.el.textContent, background: pv.node('InfoPlayer_MoreInfo')?.el.textContent?.includes(TOKEN) };
    // 3. We: /details WebScout (in sight: level and health from the view).
    chat('/details WebScout');
    await until(() => me.info.details?.handle === 'WebScout' && me.infoWin.info?.isOpen, 'our Info on WebScout');
    const v = me.infoWin.info.view;
    await until(() => !/^ability \d+$/.test(v.node('InfoPlayer_Trait')?.el.textContent ?? '') && v.node('InfoPlayer_Trait')?.el.textContent, "the trait's name", 5000).catch(() => null);
    r.weSee = Object.fromEntries(['FullName', 'Handle', 'Level', 'Trait', 'CQPoints', 'Organization', 'Faction', 'Crew'].map((k) => [k, v.node('InfoPlayer_' + k)?.el.textContent ?? '']));
    // Each value starts after its label's drawn text (inset + measured width), in layout px: "Name: Web Client", not "Name:Web".
    const fonts = hud.skin?.ctx?.fonts;
    r.gaps = fonts ? Object.fromEntries((['FullName', 'Handle', 'Level', 'Trait', 'Organization', 'Faction', 'Crew'] as const).map((k) => {
      const val = v.node('InfoPlayer_' + k), lab = val?.w.parent;
      const labelEnd = (lab?.params[5] ?? 0) + fonts.measure(hud.data.str(lab?.textId ?? 0) ?? '', lab?.font ?? 2);
      return [k, Math.round(parseFloat(val?.el.style.left || String((val?.w.x ?? 0) - (lab?.x ?? 0))) - labelEnd)];
    })) : null;
    // 4. Nobody: the server's not-found 81 93.
    const who = `Nobody${Date.now() % 10000}`;
    let t = performance.now();
    chat(`/details ${who}`);
    r.unknown = await lineAfter(t, new RegExp(`^There is no one called ${who}\.$`), 'the not-found line (81 93 0x0c0001f6)');
    // 5. /getbackground: in chat.
    t = performance.now();
    chat('/getbackground');
    const got = await until(() => st.chat.find((c) => c.at >= t && /^Background/.test(c.line.text) && c.line.text.includes(TOKEN))?.line.text, 'our background in chat (81 95)')
      .catch((e) => { throw new Error(`${(e as Error).message}; lines: ${JSON.stringify(st.chat.filter((c) => c.at >= t).map((c) => c.line.text.slice(0, 60)))}`); });
    r.got = got.slice(0, 50);
    // 6. A short one (inline 81 96): the editor shows the long one first.
    const shown = await save(`Web e2e ${TOKEN}`);
    r.editorHadLong = shown === LONG;
    me.infoWin.info?.show(false); peerParity.infoWin.info?.show(false);
    const gapsOk = !r.gaps || Object.values(r.gaps as Record<string, number>).every((g) => g >= 2);
    return { pass: (r.peerSees as any).handle === 'WebRunner' && (r.peerSees as any).background === true && (r.weSee as any).Handle === 'WebScout' && !!r.unknown && r.editorHadLong === true && gapsOk, ...r };
  });

  // ---------------------------------------------------------------- duel
  await step('duel', async () => {
    const r: Record<string, unknown> = {};
    const me = () => [...pst.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebRunner')!;
    const ownLine = (re: RegExp, since: number, what: string) => until(() => st.chat.find((e) => e.at >= since && !e.mine && re.test(e.line.text)), what, 10000);
    const peerLineRe = (re: RegExp, n0: number, what: string) => until(() => pst.chat.slice(n0).find((e) => !e.mine && re.test(e.line.text)), what, 10000);
    // 1. WebScout challenges us: our Dueling Challenge box (MessageBox.uia); No → 53 00 01 to WebScout.
    let t = performance.now(), pn = pst.chat.length;
    const d0 = social.duelDialogs.length;
    P.hud.send.target(me().view);
    await sleep(200);
    P.hud.core.submitChat('/duel', 'area');
    const box = await until(() => social.duelDialogs[d0]?.win?.isOpen && social.duelDialogs[d0], 'our Dueling Challenge box (51)');
    r.challenge = { text: box.text, timeout: box.win!.view.node('MB_TimeoutText')?.el.textContent };
    r.sent = (await peerLineRe(/challenged WebRunner to a duel/, pn, "WebScout's 'You have challenged' line (54)")).line.text;
    click(box.win!.view.node('MB_Button_No')?.el, 'No');
    r.declined = (await peerLineRe(/declined your challenge/, pn, "WebScout's declined line (53 00 01)")).line.text;
    // 2. WebScout asks again at once: the server makes it wait (53 reason 12).
    pn = pst.chat.length;
    P.hud.core.submitChat('/duel', 'area');
    r.mustWait = (await peerLineRe(/must wait \d+ seconds/, pn, "WebScout's must-wait line (53 0c)")).line.text;
    // 3. We challenge WebScout; WebScout clicks Yes: 55 on both.
    t = performance.now(); pn = pst.chat.length;
    const pd0 = P.social.duelDialogs.length;
    hud.send.target(scout().view);
    await sleep(200);
    chat('/duel');
    const pbox = await until(() => P.social.duelDialogs[pd0]?.win?.isOpen && P.social.duelDialogs[pd0], "WebScout's Dueling Challenge box");
    click(pbox.win!.view.node('MB_Button_Yes')?.el, 'Yes');
    r.begin = (await ownLine(/in a duel to the death with WebScout/, t, 'our duel begin line (55)')).line.text;
    r.peerBegin = (await peerLineRe(/in a duel to the death with WebRunner/, pn, "WebScout's begin line")).line.text;
    r.opponent = m.duelOpponent !== null;
    // 4. /duel stop: a surrender, 56 reason 2 to both and the 81 9d result.
    t = performance.now(); pn = pst.chat.length;
    chat('/duel stop');
    r.surrender = (await ownLine(/You have surrendered to WebScout/, t, 'our surrender line (56 02 00)')).line.text;
    r.peerSurrender = (await peerLineRe(/WebRunner has surrendered to you/, pn, "WebScout's line (56 02 01)")).line.text;
    r.broadcast = (await ownLine(/surrendered to WebScout in a dueling challenge/, t, 'the result line (81 9d 57)').catch(() => null))?.line.text ?? null;
    await sleep(500);
    return { pass: !!r.begin && !!r.peerBegin && !!r.surrender && m.duelOpponent === null, ...r };
  });

  out.chat = chatResults;
  out.pass = Object.values(out.steps).every((s: any) => s.pass);
  out.peerHandle = handleOf(scout()?.view ?? 0, scout()?.spawn ?? 0);
  // Leave the peer connected until the caller is done; it is removed with the page.
  (window as any).mxoSocialPeer = P;
  return out;
}
