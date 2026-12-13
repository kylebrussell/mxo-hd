/**
 * Stage 7 input and platform (docs/INPUT.md): the action catalogue and presets, the binding store (save, conflicts,
 * reset), the InputManager on synthetic key events and a scripted gamepad, gamepad shaping, focus-ring navigation,
 * the webkitdirectory install, mobile defaults and the WebGPU message. No DOM: events are plain Events on an
 * EventTarget, the gamepad is the VirtualGamepad's snapshot.
 */
import { describe, expect, it } from 'vitest';
import { ACTIONS, ACTION_BY_ID, PAD_DEFAULTS, PRESETS } from '../src/input/actions';
import { BindingStore, DEFAULT_INPUT_SETTINGS, INPUT_STORAGE_KEY, bareName, displayName, keyName, sanitizeSettings } from '../src/input/bindings';
import { InputManager } from '../src/input/manager';
import { VirtualGamepad } from '../src/input/gamepad-shim';
import { padEdges, padLook, padMove, readPad, shapeStick } from '../src/input/gamepad';
import { pickNext } from '../src/input/focus-ring';
import { FileListFS } from '../src/platform/filelist-fs';
import { applyMobileDefaults, smallScreenUiScale } from '../src/platform/device';
import { checkWebGPU, webgpuMessage } from '../src/platform/fallback';
import { CINEMATIC_STILLS } from '../src/platform/splash';
import { SettingsStore, STORAGE_KEY } from '../src/render/settings';
import { HUD_KEYS } from '../src/input/hud-actions';

class MemStorage { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); } }

const key = (t: EventTarget, type: 'keydown' | 'keyup', code: string, o: { shift?: boolean; repeat?: boolean } = {}) => {
  const e = Object.assign(new Event(type, { cancelable: true }), { code, key: code, shiftKey: !!o.shift, ctrlKey: false, altKey: false, metaKey: false, repeat: !!o.repeat });
  t.dispatchEvent(e);
  return e;
};

function rig(storage = new MemStorage()) {
  const target = new EventTarget() as unknown as Window;
  const doc = new EventTarget() as EventTarget & { hidden: boolean; pointerLockElement: EventTarget | null };
  doc.hidden = false;
  doc.pointerLockElement = null;
  (target as unknown as { document: typeof doc }).document = doc;
  const canvas = new EventTarget() as unknown as HTMLElement;
  const store = new BindingStore(storage);
  const pad = new VirtualGamepad();
  const input = new InputManager(store, { target, canvas, gamepads: () => [pad.snapshot()] });
  const fired: string[] = [];
  for (const a of ACTIONS) input.register(a.id, { down: () => fired.push(a.id), up: () => fired.push('-' + a.id) });
  return { target, doc, canvas, store, pad, input, fired, storage };
}

