/**
 * [world8] ?e2e=world: the Stage 8 world lane end to end on a disposable server.
 *  1. create a female character (every StartingCharacterData choice resolved, src/game/create-panel.ts) and enter the
 *     world with her: the server's row and self-view RSI against what was sent, her avatar drawn;
 *  2. props drawn near the spawn (src/world/props.ts);
 *  3. music playing for the sector's music group (src/audio/music-host.ts);
 *  4. a running jump and a Hyper Jump: the 80 c3 echo, the server's own-view delta, the landing on nav (?sector Nav)
 *     and the server's saved position equal to the landing;
 *  5. run lock (forward without the run key covers run distance) and Hyper Speed (MovementScale from the server);
 *  6. a hardline trip to Downtown: the music changes to Downtown's theme.
 */
import type { MovementController, JumpRecord, V3 } from '../input/movement';
import type { MusicEngine } from '../audio/music';
import type { Hud } from '../ui';

export interface World8Host {
  log(s: string): void;
  sleep(ms: number): Promise<unknown>;
  createCharacter(o: Record<string, unknown>): Promise<any>;
  avatarCheck(): Promise<any>;
  askSector(): Promise<string | null>;
  navCheck(): Promise<{ match: boolean } & Record<string, unknown>>;
  saveAndCheck(): Promise<{ X: number; Y: number; Z: number } | null>;
  feet(): V3 | null;
  hud(): Hud | undefined;
  moves: { controller: MovementController; jump(kind: 'jump' | 'hyper'): JumpRecord | string };
  music(): Promise<MusicEngine | null>;
  musicGroup(): string | null;
  props(): { drawnNear(pos: readonly number[], r?: number): unknown[]; stats(near?: readonly number[], r?: number): unknown; refresh(eye?: readonly number[]): void } | undefined;
  /** Hold / release an input action as a script (src/input/manager.ts trigger). */
  hold(action: string, down: boolean): void;
  press(action: string): void;
  /** Pump input + movement for `ms` (rAF can be throttled in a hidden tab). */
  pump(ms: number): Promise<void>;
  /** Face (x, z) direction: sets the camera yaw. */
  face(yaw: number): void;
  yaw(): number;
  hardlineTrip(to: { logical: number; hardline: number }): Promise<any>;
  snap(name: string): Promise<unknown>;
  setHour(h: number | null): void;
  chat(t: string): void;
}

const dist2 = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
async function until<T>(f: () => T | null | undefined | false, ms: number, step = 100, pump?: (ms: number) => Promise<void>): Promise<T | null> {
  const t = performance.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (performance.now() - t > ms) return null;
    if (pump) await pump(step); else await new Promise((r) => setTimeout(r, step));
  }
}

/** Jump once (holding forward for a running jump) and follow it to the landing; then the server's view of it. */
async function jumpCheck(h: World8Host, kind: 'jump' | 'hyper') {
  const m = h.moves.controller;
  const before = h.feet()!;
  const isBefore = h.hud()?.state.self.is ?? null;
  if (kind === 'jump') { h.hold('move.forward', true); h.hold('move.run', true); await h.pump(300); }
  const r = h.moves.jump(kind);
  if (kind === 'jump') { h.hold('move.forward', false); h.hold('move.run', false); }
  if (typeof r === 'string') return { kind, pass: false, error: r };
  // In the air, then down (the controller's own clock; the pump runs the frames).
  const startedAt = await until(() => m.flying || r.refused, 3000, 50, (ms) => h.pump(ms));
  const midAir = m.flying ? +(h.feet()![1] - before[1]).toFixed(1) : null;
  let peakSeen = midAir ?? 0;
  await until(() => { const f = h.feet(); if (f) peakSeen = Math.max(peakSeen, f[1] - before[1]); return !m.busy; }, (r.seconds + 4) * 1000, 50, (ms) => h.pump(ms));
  await h.sleep(800);
  const nav = await h.navCheck();
  const saved = await h.saveAndCheck();
  const landed = h.feet()!;
  const rec = m.jumps.find((j) => j.tick === r.tick)!;
  const out = {
    kind, from: before.map((v) => +v.toFixed(1)), to: rec.to.map((v) => +v.toFixed(1)), distance: +dist2(before, rec.to).toFixed(1),
    peak: rec.peak, seconds: +rec.seconds.toFixed(3), tookOff: !!startedAt, midAir, peakSeen: +peakSeen.toFixed(1),
    echoed: rec.echoed, echoMs: rec.echoMs ?? null, server: rec.server, refused: rec.refused ?? null,
    landed: landed.map((v) => +v.toFixed(1)), landedOnTarget: +dist2(landed, rec.to).toFixed(2),
    nav: nav.match, navCheck: nav, saved: saved ? [saved.X, saved.Y, saved.Z].map((v) => +v.toFixed(1)) : null,
    savedDelta: saved ? +Math.hypot(saved.X - landed[0], saved.Z - landed[2]).toFixed(2) : null,
    innerStrength: { before: isBefore, after: h.hud()?.state.self.is ?? null },
    pass: false,
  };
  const serverDest = rec.server?.dest;
  out.pass = rec.echoed && !!serverDest && dist2(serverDest, rec.to) < 1 && out.landedOnTarget < 1 && nav.match && out.savedDelta !== null && out.savedDelta < 1 &&
    (kind === 'jump' ? out.distance > 300 : out.distance > 1000) && peakSeen > rec.peak * 0.5;
  h.log(`${kind}: ${out.pass ? 'pass' : 'FAIL'} ${out.distance} away, echo ${out.echoMs} ms, nav ${nav.match}, saved delta ${out.savedDelta}`);
  return out;
}

