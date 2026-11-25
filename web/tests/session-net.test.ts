import { describe, expect, it } from 'vitest';
import {
  districtByLogical, districtOfMetr, elevatorFloorRecord, exitConfirmRecord, gameFinishRecord, hardlineStatusRecord,
  hardlineTeleportRecord, isLoadingAreaTransition, isWorldReset, isWorldResetAck, laSelectRecord, loadWorldDistrict,
  parseElevatorDing, parseElevatorPanel, parseExitFinish, parseExitPrompt, parseHardlineStatus, parseHardlineSync,
  readyWorldChangeRecord,
} from '../src/net/session';
import { hex, unhex } from '../src/net/protocol';
import { nearestHardline, parseHdl } from '../src/formats/hdl';

// Fixtures are built here from mxo-hd's packet builders and the HeadlessClient scenarios' literal bytes.
describe('session records: client', () => {
  it('matches the scenarios byte for byte', () => {
    expect(hex(readyWorldChangeRecord())).toBe('810800000000');
    expect(hex(exitConfirmRecord(2))).toBe('80fc02');
    expect(hex(exitConfirmRecord(1))).toBe('80fc01');
    expect(hex(gameFinishRecord(1))).toBe('80fe01');
    expect(hex(gameFinishRecord(0))).toBe('80fe00');
    // ScenariosDeathReconstruct: 80 ff 01 00 00 00 98 00 00 00 (Richland, hardline 152 Mara C)
    expect(hex(laSelectRecord(1, 0x98))).toBe('80ff0100000098000000');
    // ScenariosLaHardlineRegistration: 81 8e {2} {8} {1} {9}
    expect(hex(hardlineTeleportRecord(2, 8, 1, 9))).toBe('818e02000000080000000100000009000000');
    expect(hex(hardlineStatusRecord(1))).toBe('6c0100000000000000');
    expect(hex(elevatorFloorRecord(3))).toBe('81400300');
  });
});

describe('session records: server', () => {
  it('reads the world change markers', () => {
    expect(isWorldReset(unhex('8107'))).toBe(true);
    expect(isWorldReset(unhex('8108'))).toBe(false);
    expect(isWorldResetAck(unhex('8108'))).toBe(true);
    expect(isLoadingAreaTransition(unhex('8109'))).toBe(true);
    // "06 0e 00 85 03 00 00": the Loading Area (901); "06 0e 00 01 00 00 00": Richland
    expect(loadWorldDistrict(unhex('060e0085030000aabb'))).toBe(901);
    expect(loadWorldDistrict(unhex('060e0001000000'))).toBe(1);
    expect(loadWorldDistrict(unhex('2e0e0001000000'))).toBeNull();
  });

  it('reads the jack-out and exit records', () => {
    expect(parseExitFinish(unhex('80fd000000000000'))).toBe('quit');
    expect(parseExitFinish(unhex('80fd000000000100'))).toBe('loadingArea');
    expect(parseExitFinish(unhex('80fd000000000101'))).toBe('respawn');
    expect(parseExitFinish(unhex('80fd0000'))).toBeNull();
    // LaHardlineRegistration: 80 fb 02 00 00 00 01 after the booth's "exit to LA"
    expect(parseExitPrompt(unhex('80fb0200000001'))).toEqual({ hardline: 2, toLoadingArea: true });
    expect(parseExitPrompt(unhex('80fb3000000000'))).toEqual({ hardline: 48, toLoadingArea: false });
    // DeathReconstruct: 80 fa 01 00 00 00 98 00 00 00 01
    expect(parseHardlineSync(unhex('80fa010000009800000001'))).toEqual({ logical: 1, hardline: 152, active: true });
  });

  it('reads the hardline status list', () => {
    // BuildHardlineStatus(8, [2]): 6d 08 00 00 00 08 00 01 01 00 00 02 00 00 00 00 (the scenario's expected bytes)
    expect(parseHardlineStatus(unhex('6d080000000800010100000200000000'))).toEqual({ logical: 8, hardlines: [2] });
    expect(parseHardlineStatus(unhex('6d08000000080001000000'))).toEqual({ logical: 8, hardlines: [] });
    const many = [0x6d, 1, 0, 0, 0, 8, 0, 1, 3, 0, ...[48, 49, 300].flatMap((h) => [0, h & 0xff, h >> 8, 0, 0, 0])];
    expect(parseHardlineStatus(new Uint8Array(many))).toEqual({ logical: 1, hardlines: [48, 49, 300] });
    expect(parseHardlineStatus(new Uint8Array(many.slice(0, many.length - 2)))).toBeNull();
  });

  it('reads the elevator panel and ding', () => {
    expect(parseElevatorPanel(unhex('813f03001900'))).toEqual({ sector: 3, region: 25 });
    // BuildElevatorDing(region 26, sector 3)
    expect(parseElevatorDing(unhex('81422a06002200000000' + '1a00' + '0300'))).toEqual({ region: 26, sector: 3 });
    expect(parseElevatorDing(unhex('81422a0600'))).toBeNull();
  });

  it('knows the districts', () => {
    expect(districtByLogical(9)?.map).toBe(17);
    expect(districtOfMetr('resource/worlds/final_world/downtown/dt_world.metr')?.logical).toBe(2);
    expect(districtOfMetr('resource/worlds/final_world/slums_barrens_full.metr')?.key).toBe('slums');
  });
});

