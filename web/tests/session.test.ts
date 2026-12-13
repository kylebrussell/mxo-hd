import { describe, expect, it } from 'vitest';
import { GameSession, type LoadWorld, type SessionHost } from '../src/game/session';
import { hex, unhex } from '../src/net/protocol';

const str = (s: string) => [s.length + 1, 0, ...Array.from(s, (c) => c.charCodeAt(0)), 0];
/** 06 0e 00 <district u32> <sim time> 01 <weather u16> <path> <env>, as the live server sent it. */
const load = (district: number, path: string) =>
  new Uint8Array([0x06, 0x0e, 0x00, district & 0xff, district >> 8, 0, 0, 0x8c, 0xfb, 0x32, 0x42, 0x01, 0x44, 0x00, ...str(path), ...str('bluesky2')]);

function harness() {
  const sent: string[] = [];
  const steps: string[] = [];
  const logs: string[] = [];
  let t = 0;
  const host: SessionHost = {
    send: (b) => sent.push(hex(b)),
    log: (s) => logs.push(s),
    unloadWorld: async (why) => { steps.push('unload ' + why); await new Promise((r) => setTimeout(r, 5)); steps.push('unloaded'); },
    loadWorld: async (w: LoadWorld) => { steps.push(`load ${w.metr.split('/').pop()} ${w.district}${w.loadingArea ? ' LA' : ''}`); },
    leaveWorld: (why) => { steps.push('leave ' + why); },
    exitPrompt: (p) => steps.push(`prompt ${p.hardline} ${p.toLoadingArea}`),
    elevatorPanel: (p) => steps.push(`panel ${p.sector}/${p.region}`),
    elevatorDing: (d) => steps.push(`ding ${d.region}`),
  };
  const s = new GameSession(host, { now: () => t });
  return { s, sent, steps, logs, host, advance: (ms: number) => { t += ms; } };
}

