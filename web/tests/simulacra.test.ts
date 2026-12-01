import { describe, expect, it } from 'vitest';
import { COMMAND, STANCE, SimulacraModel, attackRecord, orderRecord, parseSimulacra, stanceRecord } from '../src/ui/parity/simulacra';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

/** 81 76 as hds CoderPets.BuildWindow writes it. */
function register(id: number, name: string, s: { health: number; max: number; command: number; stance: number; level: number }) {
  const b = new Uint8Array(46);
  b[0] = 0x81; b[1] = 0x76; b[3] = id;
  [...name].slice(0, 30).forEach((c, i) => { b[4 + i] = c.charCodeAt(0); });
  b[37] = s.health & 255; b[38] = s.health >> 8; b[39] = s.max & 255; b[40] = s.max >> 8;
  b[41] = s.command; b[42] = s.stance; b[43] = s.level;
  return b;
}
function update(id: number, s: { health: number; max: number; command: number; stance: number; level: number }) {
  const b = new Uint8Array(13);
  b[0] = 0x81; b[1] = 0x78; b[2] = id;
  b[4] = s.health & 255; b[5] = s.health >> 8; b[6] = s.max & 255; b[7] = s.max >> 8;
  b[8] = s.command; b[9] = s.stance; b[10] = s.level;
  return b;
}

describe('the Simulacra window records (client.dll viewsimulacra.cpp)', () => {
  it('reads 81 76 / 81 78 / 81 77', () => {
    expect(parseSimulacra(register(1, 'Nuker Simulacrum', { health: 337, max: 337, command: 3, stance: 0, level: 7 }))).toEqual({
      kind: 'register', sim: { id: 1, name: 'Nuker Simulacrum', health: 337, maxHealth: 337, command: 3, stance: 0, level: 7, buffer: 0 },
    });
    expect(parseSimulacra(update(1, { health: 224, max: 974, command: 2, stance: 1, level: 50 }))).toEqual({
      kind: 'update', id: 1, status: { health: 224, maxHealth: 974, command: 2, stance: 1, level: 50, buffer: 0 },
    });
    // the 13-byte update of the AB9 sweep's PacketLog line 3221
    const ab9 = new Uint8Array([0x81, 0x78, 0x01, 0x00, 0xe0, 0x00, 0xce, 0x03, 0x03, 0x00, 0x04, 0x00, 0x00]);
    expect(parseSimulacra(ab9)).toMatchObject({ status: { health: 224, maxHealth: 974, command: 3, stance: 0, level: 4 } });
    expect(parseSimulacra(new Uint8Array([0x81, 0x77, 0x01]))).toEqual({ kind: 'remove', id: 1 });
    expect(parseSimulacra(new Uint8Array([0x81, 0x79, 0x01]))).toBeNull();
  });

  it('writes the orders as the window sends them for the current simulacrum (0xfe)', () => {
    expect(hex(orderRecord(COMMAND.stay))).toBe('81 7a fe 00');
    expect(hex(orderRecord(COMMAND.deactivate))).toBe('81 7a fe 01');
    expect(hex(orderRecord(COMMAND.follow))).toBe('81 7a fe 03');
    expect(hex(attackRecord(4, 2))).toBe('81 7b fe 02 04 00 02 00'); // the PR772 stock capture
    expect(hex(stanceRecord(STANCE.defensive))).toBe('81 7c fe 05 00');
    expect(hex(stanceRecord(STANCE.aggressive))).toBe('81 7c fe 05 01');
    expect(hex(stanceRecord(STANCE.passive))).toBe('81 7c fe 05 02');
  });

  it('keeps the latest simulacrum current, lights a press until 81 78 and needs a target to attack', () => {
    const sent: string[] = [];
    let target: { view: number; spawn: number } | null = null;
    const m = new SimulacraModel({ send: (b) => sent.push(hex(b)), target: () => target, str: () => undefined, changed: () => {} });
    m.onRpc(register(1, 'Aikido Simulacrum', { health: 100, max: 100, command: 3, stance: 0, level: 50 }));
    m.onRpc(register(2, 'Nuker Simulacrum', { health: 90, max: 100, command: 3, stance: 0, level: 50 }));
    expect(m.sim?.name).toBe('Nuker Simulacrum');
    m.stance(STANCE.passive);
    expect(m.pending.stance).toBe(2);
    m.onRpc(update(2, { health: 90, max: 100, command: 3, stance: 2, level: 50 }));
    expect([m.pending.stance, m.sim?.stance]).toEqual([undefined, 2]);
    expect(m.attack()).toBe(false);
    target = { view: 0x10, spawn: 3 };
    expect(m.attack()).toBe(true);
    expect(sent).toEqual(['81 7c fe 05 02', '81 7b fe 02 10 00 03 00']);
    m.onRpc(new Uint8Array([0x81, 0x77, 2]));
    expect(m.sim?.name).toBe('Aikido Simulacrum');
    m.onRpc(new Uint8Array([0x81, 0x77, 1]));
    expect(m.sim).toBeNull();
    expect(m.str(0x7a000274, 7)).toBe('Level: 7');
  });
});
