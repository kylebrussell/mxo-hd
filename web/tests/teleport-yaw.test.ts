import { describe, expect, it } from 'vitest';
import { teleportYaw } from '../src/game/teleport-yaw';
import { parseViewList } from '../src/net/views';
import { unhex } from '../src/net/protocol';

const P: [number, number, number] = [17000, 495, 6400];

describe('teleport yaw', () => {
  it('keeps the Uriah follow camera clear of the phone until the first move', () => {
    const spawn: [number, number, number] = [12300, -704, 59700];
    const initial = { flags: 0x1c, yaw: 192, pos: spawn };
    expect(teleportYaw(initial, null, spawn)).toBeNull();
    expect(teleportYaw({ ...initial, pos: [12300, -705, 59700] }, null, spawn)).toBeNull();
    expect(teleportYaw(initial, null)).not.toBeNull();
    expect(teleportYaw(initial, 64, spawn)).not.toBeNull();
    expect(teleportYaw({ ...initial, pos: P }, null, spawn)).not.toBeNull();
    expect(teleportYaw({ ...initial, flags: 0x0c }, null, spawn)).not.toBeNull();
  });

  it('turns to the yaw of an own-view teleport (?tp … - 00 north, - 40 east)', () => {
    expect(teleportYaw({ flags: 0x1c, yaw: 0x00, pos: P }, 0x80)).toBe(0);
    expect(teleportYaw({ flags: 0x1c, yaw: 0x40, pos: P }, 0x80)).toBeCloseTo(Math.PI / 2);
    expect(teleportYaw({ flags: 0x1c, yaw: 0xc0, pos: P }, null)).toBeCloseTo((3 * Math.PI) / 2);
  });

  it("leaves an echo of our own last yaw alone (we may have turned in place since)", () => {
    expect(teleportYaw({ flags: 0x1c, yaw: 0x80, pos: P }, 0x80)).toBeNull();
  });

  it('turns on the post-fight position handoff (0x0c), not on other positional updates', () => {
    expect(teleportYaw({ flags: 0x0c, yaw: 0x40, pos: P }, 0x00)).toBeCloseTo(Math.PI / 2);
    expect(teleportYaw({ flags: 0x1f, yaw: 0x40, pos: P }, 0x00)).toBeCloseTo(Math.PI / 2); // teleport bits plus stance/action
    expect(teleportYaw({ flags: 0x0e, yaw: 0x40, pos: P }, 0x00)).toBeNull(); // action + yaw + position: not a handoff
    expect(teleportYaw({ flags: 0x08, pos: P }, 0x00)).toBeNull();
    expect(teleportYaw(undefined, 0)).toBeNull();
  });

  it('reads the yaw from a teleport record as PacketsUtils.createTeleportPacket writes it', () => {
    // 02 00 | 01 1c | id 05 | sector 0x04e2 | region 0x0012 | polygon 0x0004 | yaw 40 | x y z f32 | time u32
    const f = (v: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); return [...b]; };
    const rec = new Uint8Array([0x02, 0x00, 0x01, 0x1c, 0x05, 0xe2, 0x04, 0x12, 0x00, 0x04, 0x00, 0x40, ...f(17000), ...f(495), ...f(6400), ...unhex('10270000')]);
    const ev = parseViewList(rec, { goidOf: () => undefined }).events.find((e) => e.type === 'update');
    expect(ev?.type).toBe('update');
    const st = ev?.type === 'update' ? ev.state : undefined;
    expect(st?.flags).toBe(0x1c);
    expect(st?.yaw).toBe(0x40);
    expect(st?.pos).toEqual(P);
    expect(teleportYaw(st, 0x80)).toBeCloseTo(Math.PI / 2);
  });
});
