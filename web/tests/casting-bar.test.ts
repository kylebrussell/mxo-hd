import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { parseCastBar, parseCastInterrupt } from '../src/net/game';
import {
  CAST_INTERRUPT_REASON_STR,
  CASTING_COLORS,
  CASTING_FADE_DELAY_MS,
  CASTING_FADE_SPEED_MS,
  CASTING_INTERRUPTED_STR,
  castingBarState,
  castInterruptMessage,
  castInterruptStringId,
} from '../src/ui/uia/casting-bar';
import { NodeFS } from '../tools/nodefs';
import { AssetStore } from '../src/assets';
import { parseSta, STA } from '../src/ui/install/sta';

describe('stock Casting.uia bar & 80 ad interrupt (client.dll viewcasting.cpp 0x6205eb10..0x6205ed21)', () => {
  it('parses 80 ac cast bar and 80 ad cast interrupt packets', () => {
    const ac = new Uint8Array(18);
    ac[0] = 0x80; ac[1] = 0xac;
    new DataView(ac.buffer).setUint16(2, 187, true);
    new DataView(ac.buffer).setFloat32(14, 1.5, true);
    expect(parseCastBar(ac)).toEqual({ id: 187, seconds: 1.5 });

    const ad = new Uint8Array([0x80, 0xad, 187, 0, 0, 0, 2]);
    expect(parseCastInterrupt(ad)).toEqual({ id: 187, reason: 2 });
    expect(parseCastInterrupt(new Uint8Array([0x80, 0xad, 1, 0]))).toBeNull();
  });

  it('maps every 80 ad interrupt reason (0x62175b1c jump table 0x6217f198)', () => {
    expect(castInterruptStringId(1)).toBe(0x600000e8);
    expect(castInterruptStringId(2)).toBe(0x600000eb);
    expect(castInterruptStringId(3)).toBe(0x600000ea);
    expect(castInterruptStringId(4)).toBe(0x600000e9);
    expect(castInterruptStringId(5)).toBe(0x600000ec);
    expect(castInterruptStringId(0)).toBe(0x600000ed);
    expect(castInterruptStringId(99)).toBe(0x600000ed);
    expect(castInterruptMessage(1)).toBe('You move and interrupt your Ability.');
    expect(castInterruptMessage(2)).toBe('You take damage and interrupt your Ability.');
  });

  it('transitions casting (yellow) -> success hold (green 300ms) -> linear fade (1000ms) -> hidden', () => {
    const rec = { id: 187, seconds: 2, at: 1000 };

    const s0 = castingBarState(rec, 1000);
    expect(s0).toMatchObject({ visible: true, phase: 'casting', progress: 0, color: CASTING_COLORS.progress, opacity: 1, interrupted: false });

    const sMid = castingBarState(rec, 2000);
    expect(sMid).toMatchObject({ visible: true, phase: 'casting', color: 0xffff00, opacity: 1, interrupted: false });
    expect(sMid.progress).toBeCloseTo(0.5, 5);

    // At completion (3000ms) through +300ms hold: green, full width, opacity 1
    const sDone = castingBarState(rec, 3000);
    expect(sDone).toMatchObject({ visible: true, phase: 'success', progress: 1, color: CASTING_COLORS.success, opacity: 1, interrupted: false });
    expect(castingBarState(rec, 3000 + CASTING_FADE_DELAY_MS - 1).phase).toBe('success');

    // Halfway through 1000ms fade (3000 + 300 + 500 = 3800ms): green, opacity 0.5
    const sFade = castingBarState(rec, 3000 + CASTING_FADE_DELAY_MS + CASTING_FADE_SPEED_MS / 2);
    expect(sFade).toMatchObject({ visible: true, phase: 'fading', progress: 1, color: 0x00ff00, interrupted: false });
    expect(sFade.opacity).toBeCloseTo(0.5, 5);

    // After hold + fade (4300ms): hidden
    expect(castingBarState(rec, 3000 + CASTING_FADE_DELAY_MS + CASTING_FADE_SPEED_MS).visible).toBe(false);
  });

  it('transitions interrupted (red 100% 300ms hold) -> linear fade (1000ms) -> hidden', () => {
    const rec = { id: 187, seconds: 2, at: 1000, interruptedAt: 1400, reason: 2 };

    const sInt = castingBarState(rec, 1500);
    expect(sInt).toMatchObject({ visible: true, phase: 'interrupted', progress: 1, color: CASTING_COLORS.interrupt, opacity: 1, interrupted: true });

    const sFade = castingBarState(rec, 1400 + CASTING_FADE_DELAY_MS + 250);
    expect(sFade).toMatchObject({ visible: true, phase: 'fading', progress: 1, color: 0xff0000, interrupted: true });
    expect(sFade.opacity).toBeCloseTo(0.75, 5);

    expect(castingBarState(rec, 1400 + CASTING_FADE_DELAY_MS + CASTING_FADE_SPEED_MS).visible).toBe(false);
  });

  const install = process.env.MXO_INSTALL;
  it.skipIf(!install || !existsSync(install))('resolves Interrupted and all six 80 ad strings from real 7.6005 stringtable_client.stb', async () => {
    const store = await AssetStore.open(new NodeFS(install!));
    const sta = parseSta(await store.read(STA.client));
    expect(sta.get(CASTING_INTERRUPTED_STR)).toBe('Interrupted');
    for (const id of Object.values(CAST_INTERRUPT_REASON_STR)) {
      expect(sta.get(id)).toBeTruthy();
    }
  });
});
