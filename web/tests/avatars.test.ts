import { describe, expect, it } from 'vitest';
import { ANIM_LOD, SpeedMeter, animInterval, appearanceOf, onScreen } from '../src/game/avatars';
import { mul4, perspectiveReversedLH, viewLH } from '../src/render/math';
import { decodeRsi } from '../src/formats/rsil';

// SYNTHETIC RSIDescription values (15 bytes, as hds writes the attribute; Attribute.setValue pads with zeros).
const rsi15 = (...b: number[]) => { const a = new Uint8Array(15); a.set(b); return a; };

describe('avatars: appearance from RSIDescription', () => {
  it('reads an NPC RSI as a little-endian .moa rid (hds Mob.getCreationData writes 4 bytes into the 15)', () => {
    const a = appearanceOf('npc', rsi15(0x89, 0x09, 0x00, 0x58));
    expect(a).toEqual({ type: 'moa', rid: 0x58000989, key: 'moa:58000989' });
  });

  it('reads a player RSI as the 13 bytes of RSI bits', () => {
    const a = appearanceOf('player', rsi15(0x16, 0x00, 0x03, 0, 0, 0, 0, 0x04, 0, 0, 0, 0, 0x01, 0xaa, 0xbb));
    expect(a?.type).toBe('rsi');
    if (a?.type !== 'rsi') return;
    expect(a.bytes.length).toBe(13);
    expect(a.key).toBe('rsi:16000300000000040000000001');
    // the bytes decode with Stage 3's bit layout (sex 1 bit, body 2 bits, ...)
    const widths = { male: [6, 5, 6, 6, 5, 6, 5, 5, 5, 0, 4, 6, 5, 5, 4, 4, 5, 5, 0, 5, 3], female: [6, 5, 6, 5, 5, 5, 6, 5, 5, 4, 4, 6, 5, 5, 4, 4, 5, 5, 0, 5, 3] };
    const v = decodeRsi(a.bytes, widths);
    expect(v.sex).toBe(0);
  });

  it('own view (self) is a player RSI; an NPC with more than 4 bytes set is a player-style RSI; zeros are no look', () => {
    expect(appearanceOf('self', rsi15(0x16, 0, 3))?.type).toBe('rsi');
    expect(appearanceOf('npc', rsi15(1, 2, 3, 4, 5))?.type).toBe('rsi');
    expect(appearanceOf('npc', rsi15())).toBeNull();
    expect(appearanceOf('player', undefined)).toBeNull();
    expect(appearanceOf('player', new Uint8Array(0))).toBeNull();
  });

  it('same NPC model, same cache key', () => {
    expect(appearanceOf('npc', rsi15(0x6e, 0x06, 0, 0x40))!.key).toBe(appearanceOf('npc', rsi15(0x6e, 0x06, 0, 0x40))!.key);
    expect(appearanceOf('npc', rsi15(0x6e, 0x06, 0, 0x40))!.key).not.toBe(appearanceOf('npc', rsi15(0x9b, 0, 0, 0x90))!.key);
  });
});

describe('avatars: speed and animation LOD', () => {
  it('measures horizontal speed from timed positions, smoothed, ignoring height', () => {
    const m = new SpeedMeter(0.15);
    let t = 0;
    m.step([0, 0, 0], t);
    for (let i = 1; i <= 120; i++) { t += 1000 / 60; m.step([i * 450 / 60, i * 3, 0], t); }
    expect(m.speed).toBeGreaterThan(445);
    expect(m.speed).toBeLessThan(455);
  });

  it('uses the clock, not frame count: a long gap gives the average speed, not a spike', () => {
    const m = new SpeedMeter(0.15);
    m.step([0, 0, 0], 0);
    m.step([180, 0, 0], 1000); // 1 s later, 180 units: walking pace
    expect(m.speed).toBeLessThanOrEqual(180);
    expect(m.speed).toBeGreaterThan(170);
    m.step([180, 0, 0], 1000); // same timestamp again: ignored
    expect(m.speed).toBeGreaterThan(170);
  });

  it('decays to zero when stopped, and a teleport resets it', () => {
    const m = new SpeedMeter(0.15);
    m.step([0, 0, 0], 0);
    m.step([100, 0, 0], 100);
    for (let t = 200; t < 3000; t += 16) m.step([100, 0, 0], t);
    expect(m.speed).toBe(0);
    m.step([5000, 0, 0], 3100);
    expect(m.speed).toBe(0);
  });

  it('animates far avatars less often', () => {
    expect(animInterval(100)).toBe(0);
    expect(animInterval(4000)).toBeCloseTo(1 / 30);
    expect(animInterval(8000)).toBeCloseTo(1 / 15);
    expect(animInterval(12000)).toBe(ANIM_LOD.far);
    expect(ANIM_LOD.hideBeyond).toBeGreaterThan(12000);
  });

  it('tells on-screen avatars from ones behind or beside the camera', () => {
    // camera at the origin looking down +Z (yaw 0), the renderer's projection
    const vp = mul4(perspectiveReversedLH(1.1, 4 / 3, 10), viewLH({ pos: [0, 0, 0], yaw: 0, pitch: 0 }));
    expect(onScreen(vp, [0, 0, 1000], 150)).toBe(true);
    expect(onScreen(vp, [500, 0, 1000], 150)).toBe(true);
    expect(onScreen(vp, [0, 0, -1000], 150)).toBe(false);
    expect(onScreen(vp, [5000, 0, 1000], 150)).toBe(false);
    expect(onScreen(vp, [0, 0, -100], 150)).toBe(true); // within its radius of the eye: keep
  });
});

