import { h } from './dom';
import { hudPrefs } from './prefs';
import { snapFrame, type FrameRect } from './layout-geometry';
import './layout-editor.css';

export interface LayoutFrame {
  id: string;
  label: string;
  el: HTMLElement;
  visible(): boolean;
  preview(open: boolean): void;
  move(x: number, y: number, commit: boolean): void;
  resize?: { size(): { w: number; h: number }; apply(w: number, h: number, commit: boolean): void };
}

const bounds = (el: HTMLElement): FrameRect => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};
const button = (label: string, act: () => void) =>
  h('button', { type: 'button', onclick: act, 'data-hud-layout-control': '' }, label) as HTMLButtonElement;
const select = () => h('select', { 'data-hud-layout-control': '' }) as HTMLSelectElement;
const field = (name: string, control: HTMLElement) => h('label', { class: 'hud-layout-field' }, name, control);
const row = (...kids: HTMLElement[]) => h('div', { class: 'hud-layout-row' }, ...kids);

/** A shared editor over the frames exposed by either HUD view. Coordinates are viewport CSS pixels. */
export function mountLayoutEditor(getFrames: () => LayoutFrame[]) {
  const prefs = hudPrefs();
  const shield = h('div', { class: 'hud-layout-shield', hidden: true });
  const panel = h('section', { class: 'hud-layout-editor', 'data-hud-layout-editor': '', hidden: true, 'aria-label': 'HUD layout editor' });
  const launch = button('HUD Layout', () => toggle());
  launch.className = 'hud-layout-launch';
  launch.setAttribute('aria-expanded', 'false');
  const choices = select(), profiles = select();
  const name = h('input', { maxLength: 40, 'data-hud-layout-control': '' }) as HTMLInputElement;
  const json = h('textarea', { rows: 4, 'aria-label': 'Layout JSON', 'data-hud-layout-control': '' }) as HTMLTextAreaElement;
  const status = h('output', { 'aria-live': 'polite' });
  const guideX = h('div', { class: 'hud-layout-guide v', hidden: true });
  const guideY = h('div', { class: 'hud-layout-guide h', hidden: true });
  const outlines = new Map<string, { frame: LayoutFrame; el: HTMLElement }>();
  let selected = 'chat';
  let previewed: LayoutFrame | undefined;
  let raf = 0;
  let cancelGesture: (() => void) | undefined;
  const frame = () => getFrames().find((f) => f.id === selected);
  const details = h('details', {}, h('summary', { 'data-hud-layout-control': '' }, 'Layout JSON'), json);

  function toggle(open = panel.hidden) {
    if (open === !panel.hidden) return;
    panel.hidden = shield.hidden = !open;
    document.body.classList.toggle('hud-layout-open', open);
    launch.hidden = open;
    launch.setAttribute('aria-expanded', String(open));
    if (open) {
      document.exitPointerLock?.();
      updateControls(); draw();
      done.focus();
    } else {
      cancelGesture?.();
      cancelAnimationFrame(raf);
      previewed?.preview(false); previewed = undefined;
      for (const o of outlines.values()) o.el.hidden = true;
      launch.focus();
    }
  }
  function pick(id: string) {
    selected = id;
    updateControls();
  }
  function nudge(x: number, y: number) {
    const f = frame();
    if (!f) return;
    const r = bounds(f.el);
    f.move(r.x + x, r.y + y, true);
  }
  function sizeBy(w: number, height: number) {
    const handle = frame()?.resize;
    if (!handle) return;
    const size = handle.size();
    handle.apply(size.w + w, size.h + height, true);
  }
  function adjust(key: 'scale' | 'opacity', by: number) {
    const value = prefs.prefs.frames[selected]?.[key] ?? 1;
    prefs.setFrame(selected, { [key]: Math.round((value + by) * 100) / 100 });
  }
  function option(label: string, change: (checked: boolean) => void) {
    const checkbox = h('input', { type: 'checkbox', 'data-hud-layout-control': '' }) as HTMLInputElement;
    checkbox.onchange = () => change(checkbox.checked);
    return { checkbox, label: h('label', {}, checkbox, label) };
  }
  const hide = option('Hide frame', (hidden) => prefs.setFrame(selected, { hidden }));
  const grid = option('Grid snap', (snapGrid) => prefs.set({ snapGrid }));
  const edges = option('Edge snap', (snapEdges) => prefs.set({ snapEdges }));
  const done = button('Done', () => toggle(false));
  const controls = button('Collapse', () => {
    const collapsed = panel.classList.toggle('is-collapsed');
    controls.textContent = collapsed ? 'Expand' : 'Collapse';
    controls.setAttribute('aria-expanded', String(!collapsed));
  });
  controls.setAttribute('aria-expanded', 'true');
  const scaleValue = h('span');
  const opacityValue = h('span');
  const moves = row(
    button('←', () => nudge(-8, 0)), button('↑', () => nudge(0, -8)),
    button('↓', () => nudge(0, 8)), button('→', () => nudge(8, 0)));
  ['Move left', 'Move up', 'Move down', 'Move right'].forEach((label, i) => moves.children[i].setAttribute('aria-label', label));
  const sizes = row(button('Width −', () => sizeBy(-12, 0)), button('Width +', () => sizeBy(12, 0)),
    button('Height −', () => sizeBy(0, -12)), button('Height +', () => sizeBy(0, 12)));
  const resetFrame = button('Reset frame', () => prefs.resetFrame(selected));
  function adjustment(label: string, value: HTMLElement, key: 'scale' | 'opacity', step: number) {
    const down = button('−', () => adjust(key, -step)), up = button('+', () => adjust(key, step));
    down.setAttribute('aria-label', 'Decrease ' + label.toLowerCase());
    up.setAttribute('aria-label', 'Increase ' + label.toLowerCase());
    return row(h('span', {}, label, ' ', value), down, up);
  }
  function operation(action: () => string | undefined, message: string) {
    try {
      const next = action();
      updateControls();
      if (next) profiles.value = next;
      status.textContent = message;
    } catch (error) { status.textContent = (error as Error).message; }
  }
  choices.onchange = () => pick(choices.value);
  profiles.onchange = () => { name.value = profiles.value; };
  function step(control: HTMLSelectElement, delta: number) {
    if (!control.options.length) return;
    control.selectedIndex = Math.max(0, Math.min(control.options.length - 1, control.selectedIndex + delta));
    control.dispatchEvent(new Event('change'));
  }
  function picker(label: string, control: HTMLSelectElement) {
    const back = button('‹', () => step(control, -1));
    const next = button('›', () => step(control, 1));
    back.setAttribute('aria-label', 'Previous ' + label.toLowerCase());
    next.setAttribute('aria-label', 'Next ' + label.toLowerCase());
    return row(back, field(label, control), next);
  }
  details.append(row(button('Export JSON', () => operation(() => {
    json.value = prefs.exportLayout(profiles.value);
    const url = URL.createObjectURL(new Blob([json.value], { type: 'application/json' }));
    h('a', { href: url, download: 'hud-layout.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    return undefined;
  }, 'Layout exported.')), button('Import JSON', () => operation(() => prefs.importLayout(json.value), 'Layout imported.'))));
  const file = h('input', { type: 'file', accept: '.json,application/json', 'data-hud-layout-control': '' });
  file.onchange = async () => {
    const selectedFile = file.files?.[0];
    file.value = '';
    if (!selectedFile) return;
    try {
      if (selectedFile.size > 128_000) throw new Error('Layout file is too large.');
      json.value = await selectedFile.text();
      operation(() => prefs.importLayout(json.value), 'Layout imported.');
    } catch (error) { status.textContent = (error as Error).message; }
  };
  details.append(field('Import file', file));
  panel.append(
    h('header', {}, h('h2', {}, 'HUD Edit Mode'), row(controls, done)),
    h('section', {}, picker('Frame', choices), moves, sizes,
      adjustment('Scale', scaleValue, 'scale', .1), adjustment('Opacity', opacityValue, 'opacity', .1),
      row(hide.label, resetFrame), row(grid.label, edges.label)),
    h('section', {}, h('h3', {}, 'Layout profiles'), picker('Saved layout', profiles), field('Layout name', name),
      row(button('Save', () => operation(() => prefs.saveLayout(name.value), 'Layout saved.')),
        button('Load', () => operation(() => { prefs.loadLayout(profiles.value); return undefined; }, 'Layout loaded.')),
        button('Rename', () => operation(() => prefs.renameLayout(profiles.value, name.value), 'Layout renamed.')),
        button('Duplicate', () => operation(() => prefs.duplicateLayout(profiles.value, name.value), 'Layout duplicated.')),
        button('Delete', () => operation(() => { prefs.deleteLayout(profiles.value); return undefined; }, 'Layout deleted.'))),
      details),
    button('Reset to client layout', () => { prefs.resetWindows(); status.textContent = 'Client layout restored.'; }), status);
  document.body.append(shield, guideX, guideY, launch, panel);

  function fill(target: HTMLSelectElement, options: [string, string][], value: string) {
    if (target.options.length !== options.length || options.some(([id, title], i) =>
      target.options[i].value !== id || target.options[i].text !== title)) {
      target.replaceChildren(...options.map(([id, title]) => h('option', { value: id }, title)));
    }
    target.value = value;
  }
  function updateControls() {
    if (panel.hidden) return;
    const frames = getFrames();
    if (!frames.some((f) => f.id === selected)) selected = frames[0]?.id ?? '';
    const current = frames.find((f) => f.id === selected);
    if (previewed !== current) {
      previewed?.preview(false);
      document.body.classList.remove('hud-layout-open');
      current?.preview(true);
      previewed = current;
    }
    fill(choices, frames.map((f) => [f.id, f.label]), selected);
    fill(profiles, [['', 'Choose a layout'], ...prefs.prefs.profiles.map((p): [string, string] => [p.name, p.name])], profiles.value);
    const p = prefs.prefs.frames[selected];
    scaleValue.textContent = Math.round((p?.scale ?? 1) * 100) + '%';
    opacityValue.textContent = Math.round((p?.opacity ?? 1) * 100) + '%';
    hide.checkbox.checked = !!p?.hidden;
    grid.checkbox.checked = prefs.prefs.snapGrid;
    shield.classList.toggle('shows-grid', prefs.prefs.snapGrid);
    edges.checkbox.checked = prefs.prefs.snapEdges;
    sizes.hidden = !current?.resize;
    sizes.style.display = current?.resize ? '' : 'none';
  }

  function gesture(e: PointerEvent, f: LayoutFrame, resize: boolean) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.stopPropagation(); e.preventDefault();
    cancelGesture?.();
    pick(f.id);
    const grip = e.currentTarget as HTMLElement;
    grip.setPointerCapture(e.pointerId);
    const start = bounds(f.el), initial = f.resize?.size();
    let last = start, moved = false;
    const ratio = start.w / (initial?.w ?? start.w) || 1;
    const peers = getFrames().filter((other) => other !== f && other.visible()).map((other) => bounds(other.el));
    const move = (m: PointerEvent) => {
      const dx = m.clientX - e.clientX, dy = m.clientY - e.clientY;
      if (!moved && Math.hypot(dx, dy) < 2) return;
      moved = true;
      if (resize && initial) {
        last = { ...start, w: initial.w + dx / ratio, h: initial.h + dy / ratio };
        f.resize!.apply(last.w, last.h, false);
        return;
      }
      const snapped = snapFrame({ ...start, x: start.x + dx, y: start.y + dy }, peers, prefs.prefs.snapGrid, prefs.prefs.snapEdges);
      last = { ...start, x: snapped.x, y: snapped.y };
      guideX.hidden = snapped.guideX === undefined; guideX.style.left = snapped.guideX + 'px';
      guideY.hidden = snapped.guideY === undefined; guideY.style.top = snapped.guideY + 'px';
      f.move(last.x, last.y, false);
    };
    const finish = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('lostpointercapture', finish);
      if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
      guideX.hidden = guideY.hidden = true;
      cancelGesture = undefined;
      if (!moved) return;
      if (resize) f.resize?.apply(last.w, last.h, true); else f.move(last.x, last.y, true);
    };
    cancelGesture = finish;
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', finish);
  }
  function draw() {
    const frames = getFrames();
    const live = new Set(frames);
    for (const [id, o] of outlines) if (!live.has(o.frame)) { o.el.remove(); outlines.delete(id); }
    if (previewed !== frame() || frames.length !== choices.options.length) updateControls();
    for (const f of frames) {
      let outline = outlines.get(f.id)?.el;
      if (!outline) {
        const grip = button(f.label, () => pick(f.id));
        grip.className = 'hud-layout-grip';
        grip.onpointerdown = (e) => gesture(e, f, false);
        outline = h('div', { class: 'hud-layout-outline', 'data-hud-layout-editor': '' }, grip);
        if (f.resize) {
          const handle = button('↘', () => pick(f.id));
          handle.className = 'hud-layout-resize';
          handle.setAttribute('aria-label', 'Resize ' + f.label);
          handle.onpointerdown = (e) => gesture(e, f, true);
          outline.append(handle);
        }
        document.body.append(outline);
        outlines.set(f.id, { el: outline, frame: f });
      }
      outline.hidden = !f.visible() && f !== previewed;
      if (outline.hidden) continue;
      outline.classList.toggle('is-selected', f.id === selected);
      const r = bounds(f.el);
      Object.assign(outline.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
    }
    raf = requestAnimationFrame(draw);
  }
  const off = prefs.subscribe(updateControls);
  const key = (e: KeyboardEvent) => { if (e.code === 'Escape' && !panel.hidden) { e.stopPropagation(); toggle(false); } };
  addEventListener('keydown', key, true);
  return {
    toggle,
    get active() { return !panel.hidden; },
    destroy() {
      cancelGesture?.(); cancelAnimationFrame(raf); off(); removeEventListener('keydown', key, true);
      for (const o of outlines.values()) o.el.remove();
      previewed?.preview(false);
      shield.remove(); guideX.remove(); guideY.remove(); launch.remove(); panel.remove();
    },
  };
}
