import type { Hud } from './index';
import { h } from './dom';
import { HotbarStore, MAX_BARS, barGrid, shortcutAvailable, type HotbarCell, type Shortcut } from './hotbar-prefs';
import * as I from '../net/items';
import './hotbars.css';

type Drag = { from: HotbarCell } | { value: Shortcut };
const hotbarStorage = () => { try { return localStorage; } catch { return undefined; } };
const button = (label: string, onclick: () => void) => h('button', { type: 'button', onclick, 'data-hud-layout-control': '' }, label);
const field = (label: string, el: HTMLElement) => h('label', {}, label, el);
const size = 38, gap = 4;

export function mountHotbars(hud: Hud) {
  const store = new HotbarStore(hotbarStorage());
  const { core, state } = hud;
  const panels = new Map<number, { shape: string; cells: HTMLButtonElement[]; remove(): void }>();
  const choices = new Map<string, Shortcut>();
  let drag: Drag | undefined;
  let barAt = 0;
  const menu = h('section', { class: 'mxo-hotbar-settings', hidden: true, 'aria-label': 'Hotbar settings', 'data-mxo-keys': 'ui' });
  const launch = button('Hotbars', () => toggle());
  launch.className = 'mxo-hotbar-launch';
  const status = h('output', { 'aria-live': 'polite' });
  const count = number(0, MAX_BARS, (value) => store.setGlobal({ count: value }));
  const rows = number(1, 4, (value) => store.setBar(barAt, { rows: value }));
  const columns = number(1, 10, (value) => store.setBar(barAt, { columns: value }));
  const selection = h('select', { 'data-hud-layout-control': '' });
  selection.onchange = () => { barAt = Number(selection.value); sync(); };
  const source = h('select', { 'data-hud-layout-control': '' });
  const vertical = check((value) => store.setBar(barAt, { vertical: value }));
  const shown = check((value) => store.setBar(barAt, { visible: value }));
  const locked = check((value) => store.setGlobal({ locked: value }));
  const dragSource = button('Drag shortcut', () => { status.textContent = 'Drag this button or click a bar slot to assign the selection.'; });
  dragSource.draggable = true;
  dragSource.ondragstart = (event) => {
    const value = choices.get(source.value);
    if (value) begin(event, { value }); else event.preventDefault();
  };
  dragSource.ondragend = () => { drag = undefined; };
  const geometry = h('div', { class: 'mxo-hotbar-fields' }, field('Bar', selection), field('Rows', rows), field('Columns', columns),
    field('Vertical', vertical), field('Visible', shown));
  menu.append(h('header', {}, h('h2', {}, 'Hotbar settings'), button('Done', () => toggle(false))),
    h('div', { class: 'mxo-hotbar-fields' }, field('Extra bars', count), field('Lock bars', locked)),
    geometry, field('Shortcut', source), dragSource, status);
  menu.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(launch, menu);

  function number(min: number, max: number, update: (value: number) => void) {
    const el = h('input', { type: 'number', min, max, 'data-hud-layout-control': '' });
    el.onchange = () => { if (Number.isInteger(el.valueAsNumber)) update(el.valueAsNumber); sync(); };
    return el;
  }
  function check(update: (value: boolean) => void) {
    const el = h('input', { type: 'checkbox', 'data-hud-layout-control': '' });
    el.onchange = () => update(el.checked);
    return el;
  }
  function toggle(open = menu.hidden) {
    menu.hidden = !open;
    launch.hidden = open;
    if (open) { document.exitPointerLock?.(); count.focus(); sync(); }
    else { drag = undefined; refresh(); launch.focus(); }
  }
  function fill(select: HTMLSelectElement, options: [string, string][]) {
    if (select.options.length === options.length && options.every(([id, label], i) =>
      select.options[i].value === id && select.options[i].label === label)) return;
    const current = select.value;
    select.replaceChildren(...options.map(([id, label]) => h('option', { value: id }, label)));
    if (options.some(([id]) => current === id)) select.value = current;
  }
  function refreshSources() {
    choices.clear();
    for (const ability of state.loaded.values()) choices.set('a' + ability.id, { kind: 'ability', id: ability.id });
    for (const [slot, item] of state.inventory) if (slot >= 1 && slot <= 96)
      choices.set('i' + slot, { kind: 'item', slot, goid: item.goid });
    fill(source, [['', 'Select a shortcut'], ['clear', 'Clear slot'], ...[...choices].map(([key, value]): [string, string] =>
      [key, describe(value) + (value.kind === 'item' ? ` (bag ${value.slot})` : '')])]);
  }
  function describe(s: Shortcut) { return s.kind === 'ability' ? core.named('ability', s.id).name : core.named('item', s.goid).name; }
  function begin(e: DragEvent, payload: Drag) {
    if (store.prefs.locked || !e.dataTransfer) { e.preventDefault(); return; }
    drag = payload;
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData('application/x-mxo-hotbar', 'shortcut');
  }
  const read = ({ bar, slot }: HotbarCell) => store.prefs.bars[bar].slots[slot];
  function use(cell: HotbarCell) {
    if (!menu.hidden && !store.prefs.locked && source.value) {
      if (store.assign(cell, choices.get(source.value) ?? null)) status.textContent = 'Shortcut updated.';
      return;
    }
    const s = read(cell);
    if (!s || !shortcutAvailable(s, state.inventory, state.loaded)) return;
    if (s.kind === 'ability') core.send.cast(s.id);
    else if (core.client.open) {
      const pill = I.PILLS[s.goid];
      core.client.rpc(pill ? I.itemCastRecord(pill.ability, s.slot) : I.pillRecord(s.slot));
    }
  }
  function makeSlot(cell: HotbarCell) {
    const control = h('button', { type: 'button', class: 'mxo-extra-slot', 'data-local-hotbar-slot': '', onclick: () => use(cell) });
    control.ondragstart = (e) => { if (read(cell)) begin(e, { from: cell }); else e.preventDefault(); };
    control.ondragend = () => { drag = undefined; };
    control.ondragover = (e) => { if (drag && !store.prefs.locked) e.preventDefault(); };
    control.ondrop = (e) => {
      if (!drag || store.prefs.locked) return;
      e.preventDefault();
      if ('from' in drag) store.swap(drag.from, cell); else store.assign(cell, drag.value);
      drag = undefined;
    };
    return control;
  }
  function sync() {
    const p = store.prefs;
    if (p.locked) drag = undefined;
    count.value = String(p.count);
    locked.checked = p.locked;
    barAt = Math.max(0, Math.min(barAt, p.count - 1));
    geometry.hidden = p.count === 0;
    geometry.style.display = p.count ? '' : 'none';
    const bar = p.bars[barAt];
    fill(selection, Array.from({ length: p.count }, (_, i): [string, string] => [String(i), `Bar ${i + 1}`]));
    selection.value = String(barAt);
    rows.value = String(bar.rows); columns.value = String(bar.columns);
    vertical.checked = bar.vertical; shown.checked = bar.visible;
    for (const el of [count, rows, columns, vertical, shown, source, dragSource]) el.disabled = p.locked;
    for (const [i, mounted] of panels) if (i >= p.count || !p.bars[i].visible) { mounted.remove(); panels.delete(i); }
    for (let i = 0; i < p.count; i++) {
      const b = p.bars[i];
      if (!b.visible) continue;
      const grid = barGrid(b), shape = `${grid.rows}:${grid.columns}:${grid.flow}`;
      if (panels.get(i)?.shape === shape) continue;
      panels.get(i)?.remove();
      const cells = Array.from({ length: b.rows * b.columns }, (_, slot) => makeSlot({ bar: i, slot }));
      const el = h('div', { class: 'mxo-extra-bar', style: {
        gridTemplateColumns: `repeat(${grid.columns}, ${size}px)`, gridTemplateRows: `repeat(${grid.rows}, ${size}px)`, gridAutoFlow: grid.flow,
      } }, ...cells);
      const width = grid.columns * (size + gap) - gap, height = grid.rows * (size + gap) - gap;
      const remove = hud.addPanel(`local-bar-${i + 1}`, el, { title: `Extra Bar ${i + 1}`,
        rect: { x: Math.max(8, 400 - width / 2), y: 122 + i * 52, w: width + 16, h: height + 32 } });
      panels.set(i, { shape, cells, remove });
    }
    refresh();
  }
  function refresh() {
    if (!menu.hidden) refreshSources();
    for (const [i, mounted] of panels) mounted.cells.forEach((cell, j) => {
      const s = read({ bar: i, slot: j });
      const info = s ? (s.kind === 'ability' ? core.named('ability', s.id) : core.named('item', s.goid)) : undefined;
      const available = !!s && shortcutAvailable(s, state.inventory, state.loaded);
      const configure = !menu.hidden && !store.prefs.locked;
      const label = info?.name ?? `Empty slot ${j + 1}`;
      if (cell.textContent !== (info?.icon ? '' : label)) cell.textContent = info?.icon ? '' : label;
      cell.title = s && !available ? label + ' (unavailable)' : label;
      cell.setAttribute('aria-label', cell.title);
      cell.style.backgroundImage = info?.icon ? `url("${info.icon}")` : '';
      cell.classList.toggle('is-unavailable', !!s && !available);
      cell.draggable = !!s && !store.prefs.locked;
      cell.disabled = !configure && !available && store.prefs.locked;
    });
  }
  const off = store.subscribe(sync), offState = core.onChange(refresh);
  const offView = hud.onViewChange(sync);
  sync();
  return () => {
    off(); offState(); offView();
    for (const panel of panels.values()) panel.remove();
    launch.remove(); menu.remove();
  };
}
