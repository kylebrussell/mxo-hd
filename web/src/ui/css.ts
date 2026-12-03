/**
 * The CSS HUD (Stage 5's own layout): the fallback when the install's .uia layouts or art can't be read, and the view
 * behind ?hud=css. Same panels and data as the .uia view (src/ui/uia/hud.ts); both read only the shared HudCore.
 */
import type { UiaCtx } from './uia/render';
import * as G from '../net/game';
import { ATTRIBUTE_NAMES } from '../net/margin';
import type { Named } from './data';
import { HUD_CSS } from './style';
import { h, bar, pane } from './dom';
import { worldToPage } from './install/atlas';
import { WINDOWS, type HudCore, type WindowName } from './core';
import { hudPrefs, onUiScaleChange } from './prefs';
import { anchorPoint, designPoint, snapForPoint } from './layout-geometry';
import type { LayoutFrame } from './layout-editor';
import { chatTools } from './readability';
import { trimChatList } from './chat-cap';
import { activeChatTab, chatStream, chatTimestamp, readabilityPrefs } from './readability-prefs';

/** Placement and look of an extra HUD panel (combat log, buff bar ...) added by another module. */
export interface PanelOptions {
  /** Design-space rect at 800×600, like the .uia layouts' own rects. */
  rect: { x: number; y: number; w: number; h: number };
  /** Title shown in the panel's frame; omit for a frameless panel. */
  title?: string;
  /** Draw the client's window frame behind the panel (uia view) / the pane style (css view). Default: true when titled. */
  frame?: boolean;
  /**
   * [s8social] A selector for the panel's own drag handles (e.g. '.uia-move', the Move bars of a .uia layout the
   * panel renders): the uia view drags and saves the panel by them, as it does its own windows.
   */
  grip?: string;
}

/**
 * The client's look for other modules' components (uia view only): colormap.xml colours, the client's buttons and
 * texture sprites, so new panels match the rest of the HUD.
 */
export interface HudSkin {
  /** CSS colour of a colormap.xml name (e.g. 'Text_Chat_System_Combat_Dmg_Self'), or the fallback. */
  color(name: string, fallback?: string): string;
  /** A button drawn with the client's button art. */
  button(label: string, onclick: () => void, w?: number, h?: number): HTMLElement;
  /** A texture sprite from the install as a CSS background on `el` (rid, source rect in texels, drawn at w × h). */
  sprite(el: HTMLElement, rid: number, src: { x: number; y: number; w: number; h: number }, w: number, h: number): boolean;
  /** The client's FranklinGothic size classes (px) and a CSS font family for them. */
  font: { tiny: number; small: number; medium: number; large: number; family: string };
  /**
   * Writes `text` into `el` in the client's bitmap font (.ffa), crisp at the HUD scale, or as plain text when the
   * fonts are off. `wrap`: wrap to el's parent width (a block); otherwise an inline box sized to the text.
   * Inline markup {c:RRGGBB}…{/c} and {b}…{/b} is honoured.
   */
  text?(el: HTMLElement, text: string, o?: { color?: string; size?: 'tiny' | 'small' | 'medium' | 'large'; wrap?: boolean; shadow?: boolean }): void;
  /** [s8social] The view's .uia context (art, fonts, strings, colours), for panels that render other .uia layouts. */
  ctx?: UiaCtx;
}

export interface HudView {
  readonly kind: 'css' | 'uia';
  toggle(win: WindowName, open?: boolean): void;
  focusChat(): void;
  /** [parity] PARITY-GAPS #22: Reply Chat and Send Tell To Selected open the "Tell %s>" prompt (stock HUD only). */
  replyChat?(): void;
  tellSelected?(): void;
  layoutFrames?(): LayoutFrame[];
  /** Adds (or replaces) another module's panel; `el` is moved into the HUD. */
  addPanel(id: string, el: HTMLElement, opts: PanelOptions): void;
  removePanel(id: string): void;
  readonly skin?: HudSkin;
  destroy(): void;
}

let styleInjected = false;