describe('action catalogue and presets', () => {
  it('has unique ids, original numbers where the original has the action, and every preset entry names an action', () => {
    expect(new Set(ACTIONS.map((a) => a.id)).size).toBe(ACTIONS.length);
    expect(ACTION_BY_ID.get('move.forward')!.orig).toBe(10);
    expect(ACTION_BY_ID.get('hotbar.slot1')!.orig).toBe(60);
    expect(ACTION_BY_ID.get('hotbar.slot10')!.orig).toBe(69);
    expect(ACTION_BY_ID.get('combat.engage')!.orig).toBe(228);
    for (const p of Object.values(PRESETS)) for (const id of Object.keys(p)) expect(ACTION_BY_ID.has(id), id).toBe(true);
    for (const id of Object.keys(PAD_DEFAULTS)) expect(ACTION_BY_ID.has(id), id).toBe(true);
  });

  it('the FPS preset is the web client\'s pre-Stage-7 keys (behaviour unchanged)', () => {
    const f = PRESETS.fps;
    // play.ts: WASD, Shift run, F fly, Space/C up/down in fly, V third person, E use
    expect([f['move.forward'][0], f['move.back'][0], f['move.left'][0], f['move.right'][0]]).toEqual(['KeyW', 'KeyS', 'KeyA', 'KeyD']);
    expect(f['move.run']).toEqual(['ShiftLeft', 'ShiftRight']);
    expect([f['fly.toggle'][0], f['fly.up'][0], f['fly.down'][0], f['camera.mode'][0], f['use'][0]]).toEqual(['KeyF', 'Space', 'KeyC', 'KeyV', 'KeyE']);
    // combat: G engage, T tactic, Q withdraw, R fire, X stand down; click to target
    expect([f['combat.engage'][0], f['combat.tactic'][0], f['combat.withdraw'][0], f['combat.fire'][0], f['combat.standDown'][0], f['target.select'][0]])
      .toEqual(['KeyG', 'KeyT', 'KeyQ', 'KeyR', 'KeyX', 'Mouse0']);
    // the HUD: Enter chat, Tab target, Esc clear, 1-0, K I P J M U O; F10 graphics
    for (const [action, code] of Object.entries(HUD_KEYS)) expect(f[action][0], action).toBe(code);
    expect(f['target.clear'][0]).toBe('Escape');
    expect(f['ui.graphics'][0]).toBe('F10');
  });

  it('the MxO Default preset turns on A/D and strafes on Q/E, with the web keys moved off them', () => {
    const c = PRESETS.classic;
    expect([c['turn.left'][0], c['turn.right'][0], c['move.left'][0], c['move.right'][0]]).toEqual(['KeyA', 'KeyD', 'KeyQ', 'KeyE']);
    expect(c['use'][0]).toBe('DblMouse0');
    // no keyboard binding is shared by two actions of the same context in either preset
    for (const [name, p] of Object.entries(PRESETS)) {
      const seen = new Map<string, string>();
      for (const [id, pair] of Object.entries(p)) for (const b of pair) {
        if (!b) continue;
        const k = `${ACTION_BY_ID.get(id)!.context ?? ''}:${b}`;
        expect(seen.get(k), `${name}: ${b} on ${id} and ${seen.get(k)}`).toBeUndefined();
        seen.set(k, id);
      }
    }
  });
});

describe('binding names', () => {
  it('names keys with modifiers, but not a modifier by itself', () => {
    expect(keyName({ code: 'Tab', shiftKey: true })).toBe('Shift+Tab');
    expect(keyName({ code: 'ShiftLeft', shiftKey: true })).toBe('ShiftLeft');
    expect(keyName({ code: 'KeyW', ctrlKey: true, altKey: true })).toBe('Ctrl+Alt+KeyW');
    expect(bareName('Shift+Tab')).toBe('Tab');
    expect(bareName('Pad:RT+A')).toBe('Pad:RT+A');
  });
  it('displays as the original client does', () => {
    expect(displayName('Mouse0')).toBe('Mouse1');
    expect(displayName('DblMouse0')).toBe('Double Mouse1');
    expect(displayName('ShiftLeft')).toBe('SHIFT');
    expect(displayName('PageUp')).toBe('PgUp');
    expect(displayName('KeyW')).toBe('W');
    expect(displayName('Digit0')).toBe('0');
    expect(displayName('Shift+Tab')).toBe('SHIFT + Tab');
    expect(displayName('Pad:RT+A')).toBe('RT + A');
    expect(displayName(null)).toBe('');
  });
});

