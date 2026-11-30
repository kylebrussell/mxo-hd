/**
 * Lane OpusWebParity in play.html (docs/PARITY-GAPS.md): stock-client features the web client lacked, one module per
 * feature, all driven by the server's records and drawn in the client's own .uia layouts. One call from play.ts:
 *
 *   const parity = mountParity({ client, hud, store, metr: () => net.metr, log });
 *   parity.destroy();   // with the HUD
 *
 * Features: the subway map (./subway-*.ts).
 */
import type { AssetStore } from '../../assets';
import type { ProxyClient, ProxyEvent } from '../../net/client';
import type { Hud } from '../index';
import { parseUia, type UiaLayout } from '../../formats/uia';
import { parseSubwayNets, subwayWorld, subwayWorldOfMetr, SUBWAY_STRINGS, type SubwayLine } from '../../formats/nets';
import { parseSta } from '../install/sta';
import { registerUsables } from '../../world/interact';
import { S8_CSS, layoutLoader, ownCtx, type WinHost } from '../s8social/win';
import type { UiaCtx } from '../uia/render';
import * as W from '../../net/subway';
import { SubwayMap } from './subway-model';
import { SubwayWindow, SUBWAY_LAYOUT } from './subway-window';

export interface ParityOptions {
  client: ProxyClient;
  hud: Hud;
  store?: AssetStore;
  /** The .metr of the world we are in (the last 06), or null. */
  metr(): string | null | undefined;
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
    if (s?.has(rid)) void s.read(rid).then(parseSta).then((m) => { subwayNames.set(rid, m); subwayWin.render(); }).catch(() => {});
  };
  const subway = new SubwayMap({
    send: (b, note) => rpc(b, note),
    world: () => subwayWorldOfMetr(o.metr())?.world ?? null,
    lines, sys, str: (id) => data.str(id),
    changed: () => { loadNames(SUBWAY_STRINGS.networks); loadNames(SUBWAY_STRINGS.locations); void subwayWin.sync(); },
  });
  const subwayWin = new SubwayWindow(host, subway, layoutByRid(store, SUBWAY_LAYOUT), (rid, id) => subwayNames.get(rid)?.get(id));

  // E on a subway car (goid 6568, a server view): 80 c7 <view> <spawn> 02 00, and the server opens the map.
  offs.push(registerUsables(() => [...state.entities.values()]
    .filter((e) => e.goid === W.SUBWAY_CAR_GOID && e.pos)
    .map((e) => ({ id: 'subway-' + e.view, kind: 'subway-car', pos: e.pos!, reach: 900, label: 'Subway', use: () => useSubwayCar(e.view, e.spawn) }))));
  function useSubwayCar(view: number, spawn: number) { rpc(W.subwayCarUseRecord(view, spawn), `80 c7 use subway car view ${view}`); }

  // ---- server records
  const onRpc = (b: Uint8Array) => { subway.onRpc(b); };
  offs.push(client.on((e: ProxyEvent) => {
    if (e.t !== 'rpc' || e.src !== 'self') return;
    onRpc(client.rpcs[client.rpcs.length - 1].bytes);
  }));
  offs.push(hud.onViewChange(() => { subwayWin.win?.show(false); subwayWin.win = null; void subwayWin.sync(); }));

  const api = {
    subway, subwayWin, useSubwayCar, lines,
    /** Subway cars the server shows near a point, nearest first (for tests). */
    subwayCars(near: readonly number[]) {
      return [...state.entities.values()].filter((e) => e.goid === W.SUBWAY_CAR_GOID && e.pos)
        .map((e) => ({ view: e.view, spawn: e.spawn, pos: e.pos!, d: Math.hypot(e.pos![0] - near[0], e.pos![2] - near[2]) }))
        .sort((a, b) => a.d - b.d);
    },
    destroy() { for (const f of offs) f(); subwayWin.win?.show(false); },
  };
  (window as any).mxoParity = api;
  return api;
}
