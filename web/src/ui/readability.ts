import { h } from './dom';
import { CHAT_STREAMS } from './prefs';
import { COMBAT_TEXT_KINDS, readabilityPrefs, type CombatTextKind, type ReadabilityPrefs } from './readability-prefs';
import './readability.css';

const combatLabels: Record<CombatTextKind, string> = {
  outgoing: 'Damage dealt', incoming: 'Damage taken', heal: 'Health gained', miss: 'Misses', xp: 'Experience gained',
};

export function mountReadability(root: HTMLElement) {
  const store = readabilityPrefs();
  const menu = h('section', { class: 'mxo-readability', hidden: true, 'data-mxo-keys': 'ui', 'aria-label': 'Readability settings' });
  const launch = h('button', { class: 'mxo-readability-launch', type: 'button', 'data-mxo-keys': 'ui',
    'aria-expanded': 'false', onclick: () => open(true) }, 'Readability');
  const done = h('button', { type: 'button', onclick: () => open(false) }, 'Done');
  const sync: ((p: ReadabilityPrefs) => void)[] = [];
  const check = (label: string, read: (p: ReadabilityPrefs) => boolean, write: (v: boolean) => void) => {
    const input = h('input', { type: 'checkbox', onchange: () => write(input.checked) });
    sync.push((p) => { input.checked = read(p); });
    return h('label', {}, input, label);
  };
  const range = (label: string, min: number, max: number, step: number, unit: string,
    read: (p: ReadabilityPrefs) => number, write: (v: number) => void) => {
    const output = h('output');
    const input = h('input', { type: 'range', min, max, step, oninput: () => write(input.valueAsNumber) });
    sync.push((p) => { input.value = String(read(p)); output.value = input.value + unit; });
    return h('label', { class: 'mxo-readability-range' }, h('span', {}, label, output), input);
  };
  const group = (label: string, ...items: HTMLElement[]) => h('fieldset', {}, h('legend', {}, label), ...items);
  const combat = (patch: Partial<ReadabilityPrefs['combat']>) => store.set({ combat: { ...store.prefs.combat, ...patch } });
  const plates = (patch: Partial<ReadabilityPrefs['plates']>) => store.set({ plates: { ...store.prefs.plates, ...patch } });
  const chat = (patch: Partial<ReadabilityPrefs['chat']>) => store.set({ chat: { ...store.prefs.chat, ...patch } });

  const name = h('input', { placeholder: 'Tab name', 'aria-label': 'New tab name', maxLength: 24, required: true });
  const streams = CHAT_STREAMS.map(({ id, name }) => ({ id, name, input: h('input', { type: 'checkbox' }) }));
  const tabs = h('div', { class: 'mxo-readability-tabs' });
  const status = h('div', { role: 'status' });
  const form = h('form', { onsubmit: (e: SubmitEvent) => {
    e.preventDefault();
    const label = name.value.trim();
    const selected = streams.filter((s) => s.input.checked).map((s) => s.id);
    const saved = store.prefs.chat.tabs;
    if (!label || label.toLowerCase() === 'all' || saved.some((t) => t.name.toLowerCase() === label.toLowerCase())) {
      status.textContent = 'Choose a unique chat tab name.'; return;
    }
    if (!selected.length || saved.length >= 8) {
      status.textContent = selected.length ? 'Remove a tab before adding another (limit 8).' : 'Choose at least one stream.'; return;
    }
    chat({ tabs: [...saved, { name: label, streams: selected }], active: label });
    status.textContent = 'Added ' + label;
    form.reset();
  } }, name, h('div', { class: 'mxo-readability-streams' }, ...streams.map(({ name, input }) => h('label', {}, input, name))),
  h('button', { type: 'submit' }, 'Add chat tab'), status);
  let lastTabs = '';
  sync.push((p) => {
    const key = JSON.stringify(p.chat.tabs);
    if (key === lastTabs) return;
    lastTabs = key;
    tabs.replaceChildren(...p.chat.tabs.map((tab) => h('div', {},
      h('span', {}, tab.name), h('button', { type: 'button', 'aria-label': 'Remove ' + tab.name,
        onclick: () => chat({ tabs: store.prefs.chat.tabs.filter((t) => t.name !== tab.name) }) }, 'Remove'))));
  });

  menu.append(h('header', {}, h('h2', {}, 'Readability'), done),
    group('Text and color',
      range('Text scale', 0.75, 1.6, 0.05, '×', (p) => p.textScale, (textScale) => store.set({ textScale })),
      check('Color-blind-safe palette', (p) => p.safePalette, (safePalette) => store.set({ safePalette })),
      check('Numbers on the health and Inner Strength bars', (p) => p.playerBarText, (playerBarText) => store.set({ playerBarText }))),
    group('Floating combat text',
      check('Show combat text', (p) => p.combat.enabled, (enabled) => combat({ enabled })),
      range('Size', 10, 40, 1, ' px', (p) => p.combat.size, (size) => combat({ size })),
      ...COMBAT_TEXT_KINDS.map((kind) => check(combatLabels[kind], (p) => p.combat.show[kind],
        (show) => combat({ show: { ...store.prefs.combat.show, [kind]: show } })))),
    group('Nameplates',
      range('Draw distance', 5, 120, 1, ' m', (p) => p.plates.distance, (distance) => plates({ distance })),
      check('Health bars', (p) => p.plates.health, (health) => plates({ health })),
      check('Friendly characters', (p) => p.plates.friendly, (friendly) => plates({ friendly })),
      check('Hostile characters', (p) => p.plates.hostile, (hostile) => plates({ hostile })),
      check('NPCs', (p) => p.plates.npc, (npc) => plates({ npc })),
      check('Target of target', (p) => p.plates.targetOfTarget, (targetOfTarget) => plates({ targetOfTarget }))),
    group('Chat',
      check('Timestamps', (p) => p.chat.timestamps, (timestamps) => chat({ timestamps })),
      range('Chat text size', 9, 22, 1, ' px', (p) => p.chat.size, (size) => chat({ size })), tabs, form));
  function open(show: boolean) {
    launch.setAttribute('aria-expanded', String(show));
    launch.hidden = show;
    menu.hidden = !show;
    if (show) { document.exitPointerLock?.(); done.focus(); } else launch.focus();
  }
  menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); open(false); } });
  const apply = (p: ReadabilityPrefs) => {
    root.style.setProperty('--mxo-text-scale', String(p.textScale));
    root.classList.toggle('mxo-large-text', p.textScale !== 1);
    for (const fn of sync) fn(p);
  };
  const off = store.subscribe(apply);
  apply(store.prefs);
  document.body.append(launch, menu);
  return () => {
    off();
    launch.remove(); menu.remove();
    root.classList.remove('mxo-large-text');
    root.style.removeProperty('--mxo-text-scale');
  };
}