describe('BindingStore', () => {
  it('saves only differences from the preset, and loads them back', () => {
    const st = new MemStorage();
    const a = new BindingStore(st);
    expect(a.keysOf('use')).toEqual(['KeyE', null]);
    a.bind('use', 1, 'KeyH');
    a.setSettings({ invertMouseY: true, stickDeadZone: 0.2 });
    const saved = JSON.parse(st.getItem(INPUT_STORAGE_KEY)!);
    expect(saved.keys).toEqual({ use: ['KeyE', 'KeyH'] });
    expect(saved.settings).toEqual({ invertMouseY: true, stickDeadZone: 0.2 });
    const b = new BindingStore(st);
    expect(b.keysOf('use')).toEqual(['KeyE', 'KeyH']);
    expect(b.settings.invertMouseY).toBe(true);
    expect(b.keysOf('move.forward')).toEqual(['KeyW', 'ArrowUp']);
  });

  it('finds conflicts, releases them on bind, and ignores other contexts', () => {
    const s = new BindingStore(new MemStorage());
    expect(s.conflicts('use', 'KeyG').map((c) => c.action.id)).toEqual(['combat.engage']);
    s.bind('use', 0, 'KeyG');
    expect(s.keysOf('use')[0]).toBe('KeyG');
    expect(s.keysOf('combat.engage')[0]).toBeNull();
    // Space is fly-up only in fly mode and Jump otherwise: a walking action conflicts with Jump only
    expect(s.conflicts('combat.fire', 'Space').map((c) => c.action.id)).toEqual(['move.jump']);
    expect(s.conflicts('fly.down', 'Space').map((c) => c.action.id)).toEqual(['fly.up']);
    // pad buttons too
    expect(s.conflicts('ui.map', 'Pad:A').map((c) => c.action.id)).toEqual(['use']);
  });

  it('resets a page, everything, and switches presets', () => {
    const s = new BindingStore(new MemStorage());
    s.bind('use', 0, 'KeyH'); s.bind('combat.fire', 0, 'KeyY');
    s.reset('move');
    expect(s.keysOf('use')[0]).toBe('KeyE');
    expect(s.keysOf('combat.fire')[0]).toBe('KeyY');
    s.reset();
    expect(s.keysOf('combat.fire')[0]).toBe('KeyR');
    s.usePreset('classic');
    expect(s.keysOf('turn.left')[0]).toBe('KeyA');
    expect(new BindingStore((s as any).store).preset).toBe('classic');
  });

  it('repairs bad saved data', () => {
    const st = new MemStorage();
    st.setItem(INPUT_STORAGE_KEY, JSON.stringify({ v: 1, preset: 'nope', keys: { use: ['KeyE'], nope: ['KeyA', null], 'combat.fire': [5, null] }, settings: { stickDeadZone: 9, touch: 'maybe', invertPadY: 'yes' } }));
    const s = new BindingStore(st);
    expect(s.preset).toBe('fps');
    expect(s.keysOf('use')).toEqual(['KeyE', null]);
    expect(s.keysOf('combat.fire')[0]).toBe('KeyR');
    expect(s.settings.stickDeadZone).toBe(0.6);
    expect(s.settings.touch).toBe('auto');
    expect(s.settings.invertPadY).toBe(false);
    st.setItem(INPUT_STORAGE_KEY, '{not json');
    expect(new BindingStore(st).keysOf('use')).toEqual(['KeyE', null]);
    expect(sanitizeSettings(null)).toEqual(DEFAULT_INPUT_SETTINGS);
  });
});

