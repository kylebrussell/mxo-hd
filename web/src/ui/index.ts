/**
 * Stage 5: the in-game HUD in HTML/CSS/TS (docs/FEASIBILITY.md, "UI/HUD"), driven by real server traffic only:
 * margin character data (proxy-forwarded, src/net/margin.ts), RPCs (src/net/game.ts) and view lists (src/net/attrs.ts),
 * with names, icons and maps read from the user's install at runtime (src/ui/data.ts). One entry point:
 *
 *   const hud = mountHud(root, client, game);   // after ProxyClient.connect; hud.destroy() before a new client
 *
 * Panels: chat, vitals, target (with a nearby list), ability bar, and windows for abilities, inventory, team/crew,
 * missions, map and character info. Keys (when not typing): Enter chat, Tab next target, Esc clear target, 1–0 ability
 * bar, K abilities, I inventory, P team, J missions, M map, U character.
 */
import type { AssetStore } from '../assets';
import type { ProxyClient } from '../net/client';
import * as G from '../net/game';
import { ATTRIBUTE_NAMES } from '../net/margin';
import { HudState, type Entity } from './state';
import { GameData, type Named } from './data';
import { HUD_CSS } from './style';
import { h, bar, pane } from './dom';
import { worldToPage } from './install/atlas';

type V3 = [number, number, number];
export interface HudGame {
  /** The install (names, icons, maps); optional. */
  store?: AssetStore;
  /** Your feet position as the client holds it (what it sends the server), or null before the spawn. */
  position(): V3 | null;
  /** Camera yaw in radians (0 = +Z, increasing towards +X). */
  yaw(): number;
}

export interface Hud {
  state: HudState;
  data: GameData;
  /** Test/evidence hooks. */
  send: { chat(text: string, channel?: number): void; tell(handle: string, text: string): void; target(view: number | null): void;
    cast(id: number): void; load(id: number, level: number, slot: number): void; unload(id: number, slot: number): void;
    missions(org: number): void; missionInfo(txn: number, index: number, org: number): void; acceptMission(): void;
    invite(handle: string): void; answerInvite(inviter: string, accept: boolean): void; useItem(slot: number): void; moveItem(from: number, to: number): void; whereAmI(): void; respawn(): void };
  toggle(win: WindowName, open?: boolean): void;
  destroy(): void;
}

type WindowName = 'abilities' | 'inventory' | 'team' | 'missions' | 'map' | 'character';

let styleInjected = false;

