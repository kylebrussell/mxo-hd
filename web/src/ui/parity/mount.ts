/**
 * Lane OpusWebParity in play.html (docs/PARITY-GAPS.md): stock-client features the web client lacked, one module per
 * feature, all driven by the server's records and drawn in the client's own .uia layouts. One call from play.ts:
 *
 *   const parity = mountParity({ client, hud, store, metr: () => net.metr, log });
 *   parity.destroy();   // with the HUD
 *
 * Features: the subway map (./subway-*.ts), collectors (./collector-*.ts), email (./mail-*.ts), the marketplace
 * (./market-*.ts), player Info and backgrounds (./player-info.ts), the death window (./release-timer.ts), the Simulacra
 * window (./simulacra.ts), CS Assist (./support-*.ts).
 */
import { UploadStatusBox } from './upload-status';
import { nearestHardlineText, nearestOf, operatorStr, OPERATOR_STR, type HardlineSpot } from './hardline-waypoint';
import { extraWaypoints } from '../uia/missions';
import { confirmBox } from '../s8social/dialogs';
import type { Win } from '../s8social/win';
import type { AssetStore } from '../../assets';
import type { ProxyClient, ProxyEvent } from '../../net/client';
import type { Hud } from '../index';
import { parseUia, type UiaLayout } from '../../formats/uia';
import { parseSubwayNets, subwayWorld, subwayWorldOfMetr, SUBWAY_STRINGS, type SubwayLine } from '../../formats/nets';
import { loadSta } from '../install/sta';
import { registerUsables } from '../../world/interact';
import { S8_CSS, layoutLoader, ownCtx, type WinHost } from '../s8social/win';
import type { UiaCtx } from '../uia/render';
import * as W from '../../net/subway';
import { corpseOpenRecord } from '../../net/items';
import { SubwayMap } from './subway-model';
import { SubwayWindow, SUBWAY_LAYOUT } from './subway-window';
import * as C from '../../net/collector';
import { CollectorModel } from './collector-model';
import { CollectorWindow, COLLECTOR_LAYOUT } from './collector-window';
import { MailModel } from './mail-model';
import { MailWindow, MAIL_LAYOUTS } from './mail-window';
import { MarketModel } from './market-model';
import { MarketWindow, MARKET_LAYOUTS } from './market-window';
import { ItemCategories } from './market-categories';
import { GOB_PACK } from '../install/gob';
import { PlayerInfoModel, PlayerInfoWindows, INFO_LAYOUTS } from './player-info';
import { ReleaseTimer, ReleaseWindow, RELEASE_LAYOUT } from './release-timer';
import { PDA_BOX_LAYOUT, PdaBox, PdaQueue } from './pda-box';
import { SimulacraModel, SimulacraWindow, SIMULACRA_LAYOUT } from './simulacra';
import { SupportModel } from './support-model';
import { SupportWindow, SUPPORT_LAYOUTS, type SupportLayout } from './support-window';

type V3 = [number, number, number];
/** A designer static (src/world/objects.ts StaticObject): its server id, GO and floor position. */
export interface ParityStatic { mxoId: number; goid: number; pos: V3 }

export interface ParityOptions {
  client: ProxyClient;
  hud: Hud;
  store?: AssetStore;
  /** The .metr of the world we are in (the last 06), or null. */
  metr(): string | null | undefined;
  /** The world's designer statics (collector NPCs are among them). */
  statics?(): readonly ParityStatic[];
  /** Our position (the server's coordinates), for the collector's range. */
  feet?(): readonly number[] | null | undefined;
  /** In the Loading Area or near a hardline booth (the stock client sends mail items only from there). */
  nearHardline?(): boolean;
  /** [parity] #26 the hardlines of the district we are in, named (play.ts hardlinesOf + st_hardlinenames). */
  hardlines?(): Promise<HardlineSpot[]>;
  log?(s: string): void;
}
export type ParityMount = ReturnType<typeof mountParity>;

let cssDone = false;

