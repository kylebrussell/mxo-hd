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
const root = document.getElementById('ui')!;
const readabilityDemo = params.get('e2e') === 'readability';
const hud = mountHud(root, client, { store, position: () => [17620, 0, 3093], yaw: () => yaw, settings,
  opponent: readabilityDemo ? (view) => view === 101 ? 2 : undefined : undefined });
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

if (readabilityDemo) {
  const [{ CombatHud }, { Nameplates }, { h }, { parseExpGain }] = await Promise.all([
    import('./ui/combat'), import('./game/nameplates'), import('./ui/dom'), import('./net/game'),
  ]);
  const info = document.getElementById('info')!;
  info.style.opacity = '1';
  info.style.top = '60%';
  const plane = h('div', { 'aria-label': 'Nameplate preview' });
  document.body.insertBefore(plane, root);
  const plates = new Nameplates(plane);
  plates.lift = 0;
  const labels = new Map<number, import('./game/nameplates').Plate>([
    [101, { text: 'Crow Bars Braggart', kind: 'npc', relation: 'hostile', pos: [-0.5, 0.1, 1800], health: 300, maxHealth: 420, levelDifference: 2 }],
    [102, { text: 'WebRunner', kind: 'player', relation: 'friendly', pos: [0.5, 0.1, 3600], health: 75, maxHealth: 100 }],
  ]);
  const ui = new CombatHud(root, {
    self: 2, name: (view) => view === 2 ? 'Preview' : s.entities.get(view ?? 0)?.name ?? 'Unknown',
    anchor: (view) => view === 2 ? [0, 0.25, 0] : labels.get(view)?.pos,
  });
  for (const p of ui.panels()) p.el.hidden = true;
  const healAndXp = () => {
    ui.seedHealth(2, 400);
    ui.emit({ type: 'health', entity: 2, health: 420 });
    server('80 e6 64 00 00 00 01 00 00 00');
  };
  const button = h('button', { type: 'button', onclick: () => {
    ui.emit({ type: 'damage', entity: 101, amount: 38, absorbed: 0 });
    ui.emit({ type: 'damage', entity: 2, amount: 12, absorbed: 0 });
    ui.emit({ type: 'shot', shooter: 2, target: 102, hit: false });
    healAndXp();
  } }, 'Play sample events');
  const check = h('p', { role: 'status' });
  let checkPair = false;
  const pair = h('button', { type: 'button', onclick: () => { healAndXp(); checkPair = true; } }, 'Check simultaneous heal and XP');
  client.on((e) => {
    const packet = e.t === 'rpc' && client.rpcs.at(-1);
    const gain = packet && parseExpGain(packet.bytes);
    if (gain) ui.gainExperience(gain.gain);
  });
  info.replaceChildren(h('p', {}, 'Change Readability options, then play the sample events.'), button, pair, check);
  const matrix = new Float32Array(16);
  matrix[0] = matrix[5] = matrix[15] = 2;
  const frame = () => {
    plates.layout(labels, matrix, [0, 0, 0], innerWidth, innerHeight);
    ui.frame(matrix, innerWidth, innerHeight);
    if (checkPair) {
      checkPair = false;
      const heal = ui.textBoxes('heal'), xp = ui.textBoxes('xp');
      const box = (r?: [number, number, number, number]) => r && { top: r[1], bottom: r[3] };
      const a = box(heal[heal.length - 1]), b = box(xp[xp.length - 1]);
      check.textContent = !a || !b ? 'Enable Health gained and Experience gained to check the pair.'
        : a.bottom <= b.top || b.bottom <= a.top ? 'PASS: +20 HP and +100 XP have separate lines.' : 'FAIL: combat text overlaps.';
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