describe('InputManager: keyboard', () => {
  it('holds movement while a key is down and fires press actions once', () => {
    const { target, input, fired } = rig();
    key(target, 'keydown', 'KeyW');
    expect(input.held('move.forward')).toBe(true);
    expect(input.move()).toMatchObject({ forward: 1, strafe: 0, run: false, tilt: 1 });
    key(target, 'keydown', 'ShiftLeft', { shift: true });
    key(target, 'keydown', 'KeyD', { shift: true }); // Shift+KeyD has no binding: falls back to KeyD
    expect(input.move()).toMatchObject({ forward: 1, strafe: 1, run: true });
    key(target, 'keyup', 'KeyW'); key(target, 'keyup', 'KeyD'); key(target, 'keyup', 'ShiftLeft');
    expect(input.move()).toMatchObject({ forward: 0, strafe: 0, run: false });
    key(target, 'keydown', 'KeyE'); key(target, 'keydown', 'KeyE', { repeat: true }); key(target, 'keyup', 'KeyE');
    expect(fired.filter((f) => f === 'use')).toHaveLength(1);
  });

  it('uses the most specific binding (Shift+Tab before Tab) and repeats only repeatable actions', () => {
    const { target, fired } = rig();
    key(target, 'keydown', 'Tab'); key(target, 'keydown', 'Tab', { repeat: true }); key(target, 'keyup', 'Tab');
    key(target, 'keydown', 'Tab', { shift: true }); key(target, 'keyup', 'Tab');
    expect(fired.filter((f) => f.startsWith('target.'))).toEqual(['target.next', 'target.next', 'target.prev']);
  });

  it('routes context keys by mode: Space flies up only while flying', () => {
    const { target, input } = rig();
    key(target, 'keydown', 'Space');
    expect(input.held('fly.up')).toBe(false);
    key(target, 'keyup', 'Space');
    input.mode = 'fly';
    key(target, 'keydown', 'Space');
    expect(input.move().up).toBe(1);
    input.mode = null; // the release still reaches the action it started
    key(target, 'keyup', 'Space');
    expect(input.held('fly.up')).toBe(false);
  });

  it('follows rebinding at once, and claims keys other modules read', () => {
    const { target, input, store, fired } = rig();
    let hudSaw = 0;
    target.addEventListener('keydown', (e) => { if ((e as any).code === 'KeyK') hudSaw++; });
    input.claim(['KeyK']);
    key(target, 'keydown', 'KeyK'); key(target, 'keyup', 'KeyK');
    expect(hudSaw).toBe(0);
    expect(fired).toContain('ui.abilities');
    store.bind('combat.engage', 0, 'KeyH');
    key(target, 'keydown', 'KeyH'); key(target, 'keyup', 'KeyH');
    key(target, 'keydown', 'KeyG'); key(target, 'keyup', 'KeyG');
    expect(fired.filter((f) => f === 'combat.engage')).toHaveLength(1);
  });

  it('turns with the turn keys and releases everything on blur', () => {
    const { target, input } = rig();
    key(target, 'keydown', 'ArrowRight');
    const l = input.takeLook(0.5);
    expect(l.yaw).toBeCloseTo(DEFAULT_INPUT_SETTINGS.turnSpeed * 0.5);
    target.dispatchEvent(new Event('blur'));
    expect(input.held('turn.right')).toBe(false);
  });

  it('releases a held key when the document hides or pointer lock is lost, not when lock is acquired', () => {
    const { target, doc, canvas, input } = rig();
    key(target, 'keydown', 'KeyW');
    expect(input.held('move.forward')).toBe(true);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(input.held('move.forward')).toBe(false);

    key(target, 'keydown', 'KeyW');
    doc.pointerLockElement = canvas;
    doc.dispatchEvent(new Event('pointerlockchange'));
    expect(input.held('move.forward')).toBe(true);

    doc.pointerLockElement = null;
    doc.dispatchEvent(new Event('pointerlockchange'));
    expect(input.held('move.forward')).toBe(false);
  });

  it('captures the next control for the key-binding window instead of the game', () => {
    const { target, input, fired } = rig();
    const got: string[] = [];
    input.captureNext((b) => { got.push(b); input.captureNext(null); return true; });
    key(target, 'keydown', 'ShiftLeft', { shift: true });
    key(target, 'keydown', 'Tab', { shift: true });
    expect(got).toEqual(['Shift+Tab']);
    expect(fired).toEqual([]);
  });
});