/** Loads one of the client's layouts by rid, checked by its root name (null when the install lacks it). */
export function layoutByRid(store: () => AssetStore | undefined, d: { rid: number; root: string }) {
  let p: Promise<UiaLayout | null> | null = null;
  return () => (p ??= (async () => {
    const s = store();
    if (!s?.has(d.rid)) return null;
    const l = parseUia(await s.read(d.rid));
    return l.roots.some((r) => r.name === d.root) ? l : null;
  })().catch(() => { p = null; return null; }));
}

export function mountParity(o: ParityOptions) {
  const { client, hud } = o;
  if (!cssDone && typeof document !== 'undefined') { const s = document.createElement('style'); s.textContent = S8_CSS; document.head.append(s); cssDone = true; }
  const state = hud.state, data = hud.data;
  const offs: (() => void)[] = [];
  const store = () => o.store ?? data.store;
  const rpc = (b: Uint8Array, note?: string) => { if (client.open) { client.rpc(b); if (note) o.log?.(`parity: ${note}`); } };
  let own: UiaCtx | null = null;
  const loader = (() => { let l: ReturnType<typeof layoutLoader> | null = null; return (k: Parameters<ReturnType<typeof layoutLoader>>[0]) => { const s = store(); if (!s) return Promise.resolve(null); l ??= layoutLoader(s); return l(k); }; })();
  const host: WinHost = {
    hud, get store() { return store()!; },
    ctx: () => hud.skin?.ctx ?? (own ??= ownCtx(store()!, (id) => data.str(id))),
    layout: loader,
  };
  const sys = (t: string) => { state.sys(t); state.changed(); };

  // ---- the subway map
  const netsCache = new Map<number, Promise<SubwayLine[]>>();
  const lines = (world: number) => {
    let p = netsCache.get(world);
    if (!p) {
      const w = subwayWorld(world), s = store();
      p = w && s ? s.readPath(w.metr).then(parseSubwayNets).catch(() => { netsCache.delete(world); return [] as SubwayLine[]; }) : Promise.resolve([]);
      netsCache.set(world, p);
    }
    return p;
  };
  const subwayNames = new Map<number, Map<number, string>>();
  const loadNames = (rid: number) => {
    if (subwayNames.has(rid)) return;
    subwayNames.set(rid, new Map());
    const s = store();
    if (s?.has(rid)) void loadSta(s, rid).then((m) => { subwayNames.set(rid, m); subwayWin.render(); }).catch(() => {});
  };
  const subway = new SubwayMap({
    send: (b, note) => rpc(b, note),
    world: () => subwayWorldOfMetr(o.metr())?.world ?? null,
    lines, sys, str: (id) => data.str(id),
    changed: () => { loadNames(SUBWAY_STRINGS.networks); loadNames(SUBWAY_STRINGS.locations); void subwayWin.sync(); },
  });
  const subwayWin = new SubwayWindow(host, subway, layoutByRid(store, SUBWAY_LAYOUT), (rid, id) => subwayNames.get(rid)?.get(id));

  // ---- collectors: E on a collector NPC (a designer static whose GO is a Collector_* template) sends 80 c8 <id> 01 00
  const bagCount = (goid: number) => [...state.inventory.values()].filter((i) => i.goid === goid && i.slot >= 1 && i.slot <= 96).reduce((n, i) => n + i.count, 0);
  const collector = new CollectorModel({ send: (b, note) => rpc(b, note), count: bagCount, sys, changed: () => { void collectorWin.sync(); } });
  const collectorWin = new CollectorWindow(host, collector, layoutByRid(store, COLLECTOR_LAYOUT), (goid) => hud.core.named('item', goid), (id) => data.str(id));
  const collectorGo = new Map<number, boolean>();
  const isCollectorGo = (goid: number) => {
    const k = collectorGo.get(goid);
    if (k !== undefined) return k;
    if (!data.gob) return false;
    collectorGo.set(goid, false);
    void data.gob.record(goid).then((r) => { collectorGo.set(goid, C.isCollectorTemplate(r?.name)); }).catch(() => {});
    return false;
  };
  const collectors = () => (o.statics?.() ?? []).filter((s) => isCollectorGo(s.goid));
  function useCollector(mxoId: number) { rpc(C.collectorUseRecord(mxoId), `80 c8 use collector 0x${mxoId.toString(16)}`); }
  // The server's reach is 450 around its own spot for the NPC (Azuna's drawn place is 8.5 m from her static): offer E
  // a little wider and let the server say "Move closer".
  offs.push(registerUsables(() => collectors().map((s) => ({ id: 'collector-' + s.mxoId, kind: 'collector', pos: s.pos, reach: 1200, label: 'Collector', use: () => useCollector(s.mxoId) }))));
  const rangeTimer = setInterval(() => collector.checkRange(o.feet?.() ?? null), 500);
  offs.push(() => clearInterval(rangeTimer));
  offs.push(hud.core.onChange(() => collectorWin.render()));

  // ---- email: /mail (Phone > Email) opens the inbox; the server's 81 eb … 81 fd records drive it
  const mail = new MailModel({ send: (b, note) => rpc(b, note), sys, changed: () => mailWin.render() });
  const mailLayouts = { frame: layoutByRid(store, MAIL_LAYOUTS.frame), inbox: layoutByRid(store, MAIL_LAYOUTS.inbox), compose: layoutByRid(store, MAIL_LAYOUTS.compose) };
  const mailWin = new MailWindow(host, mail, {
    layout: (k) => mailLayouts[k](), named: (goid) => hud.core.named('item', goid), str: (id) => data.str(id), me: () => state.self.name,
    bag: () => [...state.inventory.values()].filter((i) => i.slot >= 1 && i.slot <= 96).sort((a, b) => a.slot - b.slot),
    info: () => state.info, dead: () => state.self.isDead, nearHardline: () => o.nearHardline?.() ?? true,
    ignores: (h) => state.ignored.has(h.toLowerCase()),
  });
  offs.push(hud.core.onChange(() => mailWin.render()));

  // ---- the marketplace: a hardline booth's (or the Loading Area's) Marketplace opens it
  const bag = () => [...state.inventory.values()].filter((i) => i.slot >= 1 && i.slot <= 96).sort((a, b) => a.slot - b.slot);
  const market = new MarketModel({
    send: (b, note) => rpc(b, note), sys, changed: () => { void marketWin.sync(); },
    freeSlot: () => { const used = new Set(bag().map((i) => i.slot)); for (let s = 1; s <= 96; s++) if (!used.has(s)) return s; return -1; },
  });
  let categories: Promise<ItemCategories | null> | null = null;
  const marketLayouts = { frame: layoutByRid(store, MARKET_LAYOUTS.frame), buy: layoutByRid(store, MARKET_LAYOUTS.buy), sell: layoutByRid(store, MARKET_LAYOUTS.sell), dialog: layoutByRid(store, MARKET_LAYOUTS.dialog) };
  const marketWin = new MarketWindow(host, market, {
    layout: (k) => marketLayouts[k](), named: (goid) => hud.core.named('item', goid), bag, info: () => state.info,
    category: async (goid) => {
      categories ??= (async () => { const s = store(); return s && data.gob ? new ItemCategories(await s.fs.open(GOB_PACK), data.gob) : null; })().catch(() => null);
      return (await categories)?.of(goid) ?? 0;
    },
    icon: async (rid) => (await host.ctx().art.load(rid).catch(() => undefined))?.url,
  });
  offs.push(hud.core.onChange(() => marketWin.render()));
  offs.push(client.onClose(() => { market.releasePending(); mail.releasePending(); collector.releasePending(); }));

  // ---- player Info and backgrounds: /details, /setbackground, /getbackground (the social commands call playerInfo)
  const info = new PlayerInfoModel({ send: (b, note) => rpc(b, note), sys, str: (id) => data.str(id), changed: () => infoWin.render() });
  const infoLayouts = { info: layoutByRid(store, INFO_LAYOUTS.info), editor: layoutByRid(store, INFO_LAYOUTS.editor) };
  const infoWin = new PlayerInfoWindows(host, info, {
    layout: (k) => infoLayouts[k](), traitName: (t) => hud.core.named('ability', t).name,
    vitals: (handle) => { const e = [...state.entities.values()].find((x) => x.kind === 'player' && x.name.toLowerCase() === handle.toLowerCase()); return e ? { level: e.level, health: e.health, maxHealth: e.maxHealth } : handle.toLowerCase() === state.self.name.toLowerCase() ? { level: state.self.level, health: state.self.health, maxHealth: state.self.maxHealth } : null; },
  });
  offs.push(hud.core.onChange(() => infoWin.render()));
  // ---- death: the stock ReleaseTimer.uia (Reconstruct, and the 590 s auto-reconstruct) instead of the plain Respawn
  const release = new ReleaseTimer({ send: (b, note) => rpc(b, note), dead: () => state.self.isDead || (state.self.maxHealth > 0 && !state.self.health) });
  const releaseWin = new ReleaseWindow(host, release, layoutByRid(store, RELEASE_LAYOUT));
  state.stockRelease = true;
  offs.push(() => { state.stockRelease = false; });
  offs.push(hud.core.onChange(() => { void releaseWin.sync(); }));
  function playerInfo(cmd: 'details' | 'set' | 'get', arg: string) {
    if (cmd === 'details') { info.ask(arg); void infoWin.showInfo(); }
    else if (cmd === 'set') void infoWin.showEditor();
    else info.fetchOwn('chat');
  }

  // E on a subway car (goid 6568, a server view): 80 c7 <view> <spawn> 02 00, and the server opens the map.
  offs.push(registerUsables(() => [...state.entities.values()]
    .filter((e) => e.goid === W.SUBWAY_CAR_GOID && e.pos)
    .map((e) => ({ id: 'subway-' + e.view, kind: 'subway-car', pos: e.pos!, reach: 900, label: 'Subway', use: () => useSubwayCar(e.view, e.spawn) }))));
  function useSubwayCar(view: number, spawn: number) { rpc(W.subwayCarUseRecord(view, spawn), `80 c7 use subway car view ${view}`); }

  // E on a dead NPC corpse: 80 c7 <view> <spawn> 05 00 (UseSearch) reopens Container.uia (ObjectInteractionHandler 410).
  offs.push(registerUsables(() => [...state.entities.values()]
    .filter((e) => e.kind === 'npc' && (e.isDead || e.health === 0) && e.pos)
    .map((e) => ({
      id: 'corpse-' + e.view, kind: 'corpse', pos: e.pos!, reach: 600,
      priority: e.view === state.target ? 15 : 5,
      label: data.str(0x01000032) ?? 'Search',
      use: () => rpc(corpseOpenRecord(e.view, e.spawn), `80 c7 search corpse view ${e.view}`),
    }))));

  // ---- server records
  // ---- the PDA message box: 81 8c with PDA set (the server's level-up advice), as client.dll shows it (./pda-box.ts)
  const pdaBox = new PdaBox(host, new PdaQueue((id) => data.str(id)), layoutByRid(store, PDA_BOX_LAYOUT));

  // ---- the Simulacra window (PARITY-GAPS #16): 81 76 / 81 78 / 81 77, orders 81 7a / 81 7b / 81 7c
  const sim = new SimulacraModel({
    send: (b, note) => rpc(b, note), str: (id) => data.str(id), changed: () => { void simWin.sync(); },
    target: () => { const t = state.target; const e = t != null ? state.entities.get(t) : undefined; return e ? { view: e.view, spawn: e.spawn } : null; },
  });
  const simWin = new SimulacraWindow(host, sim, layoutByRid(store, SIMULACRA_LAYOUT));
  offs.push(hud.core.onChange(() => simWin.render()));

  // ---- CS Assist (PARITY-GAPS #17): /bug, /ccr, /report; 81 b2 / b7 / b4 / b9 / bb / bd / ae / b0 and their answers
  const support = new SupportModel({ send: (b, note) => rpc(b, note), str: (id) => data.str(id), sys, changed: () => { void supportWin.sync(); } });
  const supportLayouts = Object.fromEntries(Object.entries(SUPPORT_LAYOUTS).map(([k, d]) => [k, layoutByRid(store, d)])) as Record<SupportLayout, () => Promise<UiaLayout | null>>;
  const supportWin = new SupportWindow(host, support, { layout: (k) => supportLayouts[k]() });

  // ---- the Upload Status box (PARITY-GAPS #23): every 81 18, as client.dll 0x621e1650 (./upload-status.ts)
  const upload = new UploadStatusBox(host, (id) => data.str(id));

  const onRpc = (b: Uint8Array) => { upload.onRpc(b); if (!pdaBox.onRpc(b) && !collector.onRpc(b) && !mail.onRpc(b) && !market.onRpc(b) && !info.onRpc(b) && !sim.onRpc(b) && !support.onRpc(b)) subway.onRpc(b); };
  offs.push(client.on((e: ProxyEvent) => {
    if (e.t !== 'rpc' || e.src !== 'self') return;
    onRpc(client.rpcs.at(-1)!.bytes);
  }));
  offs.push(hud.onViewChange(() => { pdaBox.win?.show(false); pdaBox.win = null; void pdaBox.sync(); subwayWin.win?.show(false); subwayWin.win = null; void subwayWin.sync(); collectorWin.reset(); void collectorWin.sync(); const reopen = mailWin.isOpen; mailWin.reset(); if (reopen) void mailWin.open(); const mk = marketWin.isOpen; marketWin.reset(); if (mk) void marketWin.open(); infoWin.reset(); releaseWin.reset(); void releaseWin.sync(); simWin.reset(); void simWin.sync(); const cs = supportWin.isOpen; supportWin.reset(); if (cs) { support.close(); } }));

  // ---- /hardline (PARITY-GAPS #26): the Operator's box and a waypoint at the nearest hardline (./hardline-waypoint.ts)
  let operatorBoxes = 0;
  async function nearestHardline(): Promise<{ name: string; text: string } | null> {
    const f = o.feet?.(), list = (await o.hardlines?.()) ?? [];
    const h = f ? nearestOf(list, f) : null;
    if (!h) return null;
    extraWaypoints.set('hardline', { pos: [h.pos[0], h.pos[1], h.pos[2]] });
    const text = nearestHardlineText(h.name, (id) => data.str(id));
    operatorBoxes++;
    void confirmBox(host, operatorStr(OPERATOR_STR.title, (id) => data.str(id)), text, true, { onOpen: (w) => { lastOperatorBox = w; } });
    return { name: h.name, text };
  }
  let lastOperatorBox: Win | null = null;

  const api = {
    subway, subwayWin, useSubwayCar, lines, collector, collectorWin, useCollector, collectors, mail, mailWin, pdaBox, upload,
    /** /mail: Phone > Email. */
    openMail() { void mailWin.open(); },
    market, marketWin, info, infoWin, playerInfo, release, releaseWin, sim, simWin, support, supportWin,
    /** /hardline (#26). */
    nearestHardline, get operatorBox() { return lastOperatorBox; }, get operatorBoxes() { return operatorBoxes; },
    /** /bug (true), /ccr and /report (false): CS Assist (0x6223ce60). */
    openSupport(bug: boolean) { void supportWin.open(bug); },
    /** A booth's or the Loading Area's Marketplace. */
    openMarket() { void marketWin.open(); },
    /** Subway cars the server shows near a point, nearest first (for tests). */
    subwayCars(near: readonly number[]) {
      return [...state.entities.values()].filter((e) => e.goid === W.SUBWAY_CAR_GOID && e.pos)
        .map((e) => ({ view: e.view, spawn: e.spawn, pos: e.pos!, d: Math.hypot(e.pos![0] - near[0], e.pos![2] - near[2]) }))
        .sort((a, b) => a.d - b.d);
    },
    destroy() { for (const f of offs) f(); subwayWin.win?.show(false); collectorWin.reset(); mailWin.reset(); marketWin.reset(); infoWin.reset(); releaseWin.reset(); simWin.reset(); supportWin.reset(); },
  };
  (window as any).mxoParity = api;
  return api;
}