describe('session lifecycle', () => {
  it('follows a hardline trip: 81 8e, 81 07 -> 81 08, unload, then the new 06 loads after the unload', async () => {
    const { s, sent, steps } = harness();
    s.entered();
    expect(s.travel({ logical: 1, hardline: 48 }, { logical: 2, hardline: 7 })).toBe(true);
    expect(sent).toEqual(['818e30000000010000000700000002000000']);
    s.onRpc(unhex('8107'));
    expect(sent[1]).toBe('810800000000');
    expect(s.phase).toBe('changing');
    s.onRpc(unhex('8108'));
    s.onRpc(load(2, 'resource/worlds/final_world/downtown/dt_world.metr'));
    expect(s.phase).toBe('loading');
    await s.settled();
    expect(steps).toEqual(['unload travel', 'unloaded', 'load dt_world.metr 2']);
    expect(s.phase).toBe('world');
    expect(s.loads.map((l) => l.district)).toEqual([2]);
  });

  it('returns to the world when the 06 load throws, so jack-out is available', async () => {
    const { s, host, logs } = harness();
    host.loadWorld = async () => { throw new Error('metr missing'); };
    s.entered();
    s.travel({ logical: 1, hardline: 48 }, { logical: 2, hardline: 7 });
    s.onRpc(unhex('8107'));
    s.onRpc(load(2, 'resource/worlds/final_world/downtown/dt_world.metr'));
    expect(s.phase).toBe('loading');
    await s.settled();
    expect(s.phase).toBe('world');
    expect(logs).toContain('session: metr missing');
    expect(logs.filter((l) => l === 'session: metr missing')).toHaveLength(1);
  });

  it('respawns through the Loading Area and leaves it at a hardline', async () => {
    const { s, sent, steps } = harness();
    s.entered();
    sent.push(hex(unhex('814c'))); // the HUD's respawn button
    s.onRpc(unhex('80fa010000003100000001'));
    s.onRpc(unhex('80fd000000000101'));
    expect(sent.at(-1)).toBe('80fe01');
    s.onRpc(unhex('8107'));
    s.onRpc(unhex('8109'));
    s.onRpc(load(901, 'resource/worlds/loading_area/la.metr'));
    s.onRpc(unhex('6d010000000800010200003000000000003100000000'));
    await s.settled();
    expect(s.phase).toBe('loadingArea');
    expect(s.synced).toEqual({ logical: 1, hardline: 49 });
    expect(s.hardlines.get(1)).toEqual([48, 49]);
    expect(steps).toEqual(['unload respawn', 'unloaded', 'load la.metr 901 LA']);
    expect(s.travel({ logical: 1, hardline: 1 }, { logical: 1, hardline: 2 })).toBe(false); // not from the LA
    expect(s.leaveLoadingArea({ logical: 1, hardline: 48 })).toBe(true);
    expect(sent.at(-1)).toBe('80ff0100000030000000');
    s.onRpc(unhex('8107'));
    s.onRpc(load(1, 'resource/worlds/final_world/slums_barrens_full.metr'));
    await s.settled();
    expect(s.phase).toBe('world');
  });

  it('jacks out: 80 fc 02, the 30 s timer, 80 fd -> 80 fe 00 once, then leaves', async () => {
    const { s, sent, steps, advance } = harness();
    s.entered();
    expect(s.jackOut()).toBe(true);
    expect(sent).toEqual(['80fc02']);
    advance(12000);
    expect(s.jackoutLeft()).toBeCloseTo(18, 5);
    advance(18000);
    s.onRpc(unhex('80fd000000000000'));
    s.onRpc(unhex('80fd000000000000')); // the server's echo after our 80 fe 00
    await s.settled();
    expect(sent).toEqual(['80fc02', '80fe00']);
    expect(steps).toEqual(['leave jack-out']);
    expect(s.phase).toBe('leaving');
    expect(s.jackout).toEqual({ startedAt: 0, finishedAt: 30000 });
  });

  it('returns to idle when leaveWorld throws after the jack-out finish', async () => {
    const { s, host, logs } = harness();
    host.leaveWorld = () => { throw new Error('session already closed'); };
    s.entered();
    s.jackOut();
    s.onRpc(unhex('80fd000000000000'));
    expect(s.phase).toBe('leaving');
    await s.settled();
    expect(s.phase).toBe('idle');
    expect(logs).toContain('session: session already closed');
    expect(logs.filter((l) => l === 'session: session already closed')).toHaveLength(1);
  });

  it("answers a booth's prompts", async () => {
    const { s, sent, steps } = harness();
    s.entered();
    s.onRpc(unhex('80fb0200000001'));
    expect(steps).toEqual(['prompt 2 true']);
    expect(s.confirmExit()).toBe(true);
    expect(sent).toEqual(['80fc01']);
    s.onRpc(unhex('80fd000000000100'));
    expect(sent.at(-1)).toBe('80fe01');
    s.onRpc(unhex('8107'));
    await s.settled();
    expect(steps.at(-1)).toBe('unloaded');
    expect(steps).toContain('unload loadingArea');
    // jack out at a hardline: no 30 s wait
    const h = harness();
    h.s.entered();
    h.s.onRpc(unhex('80fb3000000000'));
    h.s.confirmExit();
    h.s.onRpc(unhex('80fd000000000000'));
    await h.s.settled();
    expect(h.sent).toEqual(['80fc00', '80fe00']);
    expect(h.steps).toEqual(['prompt 48 false', 'leave jack-out']);
  });

  it('runs an elevator panel', () => {
    const { s, sent, steps } = harness();
    s.entered();
    expect(s.pickFloor(2)).toBe(false); // no panel yet
    s.onRpc(unhex('813f03001900'));
    expect(s.pickFloor(2)).toBe(true);
    expect(sent).toEqual(['81400200']);
    s.onRpc(unhex('81422a060022000000001a000300'));
    expect(steps).toEqual(['panel 3/25', 'ding 26']);
    expect(s.panel).toBeNull();
  });

  it('ignores a 06 outside a world change and an 81 07 before entering', async () => {
    const { s, sent, steps } = harness();
    s.onRpc(unhex('8107'));
    expect(sent).toEqual([]);
    s.entered();
    s.onRpc(load(1, 'resource/worlds/final_world/slums_barrens_full.metr'));
    await s.settled();
    expect(steps).toEqual([]);
    expect(s.phase).toBe('world');
  });

  it('drops the self views the server sends between an 81 07 and its 06, and after 80 fe 00', async () => {
    const { s } = harness();
    s.entered();
    expect(s.acceptsViews()).toBe(true);
    s.travel({ logical: 2, hardline: 7 }, { logical: 1, hardline: 152 });
    s.onRpc(unhex('8107'));
    // Seen live: the observer's and an NPC's creation 71 ms after the 81 07, under the old transport's view ids.
    expect(s.acceptsViews()).toBe(false);
    s.onRpc(load(1, 'resource/worlds/final_world/slums_barrens_full.metr'));
    expect(s.phase).toBe('loading');
    expect(s.acceptsViews()).toBe(true); // the new world's creations come after our 05
    await s.settled();
    s.onRpc(unhex('80fd000000000000')); // a jack-out's finish
    expect(s.phase).toBe('leaving');
    expect(s.acceptsViews()).toBe(false);
  });

  it('a load that finishes after the unload is discarded, never adopted by the next world', async () => {
    const { s } = harness();
    s.entered();
    const adopted: string[] = [], destroyed: string[] = [];
    /** What play.ts does with a token: a GPU result of a stale world is destroyed. */
    const finish = (tok: ReturnType<GameSession['token']>, what: string) => { if (tok.stale()) destroyed.push(what); else adopted.push(what); };
    let release!: () => void;
    const slow = new Promise<void>((r) => { release = r; });
    const t1 = s.token();
    const pending = slow.then(() => finish(t1, 'slums sector 915 statics'));
    finish(s.token(), 'slums sector 914 statics'); // finished in its own world
    s.travel({ logical: 1, hardline: 152 }, { logical: 2, hardline: 7 });
    s.onRpc(unhex('8107'));
    s.onRpc(load(2, 'resource/worlds/final_world/downtown/dt_world.metr'));
    await s.settled();
    release(); await pending;
    finish(s.token(), 'downtown sector 38 statics');
    expect(adopted).toEqual(['slums sector 914 statics', 'downtown sector 38 statics']);
    expect(destroyed).toEqual(['slums sector 915 statics']);
    // Every unload of the host bumps it too (character select, logout), and a token never comes back to life.
    const t2 = s.token();
    s.bumpGeneration();
    expect(t2.stale()).toBe(true);
    expect(t1.stale()).toBe(true);
  });
});
