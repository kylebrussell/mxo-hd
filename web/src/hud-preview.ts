/**
 * Dev page (hud.html): the HUD without a server, for layout, font, anchoring and scale checks. It mounts the real
 * HUD (src/ui) over the install (the dev server's /install/ route) with a stand-in for the proxy client and a
 * little synthetic state (names, vitals, a target, chat lines, buddies). Nothing here talks to a server.
 *   hud.html?scale=1.5   sets --mxo-ui-scale (the graphics settings' HUD scale) for the page
 */
import { HttpRangeFS } from './vfs';
import { AssetStore } from './assets';
import { mountHud } from './ui';
import type { ProxyClient, ProxyEvent } from './net/client';
import { SettingsStore } from './render/settings';
import { applyUiScale } from './render/settings-panel';

const params = new URLSearchParams(location.search);
const hex = (s: string) => [...s, '\0'].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
const le = (v: number, n = 2) => Array.from({ length: n }, (_, i) => ((v >>> (8 * i)) & 255).toString(16).padStart(2, '0')).join('');

const listeners = new Set<(e: ProxyEvent) => void>();
const creations: Extract<ProxyEvent, { t: 'creation' }>[] = [
  { t: 'creation', src: 'self', view: 2, goid: 12, spawn: 1, name: 'Preview', attrs: { CharacterName: hex('Preview'), RealFirstName: hex('Thomas'), RealLastName: hex('Anderson'), Level: le(12, 1), Health: le(412), MaxHealth: le(560), InnerStrengthAvailable: le(180), InnerStrengthMax: le(240) } },
  { t: 'creation', src: 'self', view: 101, goid: 300, spawn: 7, name: 'Crow Bars Braggart', attrs: { Level: le(14, 1), Health: le(300), MaxHealth: le(420), NPCRank: le(2, 1) } },
  { t: 'creation', src: 'self', view: 102, goid: 12, spawn: 8, name: 'WebRunner', attrs: { Level: le(9, 1) } },
];
const client = {
  open: false, creations, rpcs: [], views: [], problems: [], sent: { rpcs: 0, views: 0 },
  on(f: (e: ProxyEvent) => void) { listeners.add(f); return () => listeners.delete(f); },
  rpc() {}, view() {},
} as unknown as ProxyClient;

const settings = new SettingsStore();
const scale = Number(params.get('scale'));
if (scale > 0) document.documentElement.style.setProperty('--mxo-ui-scale', String(scale));
else applyUiScale(settings.settings);
settings.subscribe((s) => { if (!(scale > 0)) applyUiScale(s); });

const store = params.get('hud') === 'css' ? undefined : await AssetStore.open(new HttpRangeFS()).catch(() => undefined);
let yaw = 0.6;
const hud = mountHud(document.getElementById('ui')!, client, { store, position: () => [17620, 0, 3093], yaw: () => yaw, settings });
setInterval(() => { yaw += 0.01; }, 50);

const s = hud.state;
s.exp = 3_260_000; s.info = 125_340;
s.target = 101;
s.team = { teamId: 1, name: "Preview's Mission Team", leader: 1, members: new Map([[1, 'Preview'], [2, 'WebRunner']]) };
s.buddies.set('WebRunner', { online: true }); s.buddies.set('Morpheus', { online: false }); s.buddies.set('Ghost', { online: true });
s.latency = { ms: 48, at: performance.now() };
const t = performance.now();
const sys = (text: string, channel = 'system') => s.chat.push({ at: t, line: { kind: 'system', type: 7, channel, charId: 0, from: null, text } });
const say = (from: string, text: string, channel = 'area') => s.chat.push({ at: t, line: { kind: 'player', type: 0, channel, charId: 0, from, text } });
sys('You do not have this ability loaded.'); sys('You enter combat.'); sys('Character data for Preview has been written to the database.');
sys('Crow Bars Braggart successfully hit Preview with a Speed Twin WestTek 49SAs for 13 damage.', 'ability');
say('WebRunner', 'anyone up for the Courier mission in Richland?'); say('Preview', '?tactic power'); say('Ghost', 'meet at Mara hardline', 'team');
say('Morpheus', 'The Matrix has you.', 'tell');
// [items] bag, paper doll and archive for the Stage 8 inventory / abilities / upgrade windows (synthetic)
for (const [slot, goid, count] of [[1, 7332, 12], [2, 39412, 3], [3, 2399, 5], [4, 47260, 1], [5, 2565, 1], [0x65, 47261, 1], [0x61, 43016, 1]]) s.inventory.set(slot, { slot, goid, count, purity: 0 });
for (const [slot, id, level, loaded] of [[0, 2, 12, 1], [1, 198, 5, 1], [2, 57, 3, 1], [3, 12, 1, 0], [4, 188, 1, 0], [5, 184, 2, 0]]) {
  s.known.push({ slot, descriptor: (0x80000000 | (id << 10) | level) >>> 0, id, level });
  if (loaded) s.loaded.set(slot, { id, level });
}
for (const [id, v] of [[0x4e, 24], [0x4f, 27], [0x51, 28], [0x52, 25], [0x54, 26]]) s.attributes.set(id, v);
s.changed();
/** Feeds a synthetic server record (hex) through the stand-in client, e.g. the Stage 8 mission records. */
const server = (h: string) => {
  const bytes = Uint8Array.from(h.replace(/\s+/g, '').match(/../g)!.map((x) => parseInt(x, 16)));
  (client.rpcs as unknown as { src: string; n: number; bytes: Uint8Array; at: number }[]).push({ src: 'self', n: 0, bytes, at: performance.now() });
  for (const l of listeners) l({ t: 'rpc', src: 'self', n: 0, hex: h });
};
/** Stage 8: the mission windows over synthetic records (src/game/mission-demo.ts), stage by stage. */
const missionDemo = async (stage: string) => { const { missionDemo: demo } = await import('./game/mission-demo'); for (const r of demo(0x200)[stage] ?? []) server(r); };
(window as any).mxoPreview = { hud, settings, state: s, server, missionDemo };
