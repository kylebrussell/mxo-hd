import { describe, expect, it } from 'vitest';
import { parseProxyMessage } from '../src/net/client';
import { Placements, entityResolver, pickEntity } from '../src/combat/mount';
import { ClipEventCache, withClipEvents } from '../src/combat/clip-events';
import { CombatController, HudEvent, MoveSource } from '../src/combat';
import { parseAnimTable } from '../src/formats/animtbl';
import { unhex } from '../src/net/protocol';
import { anaFile, tblFile } from './charsynth';

describe('proxy messages', () => {
  it('drops what is not a proxy event (Node 20 delivers a WebSocket pong as data null)', () => {
    expect(parseProxyMessage(null)).toBeNull();
    expect(parseProxyMessage('null')).toBeNull();
    expect(parseProxyMessage('{oops')).toBeNull();
    expect(parseProxyMessage('[1,2]')).toBeNull();
    expect(parseProxyMessage('{"x":1}')).toBeNull();
    expect(parseProxyMessage(new ArrayBuffer(2))).toBeNull();
    expect(parseProxyMessage('{"t":"rpc","src":"self","n":1,"hex":"05"}')).toEqual({ t: 'rpc', src: 'self', n: 1, hex: '05' });
  });
});

describe('combat mount helpers', () => {
  it('maps view 2 and handles to avatar ids', () => {
    const r = entityResolver(-2);
    expect(r.entityOfView(2)).toBe(-2);
    expect(r.entityOfHandle(0x10002)).toBe(-2);
    expect(r.entityOfHandle(0x9000b)).toBe(11);
    expect(r.entityOfView(11)).toBe(11);
  });

  it('picks the character under the cursor (feet-to-head column), nearest first', () => {
    // clip = (x, y, ., w = z): a pinhole camera looking down +z
    const vp = new Float32Array(16); vp[0] = 1; vp[5] = 1; vp[11] = 1;
    const W = 800, H = 600;
    const cands = [
      { id: 1, feet: [0, -1, 10] as [number, number, number], top: 1 },
      { id: 2, feet: [5, -1, 10] as [number, number, number], top: 1 },
      { id: 3, feet: [0, -1, 20] as [number, number, number], top: 1 }, // behind 1, same line of sight
    ];
    expect(pickEntity(vp, W, H, 400, 300, cands)).toBe(1);
    // x = 5/10 -> screen 600
    expect(pickEntity(vp, W, H, 600, 290, cands)).toBe(2);
    expect(pickEntity(vp, W, H, 100, 100, cands)).toBeUndefined();
    // behind the camera: never picked
    expect(pickEntity(vp, W, H, 400, 300, [{ id: 9, feet: [0, -1, -10], top: 1 }])).toBeUndefined();
  });

  it('places fighters over the approach time and blends back on release', () => {
    let t = 0;
    const p = new Placements(() => t, 400);
    const own = { pos: [0, 95, 0] as [number, number, number], yaw: 0 };
    p.place(5, [100, 95, 0], Math.PI / 2, { overMs: 200 });
    expect(p.current(5, 0, own)!.pos).toEqual([0, 95, 0]);
    t = 100;
    expect(p.current(5, 100, own)!.pos[0]).toBeCloseTo(50);
    expect(p.current(5, 100, own)!.yaw).toBeCloseTo(Math.PI / 4);
    t = 300;
    expect(p.current(5, 300, own)).toEqual({ pos: [100, 95, 0], yaw: Math.PI / 2 });
    p.release(5);
    expect(p.current(5, 500, own)!.pos[0]).toBeCloseTo(50);
    expect(p.current(5, 700, own)).toBeUndefined();
    expect(p.current(5, 800, own)).toBeUndefined();
  });
});

describe('clip events for exact hit times', () => {
  it('loads .ana events through animations.tbl (shared group) and answers clipEvents', async () => {
    const table = parseAnimTable(tblFile([['Att_A', 3], ['Gone', 4]], 0x100, [{ folder: 'shared', rid: 0x100, clips: [[3, 0x24000001], [4, 0x24000002]] }]));
    const files = new Map([[0x24000001, anaFile(1000, 7, [], [[400, 'mc hit_mf'], [0, 'sound left_footstep']])]]);
    let reads = 0;
    const cache = new ClipEventCache({ has: (r) => files.has(r), read: async (r) => { reads++; return files.get(r)!; } }, table);
    const base: MoveSource = { move: () => undefined, clipName: (id) => table.names.get(id) };
    const m = withClipEvents(base, cache);
    expect(m.clipEvents!(3)).toBeUndefined();
    await m.prepare!([3, 4, 99, 3]);
    expect(m.clipEvents!(3)).toEqual([{ time: 0.4, text: 'mc hit_mf' }, { time: 0, text: 'sound left_footstep' }]);
    expect(m.clipEvents!(4)).toEqual([]); // no .ana in the install
    expect(cache.stats).toEqual({ loaded: 1, missing: 2, failed: 0 });
    await m.prepare!([3]);
    expect(reads).toBe(1);
    expect(m.clipName(3)).toBe('Att_A');
  });
});

describe('controller: gunfire damage and decode failures', () => {
  it('shows a shot line\'s damage on whoever we shot, and counts bad combat RPC layouts', () => {
    const hud: HudEvent[] = [];
    const c = new CombatController({
      moves: { move: () => undefined, clipName: () => undefined },
      entities: { entityOfView: (v) => v, entityOfHandle: (h) => h & 0xffff },
      sinks: { anim: { play: () => {} }, hud: { emit: (e) => { hud.push(e); } } },
    });
    // our shot (own view animation block with a target), then its 81 68 line: hit for 19
    c.viewEvent({ type: 'action', view: 2, counter: 1, kind: 0x01, stance: 0x0c, action: 0x38, hit: true, target: 0x9000b });
    c.rpcRecord(unhex('8168 2400 1d00 03000000 1300 f9ff 4700 2d00 00000000 01 050a0000 0000 0500 416c657800 0700 6d786f656d7500'.replace(/ /g, '')));
    expect(hud.find((e) => e.type === 'shot')).toMatchObject({ shooter: 2, target: 11, hit: true });
    expect(hud.find((e) => e.type === 'damage')).toEqual({ type: 'damage', entity: 11, amount: 19, absorbed: -7 });
    // a truncated round result: counted, not thrown
    c.rpcRecord(new Uint8Array([0x45, 0x00, 0x01]));
    expect(c.stats.decodeFailures).toBe(1);
    expect(c.stats.decodeErrors.length).toBe(1);
  });
});

describe('hit time for moves without an outcome bit', () => {
  it('uses the first hit marker on either track (opportunity attacks)', async () => {
    const { hitTiming } = await import('../src/combat/choreography');
    const { decodeFlags } = await import('../src/formats/ilb');
    const anim = (timeMs: number, animId: number) => ({ kind: 'anim' as const, tag: 'ANIM', timeMs, animId });
    const main = { flags: 0x800, flagInfo: decodeFlags(0x800), durationMs: 2000, aggressor: [anim(0, 1), anim(666, 2)], defender: [anim(666, 3)] } as never;
    const ev = (id: number) => (id === 3 ? [{ time: 0, text: 'MC Hit_HL' }, { time: 1.28, text: 'ProneState_End_FaceUp' }] : [{ time: 0.42, text: 'mc fist_swing300ms' }]);
    expect(hitTiming(main, 0.5, ev)).toEqual({ ms: 666, source: 'marker', track: 'defender' });
    expect(hitTiming(main, 0.5)).toMatchObject({ source: 'fraction', ms: 1000 });
  });
});
