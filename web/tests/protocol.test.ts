import { describe, expect, it } from 'vitest';
import {
  byteToYaw, chatRecord, findStateUpdates, hex, parseChat, parseLoadWorld, parsePosition, selfMoveViewList, unhex, yawToByte,
} from '../src/net/protocol';

// All fixtures are built here from the layouts documented in src/net/protocol.ts (mxo-hd's packet builders).
const u16 = (v: number) => [v & 0xff, v >> 8];
const str = (s: string) => [...u16(s.length + 1), ...Array.from(s, (c) => c.charCodeAt(0)), 0];
const f32 = (v: number) => Array.from(new Uint8Array(new Float32Array([v]).buffer));
const f64 = (v: number) => Array.from(new Uint8Array(new Float64Array([v]).buffer));

describe('protocol: server records', () => {
  it('reads the world path from RPC 06', () => {
    // 06 | 0e 00 | 00 00 | u32 instance | sim time (4) | 01 | u16 weather | path | env
    const rec = new Uint8Array([0x06, 0x0e, 0x00, 0x00, 0x00, 1, 0, 0, 0, 0x12, 0x34, 0x56, 0x78, 0x01, 0, 0,
      ...str('resource/worlds/final_world/slums_barrens_full.metr'), ...str('bluesky2')]);
    expect(parseLoadWorld(rec)).toEqual({ metr: 'resource/worlds/final_world/slums_barrens_full.metr', env: 'bluesky2' });
    expect(parseLoadWorld(new Uint8Array([0x07, ...rec.subarray(1)]))).toBeNull();
    expect(parseLoadWorld(rec.subarray(0, 30))).toBeNull(); // path cut short
  });

  it('reads system chat text', () => {
    const text = 'Sector 1/915 test: level 4';
    const rec = new Uint8Array([0x2e, 0xc7, ...new Array(34).fill(0), ...str(text)]);
    rec[10] = 0x24;
    expect(parseChat(rec)).toEqual({ type: 0xc7, text });
    expect(parseChat(rec.subarray(0, 40))).toBeNull();
    expect(parseChat(new Uint8Array([0x28, ...rec.subarray(1)]))).toBeNull();
  });

  it('decodes a creation Position attribute (3 x f64)', () => {
    expect(parsePosition(hex(new Uint8Array([...f64(17020), ...f64(495), ...f64(-2693.5)])))).toEqual([17020, 495, -2693.5]);
    expect(parsePosition('00')).toBeNull();
    expect(parsePosition(undefined)).toBeNull();
  });

  it('finds relayed movement of one view in a 03 list without lengths', () => {
    const otherView = [...u16(31), 0x01, 0x0c, 0x40, ...f32(17620), ...f32(495), ...f32(3093)];
    // something else first (an unrelated view's update that happens to contain 1f 00), then ours, then the list end
    const section = new Uint8Array([...u16(4), 0x02, 0x80, 0x1f, 0x00, 0x05, ...otherView, ...u16(31), 0x01, 0x08, ...f32(1), ...f32(2), ...f32(3)]);
    const ups = findStateUpdates(section, 31);
    expect(ups.map((u) => u.pos)).toEqual([[17620, 495, 3093], [1, 2, 3]]);
    expect(ups[0].yaw).toBe(0x40);
    expect(findStateUpdates(section, 4)).toEqual([]); // view 4's part isn't a state part with a position
  });
});

describe('protocol: client records', () => {
  it('builds the self-view position update like the HeadlessClient scenarios', () => {
    expect(hex(selfMoveViewList(17320, 495, 2693))).toBe('02000108' + hex(new Uint8Array([...f32(17320), ...f32(495), ...f32(2693)])) + '0000');
    expect(hex(selfMoveViewList(1, 2, 3, 0x80)).slice(0, 10)).toBe('020001' + '0c' + '80');
  });

  it('round-trips the self update through the relayed-update reader (as the server forwards it)', () => {
    const own = selfMoveViewList(100.5, 495, -7.25, 200);
    // server: ToForwardedUpdate keeps `01 <flags> <fields>` and prefixes the observer's view id
    const relayed = new Uint8Array([...u16(9), ...own.subarray(2, own.length - 2)]);
    expect(findStateUpdates(relayed, 9)).toEqual([{ view: 9, offset: 0, flags: 0x0c, yaw: 200, pos: [100.5, 495, -7.25] }]);
  });

  it('builds chat / ?command records', () => {
    expect(hex(chatRecord('?sector'))).toBe('2810000800000000' + '0800' + hex(new TextEncoder().encode('?sector')) + '00');
  });

  it('maps yaw both ways', () => {
    expect(yawToByte(0)).toBe(0);
    expect(yawToByte(Math.PI)).toBe(128);
    expect(yawToByte(-Math.PI / 2)).toBe(192);
    expect(yawToByte(Math.PI * 2)).toBe(0);
    expect(byteToYaw(64)).toBeCloseTo(Math.PI / 2);
  });

  it('hex helpers round-trip', () => {
    expect(hex(unhex('00 ff 10 a5'))).toBe('00ff10a5');
  });
});