export function mountCssHud(root: HTMLElement, core: HudCore): HudView {
  if (!styleInjected) { document.head.append(h('style', {}, HUD_CSS)); styleInjected = true; }
  root.innerHTML = '';
  root.classList.add('mxo-hud');
  const { state, data, send, named, clientString, nearby, barAbilities, game } = core;
  const prefs = hudPrefs();
  const frames = new Map<string, LayoutFrame>();
  const layouts = new Map<string, () => void>();
  const openFrames = new Map<string, (open: boolean) => void>();

  function register(id: string, label: string, el: HTMLElement, open = true) {
    let preview = false;
    const home = { top: el.style.top, left: el.style.left, right: el.style.right, bottom: el.style.bottom, transform: el.style.transform };
    const viewport = () => ({ w: root.clientWidth, h: root.clientHeight, ratio: root.getBoundingClientRect().width / (root.clientWidth || 1) || 1 });
    function present() {
      const p = prefs.prefs.frames[id];
      el.classList.toggle('hud-frame-hidden', !preview && (!open || !!p?.hidden));
      el.style.opacity = String(preview && p?.hidden ? .65 : p?.opacity ?? 1);
    }
    function place(x: number, y: number) {
      const { w, h } = viewport(), k = prefs.prefs.frames[id]?.scale ?? 1;
      Object.assign(el.style, { left: Math.max(24 - el.offsetWidth * k, Math.min(x, w - 24)) + 'px',
        top: Math.max(0, Math.min(y, h - 16)) + 'px', right: 'auto', bottom: 'auto', transform: 'none' });
    }
    function size(w: number, h: number) {
      el.style.width = Math.max(200, Math.min(900, w)) + 'px';
      el.style.height = Math.max(150, Math.min(700, h)) + 'px';
    }
    function apply() {
      const p = prefs.prefs.frames[id], pos = prefs.prefs.windows[id], v = viewport();
      el.style.transformOrigin = 'top left';
      el.style.scale = p?.scale ? String(p.scale) : '';
      if (id === 'chat') {
        const s = prefs.prefs.chatSize;
        if (s) size(s.w, s.h);
        else { el.style.width = ''; el.style.height = ''; }
      }
      present();
      if (pos) {
        const at = anchorPoint(pos.snap, pos.x, pos.y, v.w, v.h);
        place(at.x, at.y);
      } else Object.assign(el.style, home);
    }
    frames.set(id, {
      id, label, el,
      visible: () => open && !prefs.prefs.frames[id]?.hidden && getComputedStyle(el).display !== 'none',
      preview(value) {
        preview = value; el.dataset.layoutPreview = String(value); apply();
        if (value) windows.get(id as WindowName)?.render();
      },
      move(x, y, commit) {
        const v = viewport(), r = root.getBoundingClientRect();
        const left = (x - r.left) / v.ratio, top = (y - r.top) / v.ratio;
        place(left, top);
        if (commit) {
          const scale = prefs.prefs.frames[id]?.scale ?? 1;
          const snap = snapForPoint(left + el.offsetWidth * scale / 2, top + el.offsetHeight * scale / 2, v.w, v.h);
          prefs.setWindow(id, { snap, ...designPoint(snap, parseFloat(el.style.left), parseFloat(el.style.top), v.w, v.h) });
        }
      },
      resize: id === 'chat' ? {
        size: () => ({ w: el.offsetWidth, h: el.offsetHeight }),
        apply(w, h, commit) {
          size(w, h);
          if (commit) prefs.set({ chatSize: { w: el.offsetWidth, h: el.offsetHeight } });
        },
      } : undefined,
    });
    layouts.set(id, apply);
    openFrames.set(id, (value) => { open = value; apply(); });
    apply();
  }

  // ---------------------------------------------------------------- panes
  const vitals = pane('vitals', 'Player');
  const target = pane('target', 'Target');
  const chat = buildChat();
  const abar = h('div', { class: 'pane abar' });
  const castbar = h('div', { class: 'castbar' });
  const toolbar = h('div', { class: 'pane toolbar' });
  root.append(vitals.el, target.el, chat.el, abar, castbar, toolbar);
  register('player', 'Self vitals', vitals.el);
  register('target', 'Target', target.el);
  register('chat', 'Chat', chat.el);
  register('toolbar', 'Hotbar', abar);
  register('casting', 'Casting', castbar);
  register('tabs', 'Window buttons', toolbar);

  const windows = new Map<WindowName, ReturnType<typeof pane> & { render: () => void }>();
  const renders: Record<WindowName, () => void> = {
    abilities: () => renderAbilities(), inventory: () => renderInventory(), team: () => renderTeam(),
    missions: () => renderMissions(), map: () => renderMap(), character: () => renderCharacter(),
  };
  WINDOWS.forEach(([name, title, key], i) => {
    const render = renders[name];
    const p = pane('win ' + name, `${title} (${key})`, () => toggle(name, false));
    p.el.style.right = 120 + i * 18 + 'px'; p.el.style.top = 150 + i * 22 + 'px';
    windows.set(name, { ...p, render });
    root.append(p.el);
    register(name, title, p.el, false);
    toolbar.append(h('button', { title: `${title} (${key})`, onclick: () => toggle(name) }, title));
  });

  function toggle(name: WindowName, open?: boolean) {
    const w = windows.get(name)!;
    const show = open ?? w.el.dataset.open !== 'true';
    w.el.dataset.open = String(show);
    openFrames.get(name)?.(show);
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
    const reading = readabilityPrefs();
    const tools = chatTools(() => [...lines.children].map((el) => el.textContent ?? '').join('\n'));
    p.body.replaceWith(h('div', { style: { display: 'contents' } }, tabs, tools.el, lines, form));
    for (const t of ['all', 'area', 'team', 'crew', 'tell', 'system'] as Tab[]) {
      tabs.append(h('button', { class: t === tab ? 'on' : '', onclick: (e: Event) => { tab = t; for (const b of tabs.children) b.classList.remove('on'); (e.target as HTMLElement).classList.add('on'); lines.innerHTML = ''; shown = 0; render(); } }, t));
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = input.value;
      input.value = '';
      core.submitChat(text, chanSel.value);
      input.blur();
    });
    const match = (c: string) => {
      const custom = activeChatTab(reading.prefs.chat);
      if (custom) return custom.streams.includes(chatStream(c));
      return tab === 'all' || (tab === 'system' ? ['system', 'broadcast', 'modal', 'self', 'ability', 'combat', 'combat_hit', 'combat_got', 'combat_miss', 'important', 'loot'].includes(c) : c === tab);
    };
    function render() {
      if (shown < state.chat.first) shown = state.chat.first;
      for (; shown < state.chat.length; shown++) {
        const { line, at } = state.chat.at(shown)!;
        if (!match(line.channel)) continue;
        const time = chatTimestamp(at, reading.prefs.chat.timestamps);
        const text = line.stringId ? clientString(line.stringId, line.text) : line.text;
        const who = G.chatPrefix(line); // [s8social] emotes: "Name text"
        lines.append(h('div', { class: `ch-${line.channel}` }, time ? h('span', { class: 'muted' }, time) : null, who + text));
      }
      trimChatList(lines);
      lines.scrollTop = lines.scrollHeight;
    }
    let lastChat: typeof reading.prefs.chat | undefined;
    const apply = () => {
      const p = reading.prefs;
      lines.style.fontSize = p.chat.size * p.textScale + 'px';
      const changed = !lastChat || JSON.stringify(lastChat) !== JSON.stringify(p.chat);
      if (!changed) return;
      lastChat = p.chat;
      tools.render();
      tabs.hidden = !!p.chat.active;
      lines.replaceChildren(); shown = 0; render();
    };
    const off = reading.subscribe(apply);
    apply();
    return { el: p.el, render, input, off };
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

  function renderTarget() {
    const b = target.body;
    b.innerHTML = '';
    const en = state.target != null ? state.entities.get(state.target) : undefined;
    const f = game.position();
    if (en) {
      const d = f && en.pos ? Math.hypot(en.pos[0] - f[0], en.pos[2] - f[2]) / 100 : null;
      const opponent = readabilityPrefs().prefs.plates.targetOfTarget ? game.opponent?.(en.view) : undefined;
      const opponentName = opponent === state.self.view ? 'You' : opponent == null ? undefined : state.entities.get(opponent)?.name;
      b.append(
        h('div', { class: 'name' }, h('span', { class: 'kind-' + en.kind }, en.name), h('span', { class: 'muted' }, en.level != null ? `Level ${en.level}` : en.kind)),
        en.maxHealth ? bar('hp', en.health ?? 0, en.maxHealth, `Health ${en.health} / ${en.maxHealth}${en.isDead ? ' (dead)' : ''}`) : h('div', { class: 'muted' }, 'no health'),
        h('div', { class: 'muted' }, `${en.kind} · view ${en.view} · goid ${en.goid}${d != null ? ` · ${d.toFixed(1)} m` : ''}`),
        opponentName ? h('div', { class: 'mxo-target-of-target' }, 'Targeting ' + opponentName) : h('span', { hidden: true }),
      );
    } else if (state.staticTarget) b.append(h('div', { class: 'name' }, h('span', { class: 'kind-npc' }, state.staticTarget.name), h('span', { class: 'muted' }, 'vendor · E to use'))); // [s8social]
    else b.append(h('div', { class: 'muted' }, 'No target. Click a name below, or Tab.'));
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
    if (c && c.interruptedAt === undefined && now - c.at < c.seconds * 1000) castbar.append(bar('cast', now - c.at, c.seconds * 1000, `${named('ability', c.id).name} ${((c.seconds * 1000 - (now - c.at)) / 1000).toFixed(1)} s`));
  }

  function renderAbilities() {
    const w = windows.get('abilities')!;
    if (w.el.dataset.open !== 'true' && w.el.dataset.layoutPreview !== 'true') return;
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
    if (w.el.dataset.open !== 'true' && w.el.dataset.layoutPreview !== 'true') return;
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
    if (w.el.dataset.open !== 'true' && w.el.dataset.layoutPreview !== 'true') return;
    const b = w.body;
    b.innerHTML = '';
    b.append(h('div', { class: 'section' }, 'Team'));
    if (state.team) {
      b.append(h('div', {}, `${state.team.name || 'Team'} (id ${state.team.teamId})`));
      for (const [id, handle] of state.team.members) b.append(h('div', {}, `${id === state.team.leader ? '★ ' : '· '}${handle}`));
      b.append(h('button', { onclick: () => { send.leaveTeam(); } }, 'Leave team'));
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
    if (w.el.dataset.open !== 'true' && w.el.dataset.layoutPreview !== 'true') return;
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
    if (w.el.dataset.open !== 'true' && w.el.dataset.layoutPreview !== 'true') return;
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
    if (w.el.dataset.open !== 'true' && w.el.dataset.layoutPreview !== 'true') return;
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

  function renderAll() {
    data.ensure();
    renderVitals(); renderTarget(); renderBar(); chat.render();
    for (const w of windows.values()) w.render();
  }
  const off = core.onChange(renderAll);
  const timer = setInterval(() => { renderTarget(); renderBar(); if (windows.get('map')!.el.dataset.open === 'true') renderMap(); }, 250);
  renderAll();
  const extra = new Map<string, HTMLElement>();
  const updateLayouts = () => { for (const apply of layouts.values()) apply(); };
  const offLayout = prefs.subscribe(updateLayouts), offScale = onUiScaleChange(updateLayouts);
  return {
    kind: 'css',
    toggle,
    layoutFrames: () => [...frames.values()],
    focusChat() { chat.input.focus(); },
    addPanel(id, el, opts) {
      extra.get(id)?.remove();
      const framed = opts.frame ?? !!opts.title;
      const p = framed ? pane('ext', opts.title ?? id) : { el: h('div', { class: 'ext' }), body: null as HTMLElement | null };
      Object.assign(p.el.style, { left: opts.rect.x + 'px', top: opts.rect.y + 'px', width: opts.rect.w + 'px', position: 'absolute', pointerEvents: 'auto' });
      (p.body ?? p.el).append(el);
      root.append(p.el);
      extra.set(id, p.el);
      register('panel-' + id, opts.title ?? id, p.el);
    },
    removePanel(id) {
      extra.get(id)?.remove(); extra.delete(id);
      const key = 'panel-' + id;
      frames.delete(key); layouts.delete(key); openFrames.delete(key);
    },
    destroy() { chat.off(); off(); offLayout(); offScale(); clearInterval(timer); for (const e of extra.values()) e.remove(); root.innerHTML = ''; root.classList.remove('mxo-hud'); },
  };
}