// ---------------------------------------------------------------- .hdl (synthetic)
function hdlFile(hardlines: { id: number; pos: number[]; off: number[]; name: number; flags?: number }[]): Uint8Array {
  const out: number[] = [];
  const u32 = (v: number) => out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  const f32 = (v: number) => out.push(...new Uint8Array(new Float32Array([v]).buffer));
  const name = (s: string) => { out.push(s.length); for (const c of s) out.push(c.charCodeAt(0)); };
  u32(0x18faeb0a); out.push(1, 0, 1, 0, 0, 0, 0, 0);
  // schema: a "Next ID" node with a default, as the client files have before the data
  name('Next ID'); u32(1); u32(0); u32(1); u32(2); u32(0);
  // data
  name('Next ID'); u32(1); u32(0); u32(1); u32(2); u32(hardlines.length + 1);
  for (const h of hardlines) {
    u32(1);
    name('Hardline'); u32(6);
    u32(0); u32(1); u32(2); u32(h.id);
    u32(1); u32(1); u32(5); for (let i = 0; i < 16; i++) out.push(i);
    u32(2); u32(1); u32(4); h.pos.forEach(f32);
    u32(3); u32(1); u32(4); h.off.forEach(f32);
    u32(7); u32(1); u32(1); out.push(h.flags ?? 0);
    u32(8); u32(1); u32(2); u32(h.name);
  }
  return new Uint8Array(out);
}

describe('.hdl', () => {
  it('parses hardlines and their arrival spots', () => {
    const net = parseHdl(hdlFile([
      { id: 48, pos: [-6490, 0, -7100], off: [0, 95, -100], name: 0x3800000d },
      { id: 49, pos: [7900, 0, 13795], off: [-100, 95, 0], name: 0x38000015, flags: 2 },
      { id: 154, pos: [100, 0, 100], off: [0, 95, 0], name: 0 },
    ]));
    expect(net.nextId).toBe(4);
    expect(net.hardlines.map((h) => h.id)).toEqual([48, 49, 154]);
    expect(net.hardlines[0].spot).toEqual([-6490, 95, -7200]);
    expect(net.hardlines[1]).toMatchObject({ nameId: 0x38000015, flags: 2, guid: '000102030405060708090a0b0c0d0e0f' });
    // nearest named booth (154 is unnamed: skipped, as the server's Nearest does)
    expect(nearestHardline(net.hardlines, 120, 120)?.id).toBe(48);
    expect(nearestHardline(net.hardlines, 120, 120, false)?.id).toBe(154);
  });

  it('rejects a damaged file', () => {
    const b = hdlFile([{ id: 1, pos: [0, 0, 0], off: [0, 0, 0], name: 1 }]);
    expect(() => parseHdl(b.subarray(0, b.length - 3))).toThrow();
  });
});