describe('InputManager: gamepad (scripted VirtualGamepad snapshot)', () => {
  it('maps face buttons, bumpers and trigger chords to actions', () => {
    const { input, pad, fired } = rig();
    const tap = (b: Parameters<VirtualGamepad['hold']>[0]) => { pad.hold(b); input.poll(); pad.release(b); input.poll(); };
    tap('A'); tap('X'); tap('Y'); tap('RB'); tap('LB'); tap('Up'); tap('Left');
    expect(fired.filter((f) => !f.startsWith('-'))).toEqual(['use', 'combat.engage', 'combat.fire', 'target.next', 'target.prev', 'combat.tactic', 'combat.withdraw']);
    fired.length = 0;
    pad.hold('RT', 0.8); input.poll();
    tap('A'); tap('Y'); tap('RB');
    pad.release('RT'); input.poll();
    pad.hold('LT', 0.5); input.poll(); tap('B'); pad.release('LT'); input.poll();
    expect(fired.filter((f) => !f.startsWith('-'))).toEqual(['hotbar.slot1', 'hotbar.slot4', 'hotbar.slot10', 'hotbar.slot6']);
    // a trigger below the press point is not a modifier
    fired.length = 0;
    pad.hold('RT', 0.2); input.poll(); tap('A'); pad.release('RT'); input.poll();
    expect(fired.filter((f) => !f.startsWith('-'))).toEqual(['use']);
  });

  it('moves with the left stick (dead zone, walk, run at full tilt) and looks with the right', () => {
    const { input, pad } = rig();
    pad.stick('left', 0.1, 0.05); input.poll();
    expect(input.move()).toMatchObject({ forward: 0, strafe: 0 });
    pad.stick('left', 0, -0.6); input.poll();
    let m = input.move();
    expect(m.forward).toBeGreaterThan(0.4); expect(m.forward).toBeLessThan(0.6); expect(m.run).toBe(false);
    pad.stick('left', 0, -1); input.poll();
    m = input.move();
    expect(m.forward).toBeCloseTo(1); expect(m.run).toBe(true);
    pad.stick('left', 0, 0); pad.stick('right', 1, 0); input.poll();
    expect(input.takeLook(0.1).yaw).toBeCloseTo(DEFAULT_INPUT_SETTINGS.padLookSpeed * 0.1);
    input.store.setSettings({ invertPadY: true });
    pad.stick('right', 0, -1); input.poll();
    expect(input.takeLook(0.1).pitch).toBeLessThan(0);
  });

  it('sends d-pad and A/B to the menu while menu navigation is open', () => {
    const { input, pad, fired } = rig();
    const calls: string[] = [];
    let active = true;
    input.menu = { get active() { return active; }, navigate: (d) => calls.push(d), activate: () => calls.push('A'), close: () => { calls.push('close'); active = false; } };
    pad.hold('Right'); input.poll(0); input.poll(100); input.poll(400); pad.release('Right'); input.poll(450);
    pad.hold('A'); input.poll(500); pad.release('A'); input.poll(550);
    pad.hold('B'); input.poll(600); pad.release('B'); input.poll(650);
    expect(calls).toEqual(['right', 'right', 'A', 'close']);
    expect(fired.filter((f) => !f.startsWith('-'))).toEqual([]);
  });

  it('captures a pad button (or chord) for binding', () => {
    const { input, pad } = rig();
    const got: string[] = [];
    input.captureNext((b) => { got.push(b); return true; });
    pad.hold('RT', 1); input.poll(); pad.hold('X'); input.poll(); pad.release('X'); pad.release('RT'); input.poll();
    expect(got).toEqual(['Pad:RT+X']);
  });
});

describe('gamepad shaping', () => {
  it('rescales outside a radial dead zone and keeps direction', () => {
    expect(shapeStick(0.1, 0.1, 0.15)).toEqual({ x: 0, y: 0 });
    const v = shapeStick(1, 0, 0.15);
    expect(v.x).toBeCloseTo(1);
    const h = shapeStick(0.575, 0, 0.15);
    expect(h.x).toBeCloseTo(0.5);
    const c = shapeStick(0.575, 0, 0.15, 2);
    expect(c.x).toBeCloseTo(0.25);
    const d = shapeStick(0.6, 0.8, 0);
    expect(d.y / d.x).toBeCloseTo(0.8 / 0.6);
    expect(shapeStick(NaN, 0, 0.1)).toEqual({ x: 0, y: 0 });
  });
  it('reads snapshots and edges with chord names', () => {
    const p = new VirtualGamepad();
    p.hold('RT', 0.9); p.hold('A');
    const s = readPad(p.snapshot(), 0.35);
    expect([...s.held].sort()).toEqual(['A', 'RT']);
    const e = padEdges(new Set(['RT']), s.held);
    expect(e).toEqual([{ button: 'A', down: true, names: ['Pad:RT+A', 'Pad:A'] }]);
    expect(padMove({ ...s, left: { x: 0, y: -1 } }, DEFAULT_INPUT_SETTINGS).run).toBe(true);
    expect(padLook({ ...s, right: { x: 0, y: 0 } }, 1, DEFAULT_INPUT_SETTINGS)).toEqual({ yaw: 0, pitch: -0 });
  });
});