export function mountHud(root: HTMLElement, client: ProxyClient, game: HudGame): Hud {
  if (!styleInjected) { document.head.append(h('style', {}, HUD_CSS)); styleInjected = true; }
  root.innerHTML = '';
  root.classList.add('mxo-hud');
  const state = new HudState(client);
  const data = new GameData(() => game.store, () => { names.clear(); schedule(); });
  const names = new Map<string, Named>();
  /** Name/icon lookups are async; render with what's known and re-render when they arrive. */
  const named = (kind: 'ability' | 'item', id: number): Named => {
    const k = kind + id;
    const hit = names.get(k);
    if (hit) return hit;
    const fallback = { name: `${kind} ${id}` };
    names.set(k, fallback);
    (kind === 'ability' ? data.ability(id) : data.item(id)).then((n) => { names.set(k, n); schedule(); });
    return fallback;
  };
  const rpc = (b: Uint8Array) => { if (client.open) client.rpc(b); };
  let txn = 1;
  let tellCounter = 0;

  // ---------------------------------------------------------------- actions (client RPCs)
  const send: Hud['send'] = {
    chat(text, channel = G.CHANNEL.area) {
      rpc(G.chatTo(channel, text));
      if (!text.startsWith('?')) state.chat.push({ at: performance.now(), mine: true, line: { kind: 'player', type: channel, channel: CHANNEL_NAME[channel] ?? 'area', charId: state.self.charId, from: state.self.name || 'You', text } });
      else state.chat.push({ at: performance.now(), mine: true, line: { kind: 'system', type: 0, channel: 'self', charId: 0, from: null, text: '> ' + text } });
      state.changed();
    },
    tell(handle, text) {
      rpc(G.tellTo(handle, text, tellCounter++ & 0xff));
      state.chat.push({ at: performance.now(), mine: true, line: { kind: 'player', type: G.CHANNEL.tell, channel: 'tell', charId: 0, from: `to ${handle}`, text } });
      state.changed();
    },
    target(view) {
      const en = view == null ? undefined : state.entities.get(view);
      state.target = en ? en.view : null;
      rpc(G.targetRecord(en ? en.view : 0, en ? en.spawn : 0));
      state.changed();
    },
    cast(id) {
      const en = state.target != null ? state.entities.get(state.target) : undefined;
      rpc(G.abilityCastRecord(id, en ? en.view : 2, en ? en.spawn : 0));
      data.ability(id).then((n) => { state.chat.push({ at: performance.now(), line: { kind: 'system', type: 0, channel: 'ability', charId: 0, from: null, text: `You use ${n.name}${en ? ' on ' + en.name : ''}.` } }); state.changed(); });
    },
    respawn() { rpc(G.respawnRecord()); },
    load(id, level, slot) { rpc(G.abilityLoadRecord([{ slot, id, level }])); },
    unload(id, slot) { rpc(G.abilityLoadRecord([{ slot, id, level: 0 }], true)); },
    missions(org) { rpc(G.missionRequestRecord(txn++, org)); },
    missionInfo(t, index, org) { state.noteMissionInfo(t, index, org); rpc(G.missionInfoRecord(t, index)); },
    acceptMission() { if (state.missionInfo) rpc(G.missionAcceptRecord(state.missionInfo.txn)); },
    invite(handle) { rpc(G.teamInviteRecord(handle)); state.sys(`You invite ${handle} to a team.`); state.changed(); },
    answerInvite(inviter, accept) { rpc(G.inviteAnswerRecord(inviter, accept)); state.invites = state.invites.filter((i) => i.inviter !== inviter); state.changed(); },
    useItem(slot) { rpc(G.useItemRecord(slot)); },
    moveItem(from, to) { rpc(G.itemMoveRecord(from, to)); },
    whereAmI() { rpc(G.whereAmIRecord()); },
  };

  // ---------------------------------------------------------------- panes
  const vitals = pane('vitals', 'Player');
  const target = pane('target', 'Target');
  const chat = buildChat();
  const abar = h('div', { class: 'pane abar' });
  const castbar = h('div', { class: 'castbar' });
  const toolbar = h('div', { class: 'pane toolbar' });
  root.append(vitals.el, target.el, chat.el, abar, castbar, toolbar);

  const windows = new Map<WindowName, ReturnType<typeof pane> & { render: () => void }>();
  const winDefs: [WindowName, string, string, () => void][] = [
    ['abilities', 'Abilities', 'K', () => renderAbilities()],
    ['inventory', 'Inventory', 'I', () => renderInventory()],
    ['team', 'Team / Crew', 'P', () => renderTeam()],
    ['missions', 'Missions', 'J', () => renderMissions()],
    ['map', 'Map', 'M', () => renderMap()],
    ['character', 'Character', 'U', () => renderCharacter()],
  ];
  winDefs.forEach(([name, title, key, render], i) => {
    const p = pane('win ' + name, `${title} (${key})`, () => toggle(name, false));
    p.el.style.right = 120 + i * 18 + 'px'; p.el.style.top = 150 + i * 22 + 'px'; p.el.style.display = 'none';
    windows.set(name, { ...p, render });
    root.append(p.el);
    toolbar.append(h('button', { title: `${title} (${key})`, onclick: () => toggle(name) }, title));
  });

  function toggle(name: WindowName, open?: boolean) {
    const w = windows.get(name)!;
    const show = open ?? w.el.style.display === 'none';
    w.el.style.display = show ? '' : 'none';
    if (show) { root.append(w.el); w.render(); }
  }

  // ---------------------------------------------------------------- chat
  type Tab = 'all' | 'area' | 'team' | 'crew' | 'tell' | 'system';
  function buildChat() {
    const p = pane('chat', 'Chat');
    let tab: Tab = 'all';
    let shown = 0;
    const tabs = h('div', { class: 'tabs' });
    const lines = h('div', { class: 'lines' });
    const input = h('input', { placeholder: 'Enter: chat · ?command · /t Name text · /team · /crew', maxLength: 250 }) as HTMLInputElement;
    const chanSel = h('select', {}, ...['area', 'team', 'crew', 'faction'].map((c) => h('option', { value: c }, c))) as HTMLSelectElement;
    const form = h('form', {}, chanSel, input, h('button', {}, 'Send'));
    p.body.replaceWith(h('div', { style: { display: 'contents' } }, tabs, lines, form));
    for (const t of ['all', 'area', 'team', 'crew', 'tell', 'system'] as Tab[]) {
      tabs.append(h('button', { class: t === tab ? 'on' : '', onclick: (e: Event) => { tab = t; for (const b of tabs.children) b.classList.remove('on'); (e.target as HTMLElement).classList.add('on'); lines.innerHTML = ''; shown = 0; render(); } }, t));
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = input.value.trim();
      input.value = '';
      if (!text) { input.blur(); return; }
      const tell = /^\/(?:t|tell)\s+(\S+)\s+(.+)$/i.exec(text);
      const grp = /^\/(team|crew|faction|say)\s+(.+)$/i.exec(text);
      if (tell) send.tell(tell[1], tell[2]);
      else if (grp) send.chat(grp[2], CHANNEL_OF[grp[1].toLowerCase()]);
      else if (/^\/where/i.test(text)) send.whereAmI();
      else if (/^\/invite\s+(\S+)/i.test(text)) send.invite(text.split(/\s+/)[1]);
      else send.chat(text, CHANNEL_OF[chanSel.value]);
      input.blur();
    });
    const match = (c: string) => tab === 'all' || (tab === 'system' ? ['system', 'broadcast', 'modal', 'self'].includes(c) : c === tab);
    function render() {
      for (; shown < state.chat.length; shown++) {
        const { line, mine, at } = state.chat[shown];
        if (!match(line.channel)) continue;
        const time = new Date(Date.now() - (performance.now() - at)).toTimeString().slice(0, 5);
        const text = line.stringId ? clientString(line.stringId, line.text) : line.text;
        const who = line.kind === 'player' ? `[${line.channel}] ${line.from}: ` : '';
        lines.append(h('div', { class: `ch-${mine && line.kind === 'player' ? line.channel : line.channel}` }, h('span', { class: 'muted' }, time + ' '), who + text));
      }
      lines.scrollTop = lines.scrollHeight;
    }
    return { el: p.el, render, input };
  }

  /** A system line given as a client string id: the install's text with its parameter, else the id. */
  function clientString(id: number, param: string) {
    const t = data.str(id);
    if (!t) return `[client string 0x${id.toString(16)}]${param ? ' ' + param : ''}`;
    return param ? (/%s|%1|\{0\}/.test(t) ? t.replace(/%s|%1|\{0\}/, param) : `${t} ${param}`) : t;
  }

  // ---------------------------------------------------------------- vitals, target
  function renderVitals() {
    const s = state.self, b = vitals.body;
    b.innerHTML = '';
    b.append(
      h('div', { class: 'name' }, h('span', {}, s.name || '—'), h('span', { class: 'muted' }, s.level ? `Level ${s.level}` : '')),
      bar('hp', s.health, s.maxHealth, `Health ${s.health} / ${s.maxHealth}`),
      bar('is', s.is, s.isMax, `Inner Strength ${s.is} / ${s.isMax}`),
      h('div', { class: 'muted' }, `Info ${state.info.toLocaleString()} · Exp ${state.exp.toLocaleString()}${s.isDead ? ' · DEAD' : ''}${s.teamId ? ' · team ' + s.teamId : ''}`),
    );
    if (s.isDead || (s.maxHealth && !s.health)) b.append(h('button', { onclick: () => send.respawn() }, 'Respawn (81 4c)'));
  }

  function nearby(): (Entity & { d: number })[] {
    const f = game.position();
    return [...state.entities.values()]
      .filter((e) => e.kind !== 'object' || e.name !== `goid ${e.goid}`)
      .map((e) => ({ ...e, d: f && e.pos ? Math.hypot(e.pos[0] - f[0], e.pos[2] - f[2]) / 100 : Infinity }))
      .sort((a, b) => a.d - b.d);
  }

  function renderTarget() {
    const b = target.body;
    b.innerHTML = '';
    const en = state.target != null ? state.entities.get(state.target) : undefined;
    const f = game.position();
    if (en) {
      const d = f && en.pos ? Math.hypot(en.pos[0] - f[0], en.pos[2] - f[2]) / 100 : null;
      b.append(
        h('div', { class: 'name' }, h('span', { class: 'kind-' + en.kind }, en.name), h('span', { class: 'muted' }, en.level != null ? `Level ${en.level}` : en.kind)),
        en.maxHealth ? bar('hp', en.health ?? 0, en.maxHealth, `Health ${en.health} / ${en.maxHealth}${en.isDead ? ' (dead)' : ''}`) : h('div', { class: 'muted' }, 'no health'),
        h('div', { class: 'muted' }, `${en.kind} · view ${en.view} · goid ${en.goid}${d != null ? ` · ${d.toFixed(1)} m` : ''}`),
      );
    } else b.append(h('div', { class: 'muted' }, 'No target. Click a name below, or Tab.'));
    const list = h('div', { class: 'nearby' });
    for (const e of nearby().slice(0, 30)) {
      list.append(h('div', { class: e.view === state.target ? 'sel' : '', onclick: () => send.target(e.view) },
        h('span', { class: 'kind-' + e.kind }, e.name), h('span', { class: 'muted' }, Number.isFinite(e.d) ? e.d.toFixed(0) + ' m' : '')));
    }
    b.append(list);
  }

  // ---------------------------------------------------------------- abilities
  const iconStyle = (n: Named) => (n.icon ? `background-image:url(${n.icon})` : '');
  function slotEl(n: Named, lv: string, key: string, onclick: () => void, cd?: number) {
    const el = h('div', { class: 'slot', title: n.name + (n.description ? '\n' + n.description : ''), onclick });
    el.setAttribute('style', iconStyle(n));
    if (!n.icon) el.append(h('div', { class: 'txt' }, n.name));
    if (key) el.append(h('span', { class: 'key' }, key));
    if (lv) el.append(h('span', { class: 'lv' }, lv));
    if (cd && cd > 0) el.append(h('div', { class: 'cd' }, cd.toFixed(0)));
    return el;
  }
  /** The bar shows the loaded abilities that can be cast (passives are loaded too); first ten by slot. */
  const barAbilities = () => [...state.loaded.entries()].sort((a, b) => a[0] - b[0]).slice(0, 10);
  function renderBar() {
    abar.innerHTML = '';
    const now = performance.now();
    barAbilities().forEach(([slot, a], i) => {
      const cd = state.cooldowns.get(a.id);
      abar.append(slotEl(named('ability', a.id), String(a.level), String((i + 1) % 10), () => send.cast(a.id), cd ? (cd.until - now) / 1000 : 0));
      void slot;
    });
    if (!state.loaded.size) abar.append(h('span', { class: 'muted', style: { padding: '8px' } }, 'no abilities loaded (margin data type 06)'));
    castbar.innerHTML = '';
    const c = state.casting;
    if (c && now - c.at < c.seconds * 1000) castbar.append(bar('cast', now - c.at, c.seconds * 1000, `${named('ability', c.id).name} ${((c.seconds * 1000 - (now - c.at)) / 1000).toFixed(1)} s`));
  }

  function renderAbilities() {
    const w = windows.get('abilities')!;
    if (w.el.style.display === 'none') return;
    w.body.innerHTML = '';
    const loadedById = new Map([...state.loaded.entries()].map(([slot, a]) => [a.id, slot]));
    // An ability loads into its own archive slot (the slot margin 07 lists it under), as the server's loadout checks.
    w.body.append(h('div', { class: 'muted' }, `${state.known.length} known (margin 07), ${state.loaded.size} loaded (margin 06 + 80 b2/b3). Click an icon to use it.`));
    const t = h('table', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Ability'), h('th', {}, 'Lv'), h('th', {}, '')));
    const seen = new Set<number>();
    for (const a of state.known) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      const n = named('ability', a.id);
      const slot = loadedById.get(a.id);
      t.append(h('tr', {},
        h('td', {}, n.icon ? h('img', { class: 'icon', src: n.icon, onclick: () => send.cast(a.id) }) : ''),
        h('td', { title: (n.internal ?? '') + (n.description ? '\n' + n.description : '') }, n.name),
        h('td', {}, String(a.level)),
        h('td', {}, slot != null ? h('button', { onclick: () => send.unload(a.id, slot) }, 'Unload') : h('button', { onclick: () => send.load(a.id, a.level, a.slot) }, 'Load'))));
    }
    w.body.append(t);
  }

  // ---------------------------------------------------------------- inventory
  let selSlot: number | null = null;
  function renderInventory() {
    const w = windows.get('inventory')!;
    if (w.el.style.display === 'none') return;
    w.body.innerHTML = '';
    w.body.append(h('div', { class: 'muted' }, `${state.inventory.size} items (margin 05, then 5e/5f/65). Click to select, click an empty slot to move there.`));
    const grid = h('div', { class: 'grid' });
    const maxSlot = Math.max(23, ...state.inventory.keys());
    for (let s = 0; s <= maxSlot; s++) {
      const it = state.inventory.get(s);
      if (!it) { grid.append(h('div', { class: 'slot', onclick: () => { if (selSlot != null) { send.moveItem(selSlot, s); selSlot = null; } } })); continue; }
      const n = it.ability ? named('ability', it.ability.id) : named('item', it.goid);
      const el = slotEl(n, it.count > 1 ? String(it.count) : '', '', () => { selSlot = selSlot === s ? null : s; renderInventory(); });
      if (selSlot === s) el.classList.add('sel');
      grid.append(el);
    }
    w.body.append(grid);
    const sel = selSlot != null ? state.inventory.get(selSlot) : undefined;
    if (sel) {
      const n = sel.ability ? named('ability', sel.ability.id) : named('item', sel.goid);
      w.body.append(h('div', { class: 'section' }, n.name), h('div', { class: 'muted' }, `slot ${sel.slot} · goid ${sel.goid}${sel.count > 1 ? ' · ×' + sel.count : ''}`),
        n.description ? h('div', {}, n.description) : '', h('button', { onclick: () => send.useItem(sel.slot) }, 'Use'));
    }
  }

  // ---------------------------------------------------------------- team / crew
  function renderTeam() {
    const w = windows.get('team')!;
    if (w.el.style.display === 'none') return;
    const b = w.body;
    b.innerHTML = '';
    b.append(h('div', { class: 'section' }, 'Team'));
    if (state.team) {
      b.append(h('div', {}, `${state.team.name || 'Team'} (id ${state.team.teamId})`));
      for (const [id, handle] of state.team.members) b.append(h('div', {}, `${id === state.team.leader ? '★ ' : '· '}${handle}`));
      b.append(h('button', { onclick: () => { rpc(G.leaveGroupRecord(3)); } }, 'Leave team'));
    } else b.append(h('div', { class: 'muted' }, 'Not in a team.'));
    const inv = h('input', { placeholder: 'handle', size: 14 }) as HTMLInputElement;
    b.append(h('form', { onsubmit: (e: Event) => { e.preventDefault(); if (inv.value.trim()) send.invite(inv.value.trim()); } }, inv, h('button', {}, 'Invite')));
    for (const i of state.invites) b.append(h('div', { class: 'warn' }, `${i.inviter} invites you (${i.team}) `,
      h('button', { onclick: () => send.answerInvite(i.inviter, true) }, 'Accept'), ' ', h('button', { onclick: () => send.answerInvite(i.inviter, false) }, 'Decline')));
    b.append(h('div', { class: 'section' }, 'Crew'));
    if (state.crew?.crewId) {
      b.append(h('div', {}, state.crew.name));
      for (const m of state.crew.members) b.append(h('div', { class: m.online ? '' : 'muted' }, m.handle));
    } else b.append(h('div', { class: 'muted' }, state.crew ? 'No crew (80 86 with crew 0).' : 'No crew data yet.'));
  }

  // ---------------------------------------------------------------- missions
  function renderMissions() {
    const w = windows.get('missions')!;
    if (w.el.style.display === 'none') return;
    const b = w.body;
    b.innerHTML = '';
    b.append(h('div', {}, 'Ask a contact for missions: ', ...Object.entries(G.MISSION_ORGS).map(([org, name]) => h('button', { onclick: () => send.missions(Number(org)) }, name))));
    for (const o of [...state.offers.values()].reverse().slice(0, 3)) {
      b.append(h('div', { class: 'section' }, `${data.str(o.nameId) ?? 'Contact ' + o.contact} — ${o.list.length} offered${o.done ? '' : '…'}`));
      const t = h('table', {});
      for (const m of o.list) t.append(h('tr', { class: 'pick', onclick: () => send.missionInfo(o.txn, m.index, m.org) }, h('td', {}, String(m.index)), h('td', {}, m.title)));
      b.append(t);
    }
    if (state.missionInfo) {
      b.append(h('div', { class: 'section' }, 'Briefing'), h('div', {}, state.missionInfo.description || '(no description)'),
        h('button', { onclick: () => send.acceptMission() }, 'Accept mission'));
    }
    if (state.mission) {
      const m = state.mission;
      b.append(h('div', { class: 'section' }, `Active: ${m.title}`));
      for (const [id, o] of m.objectives) b.append(h('div', {}, `${o.state ? '☐' : '·'} ${o.text}`, h('span', { class: 'muted' }, ` (#${id}, state ${o.state})`)));
      for (const [i, p] of m.locations) b.append(h('div', { class: 'muted' }, `location ${i}: ${p.map((v) => v.toFixed(0)).join(', ')}`));
    }
  }

  // ---------------------------------------------------------------- map
  const mapCanvas = h('canvas', { width: 512, height: 512 }) as HTMLCanvasElement;
  let mapImg: { rid: number; img: HTMLCanvasElement | undefined } | null = null;
  function renderMap() {
    const w = windows.get('map')!;
    if (w.el.style.display === 'none') return;
    const f = game.position() ?? state.self.pos;
    if (!w.body.contains(mapCanvas)) { w.body.innerHTML = ''; w.body.append(mapCanvas, h('div', { class: 'muted mapinfo' })); w.el.style.width = '420px'; }
    const info = w.body.querySelector('.mapinfo') as HTMLElement;
    const page = f ? data.districtAt(f[0], f[2]) : undefined;
    const g = mapCanvas.getContext('2d')!;
    g.fillStyle = '#000'; g.fillRect(0, 0, 512, 512);
    if (!page || !f) { info.textContent = f ? `${data.status}; no district map holds ${f[0].toFixed(0)}, ${f[2].toFixed(0)}` : 'no position yet'; return; }
    if (mapImg?.rid !== page.imageId) { mapImg = { rid: page.imageId, img: undefined }; data.image(page.imageId).then((img) => { if (mapImg?.rid === page.imageId) { mapImg.img = img; renderMap(); } }); }
    if (mapImg.img) g.drawImage(mapImg.img, 0, 0, 512, 512);
    const px = (x: number, z: number) => { const [u, v] = worldToPage(page, x, z); return [u * 512, v * 512] as const; };
    for (const e of state.entities.values()) {
      if (!e.pos) continue;
      const [x, y] = px(e.pos[0], e.pos[2]);
      g.fillStyle = e.kind === 'npc' ? '#ff7a5a' : e.kind === 'player' ? '#5ab4ff' : '#aaa';
      g.fillRect(x - 2, y - 2, 4, 4);
    }
    for (const p of state.mission?.locations.values() ?? []) { const [x, y] = px(p[0], p[2]); g.strokeStyle = '#ffe070'; g.strokeRect(x - 5, y - 5, 10, 10); }
    const [x, y] = px(f[0], f[2]);
    const yaw = game.yaw();
    g.save(); g.translate(x, y); g.rotate(yaw);
    g.fillStyle = '#40ff40'; g.strokeStyle = '#000';
    g.beginPath(); g.moveTo(0, -9); g.lineTo(6, 6); g.lineTo(0, 3); g.lineTo(-6, 6); g.closePath(); g.fill(); g.stroke();
    g.restore();
    const hood = data.neighbourhoodAt(f[0], f[2], page).map((p) => data.str(p.header)).filter(Boolean);
    info.textContent = `${data.str(page.header) ?? 'district'}${hood.length ? ' · ' + hood.join(' / ') : ''} · you at ${f[0].toFixed(0)}, ${f[2].toFixed(0)} → pixel ${x.toFixed(0)}, ${y.toFixed(0)}`
      + (state.serverPos ? ` · server (81 54): ${state.serverPos.pos.map((v) => v.toFixed(0)).join(', ')}` : '');
  }

  // ---------------------------------------------------------------- character
  function renderCharacter() {
    const w = windows.get('character')!;
    if (w.el.style.display === 'none') return;
    const b = w.body, s = state.self, bg = state.margin?.background;
    b.innerHTML = '';
    const kv = h('div', { class: 'kv' });
    const row = (k: string, v: string | number) => kv.append(h('b', {}, k), h('span', {}, String(v)));
    row('Handle', s.name || '—');
    row('Name', bg ? `${bg.firstName} ${bg.lastName}` : `${s.first} ${s.last}`);
    row('Level', s.level); row('Experience', state.exp.toLocaleString()); row('Information', state.info.toLocaleString());
    if (bg) { row('CQ points', bg.cq); row('Trait', bg.trait); row('In world', bg.inWorld ? 'yes' : 'Loading Area'); }
    row('Character id', s.charId);
    b.append(kv, h('div', { class: 'section' }, 'Attributes (80 b2)'));
    const at = h('div', { class: 'kv' });
    for (const [id, nm] of Object.entries(ATTRIBUTE_NAMES)) at.append(h('b', {}, nm), h('span', {}, `${state.attributes.get(Number(id)) ?? '?'}${bg?.spent.get(Number(id)) ? `  (${bg.spent.get(Number(id))} spent)` : ''}`));
    b.append(at);
    if (bg) {
      b.append(h('div', { class: 'section' }, 'Reputation (margin 02)'));
      const rp = h('div', { class: 'kv' });
      for (const [k, v] of Object.entries(bg.reputation)) rp.append(h('b', {}, k), h('span', {}, String(v)));
      b.append(rp);
      if (bg.background) b.append(h('div', { class: 'section' }, 'Background'), h('div', {}, bg.background));
    }
    b.append(h('div', { class: 'section' }, 'Margin data'), h('div', { class: 'muted' }, state.marginTypes.map((t) => `${t.name} (${t.type.toString(16)}): ${t.bytes} B`).join(' · ')),
      h('div', { class: 'muted' }, `${state.margin?.hardlines.length ?? 0} hardlines, ${state.margin?.recipes.length ?? 0} recipes known`),
      h('div', { class: 'muted' }, data.status));
  }

  // ---------------------------------------------------------------- render loop and keys
  let queued = false;
  function schedule() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; renderAll(); }); } }
  function renderAll() {
    data.ensure();
    renderVitals(); renderTarget(); renderBar(); chat.render();
    for (const w of windows.values()) w.render();
  }
  // The server's refusals (80 ba) become chat lines with the ability's name and reason.
  let refusalsShown = state.refusals.length;
  const offRefusals = state.on(() => {
    for (; refusalsShown < state.refusals.length; refusalsShown++) {
      const r = state.refusals[refusalsShown];
      data.ability(r.ability).then((n) => { state.chat.push({ at: r.at, line: { kind: 'system', type: 0, channel: 'modal', charId: 0, from: null, text: `${n.name}: refused (${G.REFUSAL[r.error] ?? 'error ' + r.error}).` } }); schedule(); });
    }
  });
  const offState = state.on(schedule);
  const timer = setInterval(() => { renderTarget(); renderBar(); if (windows.get('map')!.el.style.display !== 'none') renderMap(); }, 250);

  // Typing in the HUD must not reach the page's movement keys (play.ts listens on window).
  const stop = (e: KeyboardEvent) => { if ((e.target as HTMLElement).matches?.('input, select, textarea')) e.stopPropagation(); };
  root.addEventListener('keydown', stop);
  root.addEventListener('keyup', stop);
  const keys = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).matches?.('input, select, textarea')) return;
    if (e.code === 'Enter') { e.preventDefault(); document.exitPointerLock?.(); chat.input.focus(); return; }
    if (e.code === 'Tab') {
      e.preventDefault();
      const list = nearby().filter((x) => x.kind !== 'object');
      if (!list.length) return;
      const i = list.findIndex((x) => x.view === state.target);
      send.target(list[(i + 1) % list.length].view);
      return;
    }
    if (e.code === 'Escape' && state.target != null) { send.target(null); return; }
    const digit = /^Digit(\d)$/.exec(e.code);
    if (digit) { const a = barAbilities()[(Number(digit[1]) + 9) % 10]; if (a) send.cast(a[1].id); return; }
    const win: Record<string, WindowName> = { KeyK: 'abilities', KeyI: 'inventory', KeyP: 'team', KeyJ: 'missions', KeyM: 'map', KeyU: 'character' };
    if (win[e.code]) toggle(win[e.code]);
  };
  addEventListener('keydown', keys);

  renderAll();
  const hud: Hud = {
    state, data, send, toggle,
    destroy() { offState(); offRefusals(); clearInterval(timer); removeEventListener('keydown', keys); root.innerHTML = ''; },
  };
  (window as any).mxoHud = hud;
  return hud;
}

const CHANNEL_OF: Record<string, number> = { area: G.CHANNEL.area, say: G.CHANNEL.area, team: G.CHANNEL.team, crew: G.CHANNEL.crew, faction: G.CHANNEL.faction };
const CHANNEL_NAME: Record<number, string> = { [G.CHANNEL.area]: 'area', [G.CHANNEL.team]: 'team', [G.CHANNEL.crew]: 'crew', [G.CHANNEL.faction]: 'faction', [G.CHANNEL.tell]: 'tell' };