/** Forward for `ms` without the run key: how far the body went. */
async function forwardFor(h: World8Host, ms: number) {
  const a = h.feet()!;
  h.hold('move.forward', true);
  await h.pump(ms);
  h.hold('move.forward', false);
  await h.pump(100);
  return dist2(a, h.feet()!);
}

async function loadAbility(h: World8Host, id: number, level: number, slot: number) {
  const hud = h.hud();
  if (!hud) return false;
  const loaded = () => [...hud.state.loaded.values()].some((a) => a.id === id);
  if (loaded()) return true;
  hud.send.load(id, level, slot);
  return !!(await until(loaded, 4000));
}

export async function world8E2e(h: World8Host) {
  const out: Record<string, any> = {};
  // ---- 1. a female character, straight into the world
  const handle = 'Fem' + Math.floor(Math.random() * 1e6).toString().padStart(6, '0');
  const t0 = performance.now();
  const created = await h.createCharacter({ handle, first: 'Browser', last: 'Female', background: 'Created by the mxo-web world e2e', trait: 304, sex: 'female', body: 'athletic' });
  out.create = {
    handle, charId: created.charId, ms: Math.round(performance.now() - t0), sex: created.appearance?.sex ?? created.sex ?? null,
    server: created.server, sector: await h.askSector(),
  };
  await h.sleep(1500);
  const av = await h.avatarCheck();
  out.create.selfAvatar = av.self ?? null;
  out.create.pass = /^Sector \d+\//.test(out.create.sector ?? '') && !!created.server?.selfMatchesRow && !!av.self?.ok;
  await h.snap('world-01-female-created');

  // ---- 2. props near the spawn
  const f0 = h.feet()!;
  for (let i = 0; i < 30; i++) { h.props()?.refresh(f0); if ((h.props()?.drawnNear(f0, 4000).length ?? 0) > 0) break; await h.sleep(300); }
  const near = h.props()?.drawnNear(f0, 4000) ?? [];
  out.props = { near: near.length, sample: near.slice(0, 5), stats: h.props()?.stats(f0, 4000), pass: near.length > 0 };

  // ---- 3. music for this sector's group
  const music = await h.music();
  out.music = { available: !!music };
  if (music) {
    await until(() => music.contextState === 'running', 60000, 250);
    const playing = await until(() => { const s = music.state(); return s.playing && music.level() > 1e-4 ? s : null; }, 30000, 250);
    const s = music.state();
    out.music.slums = { group: h.musicGroup(), theme: s.theme, segment: s.segment, playing: !!playing, level: +music.level().toFixed(4), context: s.contextState, voices: s.voices.length, decodeFailures: s.decodeFailures };
    out.music.pass1 = !!playing && !!s.theme && !!h.musicGroup();
  }

  // ---- 4. jump and Hyper Jump
  out.jump = await jumpCheck(h, 'jump');
  await h.sleep(500);
  const hjLoaded = await loadAbility(h, 11, 10, 9);
  out.hyperJumpLoaded = hjLoaded;
  // IS can be low on a fresh character: wait for a little regeneration
  await until(() => (h.hud()?.state.self.is ?? 0) >= 20, 15000, 250);
  out.hyperJump = await jumpCheck(h, 'hyper');
  await h.snap('world-02-after-hyper-jump');

  // ---- 5. run lock and Hyper Speed
  const walk = await forwardFor(h, 1000);
  h.press('move.runLock');
  const locked = await forwardFor(h, 1000);
  h.press('move.runLock');
  out.runLock = { walk1s: +walk.toFixed(1), runLocked1s: +locked.toFixed(1), pass: locked > walk * 2 && locked > 800 };
  const hsLoaded = await loadAbility(h, 12, 10, 8);
  const hs: Record<string, unknown> = { loaded: hsLoaded };
  if (hsLoaded) {
    await until(() => (h.hud()?.state.self.is ?? 0) >= 20, 15000, 250);
    h.hud()!.send.cast(12);
    const got = await until(() => h.moves.controller.movementScale > 0, 6000, 100);
    hs.movementScale = h.moves.controller.movementScale;
    if (got) { h.press('move.runLock'); hs.hyperSpeed1s = +(await forwardFor(h, 1000)).toFixed(1); h.press('move.runLock'); }
    hs.pass = !!got && Math.abs(h.moves.controller.movementScale - 0.45) < 0.01;
  }
  out.hyperSpeed = hs;

  // ---- sky evidence: noon sun, midnight moon and stars
  h.setHour(12); h.face(h.yaw()); await h.snap('world-03-sky-noon');
  h.setHour(0); await h.snap('world-04-sky-midnight');
  h.setHour(null);

  // ---- 6. music after a hardline trip
  if (music) {
    const before = music.state().theme;
    const changes0 = music.changes.length;
    out.trip = await h.hardlineTrip({ logical: 2, hardline: 7 });
    const changed = await until(() => { const s = music.state(); return s.theme && s.theme !== before && s.playing ? s : null; }, 30000, 250);
    const s = music.state();
    out.music.downtown = { group: h.musicGroup(), theme: s.theme, playing: s.playing, level: +music.level().toFixed(4), changes: music.changes.slice(changes0) };
    out.music.pass2 = !!changed && !!out.trip?.pass;
    out.music.pass = !!out.music.pass1 && !!out.music.pass2;
  }
  out.pass = !!(out.create.pass && out.props.pass && out.music.pass && out.jump.pass && out.hyperJump.pass && out.runLock.pass);
  return out;
}