describe('focus ring navigation', () => {
  const bar = [0, 1, 2, 3].map((i) => ({ x: 300 + i * 40, y: 560, w: 36, h: 36 }));
  const chat = { x: 10, y: 500, w: 260, h: 18 };
  const target = { x: 600, y: 20, w: 150, h: 14 };
  const all = [...bar, chat, target];
  it('moves along a row and jumps to the nearest item in a direction', () => {
    expect(pickNext(bar[0], all, 'right')).toBe(1);
    expect(pickNext(bar[1], all, 'left')).toBe(0);
    expect(pickNext(bar[0], all, 'left')).toBe(4); // chat, to the left and a bit up
    expect(pickNext(bar[3], all, 'up')).toBe(5); // target window
    expect(pickNext(target, all, 'up')).toBe(-1);
  });
});

describe('webkitdirectory install (FileListFS)', () => {
  const file = (path: string, bytes: number[]) => {
    const blob = new Blob([new Uint8Array(bytes)]);
    return { name: path.split('/').pop()!, size: bytes.length, webkitRelativePath: path, slice: (a?: number, b?: number) => blob.slice(a, b) };
  };
  it('finds the install root by rezmap.ltb, reads ranges, is case-insensitive, and round-trips for workers', async () => {
    const files = [
      file('Games/MxO/rezmap.ltb', [1, 2, 3, 4, 5]),
      file('Games/MxO/packmaps/World.pkb', [9, 8, 7, 6]),
      file('Games/readme.txt', [0]),
    ];
    const fs = new FileListFS(files);
    expect(fs.size).toBe(2);
    expect(fs.has('REZMAP.LTB')).toBe(true);
    const s = await fs.open('packmaps\\world.pkb');
    expect(s.size).toBe(4);
    expect([...(await s.read(1, 2))]).toEqual([8, 7]);
    await expect(fs.open('readme.txt')).rejects.toThrow(/not found/);
    const again = new FileListFS(fs.entries());
    expect([...(await (await again.open('rezmap.ltb')).read(0, 5))]).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('platform', () => {
  it('fits the 800x600 HUD to small screens', () => {
    expect(smallScreenUiScale(375, 812)).toBe(0.5);
    expect(smallScreenUiScale(812, 375)).toBe(0.6);
    expect(smallScreenUiScale(1024, 768)).toBe(1);
    expect(smallScreenUiScale(640, 360)).toBe(0.6);
  });
  it('gives a first-run phone the Classic preset, and leaves a saved choice alone', () => {
    const st = new MemStorage();
    const s = new SettingsStore(st);
    const phone = { mobile: true, touch: true, small: true, width: 812, height: 375 };
    expect(applyMobileDefaults(s, phone, st)).toEqual({ preset: 'classic', uiScale: 0.6 });
    expect(s.preset).toBe('classic');
    expect(st.getItem(STORAGE_KEY)).toBeTruthy();
    s.usePreset('high');
    expect(applyMobileDefaults(s, phone, st)).toBeNull();
    expect(applyMobileDefaults(new SettingsStore(new MemStorage()), { ...phone, mobile: false }, new MemStorage())).toBeNull();
  });
  it('explains a missing WebGPU instead of a blank page', async () => {
    const c = await checkWebGPU(new URLSearchParams('webgpu=0'));
    expect(c.ok).toBe(false);
    const m = webgpuMessage(c as Extract<typeof c, { ok: false }>);
    expect(m.title).toMatch(/WebGPU/);
    expect(m.body.join(' ')).toMatch(/Chrom|Firefox|Safari/);
  });
  it('lists the 34 cinematic stills of the 7.6005 install', () => {
    expect(CINEMATIC_STILLS).toHaveLength(34);
    expect(CINEMATIC_STILLS[0]).toBe('resource/cinematics/cin1_1.jpg');
  });
});