/** An active custom tab overrides the view's built-in chat filter without changing the send channel. */
export function chatTools(copyText: () => string) {
  const store = readabilityPrefs();
  const select = h('select', { 'aria-label': 'Custom chat tab', onchange: () => {
    store.set({ chat: { ...store.prefs.chat, active: select.value } });
  } });
  const fallback = h('textarea', { hidden: true, readOnly: true, rows: 4, 'aria-label': 'Chat text' });
  const status = h('span', { role: 'status' });
  const copy = h('button', { type: 'button', onclick: async () => {
    const text = copyText();
    fallback.hidden = true;
    if (!text) { status.textContent = 'No chat to copy'; return; }
    try { await navigator.clipboard.writeText(text); status.textContent = 'Copied'; }
    catch { fallback.value = text; fallback.hidden = false; fallback.select(); status.textContent = 'Copy the selected text'; }
  } }, 'Copy chat');
  const el = h('div', { class: 'mxo-chat-tools', 'data-mxo-keys': 'ui' }, select, copy, status, fallback);
  let names = '';
  function render() {
    const p = store.prefs.chat;
    const key = JSON.stringify(p.tabs.map((t) => t.name));
    if (key !== names) {
      names = key;
      select.replaceChildren(h('option', { value: '' }, 'Standard chat'),
        ...p.tabs.map(({ name }) => h('option', { value: name }, name)));
    }
    select.hidden = p.tabs.length === 0;
    select.value = p.active;
    if (!fallback.hidden) { fallback.hidden = true; status.textContent = ''; }
  }
  return { el, render };
}
