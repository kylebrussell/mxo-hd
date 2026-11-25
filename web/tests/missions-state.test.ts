import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { MissionState } from '../src/game/missions';
import { parseSponsors, storyContacts } from '../src/game/contacts';
import type { ProxyClient, ProxyEvent } from '../src/net/client';

// A stand-in for ProxyClient: records what is sent, replays synthetic server records (mxo-hd's layouts, no captures).
function fakeClient() {
  const listeners = new Set<(e: ProxyEvent) => void>();
  const c = {
    rpcs: [] as { src: 'self'; n: number; bytes: Uint8Array; at: number }[], views: [] as { src: 'self'; bytes: Uint8Array; at: number }[],
    creations: [] as Extract<ProxyEvent, { t: 'creation' }>[], sent: [] as string[], open: true,
    on(f: (e: ProxyEvent) => void) { listeners.add(f); return () => listeners.delete(f); },
    rpc(b: Uint8Array) { c.sent.push(Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ')); },
    server(b: Uint8Array) { c.rpcs.push({ src: 'self', n: 0, bytes: b, at: performance.now() }); for (const l of listeners) l({ t: 'rpc', src: 'self', n: 0, hex: '' }); },
    view(b: Uint8Array) { c.views.push({ src: 'self', bytes: b, at: performance.now() }); for (const l of listeners) l({ t: 'view', src: 'self', hex: '' }); },
    create(e: Extract<ProxyEvent, { t: 'creation' }>) { c.creations.push(e); for (const l of listeners) l(e); },
  };
  return c;
}
const sized = (w: W, s: string) => w.u16(s.length + 1).str(s).u8(0);
const f64 = (w: W, v: number) => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, v, true); return w.raw(new Uint8Array(d.buffer)); };
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('sponsors.xml contacts', () => {
  const xml = `<!-- org - <contact id="9" org="1"/> in a comment -->
<contacts class="Missile.Model.ContactSetting">
  <contact id="1" org="0"
    name="Amber" name-id="0xb4000000"
    face="0x0A001187" />
  <contact id="2000" org="1" name="Tyndall" name-id="0xb4000031" code="tyn" face="0x28000CC0" max-rep="0" intro-text-id="0x6000011A" />
  <contact id="2001" org="2" name="Agent Gray" name-id="0xb4000032" code="gra" face="0x28000DE7" max-rep="0" />
  <contact id="2002" org="3" name="Flood" name-id="0xb4000038" code="flo" face="0x28000DE6" />
  <contact id="2008" org="9" name="Archived Tyndall" name-id="0xDC0000AB" face="0x28000CC0" />
</contacts>`;
  it('parses contacts, ignoring comments', () => {
    const all = parseSponsors(xml);
    expect(all.map((c) => c.id)).toEqual([1, 2000, 2001, 2002, 2008]);
    expect(all[1]).toMatchObject({ org: 1, name: 'Tyndall', nameId: 0xb4000031, portrait: 0x28000cc0, code: 'tyn', introTextId: 0x6000011a, maxRep: 0 });
  });
  it('shows the org contacts the intro mask allows (bit org-1), never the archived copies', () => {
    const all = parseSponsors(xml);
    expect(storyContacts(all, 0x07).map((c) => c.name)).toEqual(['Tyndall', 'Agent Gray', 'Flood']);
    expect(storyContacts(all, 0x01).map((c) => c.name)).toEqual(['Tyndall']);
  });
});

describe('MissionState over a Courier run (synthetic server records)', () => {
  it('follows call, details, accept, phases, goals, dialogue, items, teleport, end and level up', () => {
    const c = fakeClient();
    const s = new MissionState(c as unknown as ProxyClient);
    const txn = s.call(1);
    expect(c.sent.at(-1)).toBe(`80 94 ${(txn & 0xff).toString(16).padStart(2, '0')} ${(txn >> 8).toString(16).padStart(2, '0')} 01`);
    c.server(new W().u8(0x80).u8(0x95).u32(0).u16(txn).u16(2).u8(0).u8(1).u32(2000).u32(0xb4000031).u32(0x28000cc0).bytes());
    c.server(sized(new W().u8(0x80).u8(0x96).u16(txn).u16(0).u16(0x0f).u8(1).u32(2000).u8(0).u8(1), 'Welcome to the Matrix').bytes());
    c.server(sized(new W().u8(0x80).u8(0x96).u16(txn).u16(1).u16(0x0f).u8(1).u32(2000).u8(0).u8(0), 'Courier').bytes());
    c.server(new Uint8Array([0x80, 0x97, txn & 0xff, txn >> 8]));
    expect(s.lastList!.done).toBe(true);
    expect(s.lastList!.entries.map((e) => e.title)).toEqual(['Welcome to the Matrix', 'Courier']);

    s.details(txn, 1, 2);
    const iw = new W().u8(0x80).u8(0x99).u32(0).u16(txn).u16(0x2f).u16(1).u16(0).u8(2).f32(15000).f32(15000);
    for (let i = 0; i < 9; i++) iw.u8(0);
    iw.u32(2000).u32(0xb4000031).u32(0x28000cc0).raw(new Array(22).fill(0));
    c.server(sized(iw, 'Carry a data disk between two Zion couriers.').bytes());
    expect(s.info).toMatchObject({ index: 1, title: 'Courier', description: 'Carry a data disk between two Zion couriers.' });
    expect(s.accept()).toBe(true);
    expect(c.sent.at(-1)).toMatch(/^80 9b/);

    const title = 'Courier', empty = 0x2b + 2 + title.length + 1;
    const acc = new W().u8(0x80).u8(0x9c).u32(0).u16(txn).u16(0x2b).u16(1).u16(3).u8(2).u32(2000).u32(0xb4000031).u32(0x28000cc0).u32(0x26000014).u32(0x28000a70).raw([1, 0, 0]).u16(empty + 3).u16(empty).u8(0);
    sized(acc, title); sized(acc, ''); acc.u16(1).u32(20001);
    c.server(acc.bytes());
    expect(s.active).toMatchObject({ title: 'Courier', instance: 3, templates: [20001], description: 'Carry a data disk between two Zion couriers.' });

    const br = new W().u8(0x80).u8(0xa3).raw([0x30, 0, 1, 0, 0x95, 0x03, 1, 0, 0, 0, 0, 0, 0, 0, 0x3c, 0]);
    [23000, 495, 14000, 23000, 495, 14000].forEach((v) => br.f32(v));
    br.raw([0, 0, 0, 0, 0, 0]);
    c.server(sized(br, 'Leto has a data disk.').bytes());
    const wp = new W().u8(0x80).u8(0x9e).u8(0); f64(wp, 23100); f64(wp, 2545); f64(wp, 14100); wp.raw([1, 0, 0, 0, 0x30, 0x01, 0x50, 0x39]);
    c.server(wp.bytes());
    c.server(sized(new W().u8(0x80).u8(0xa0).u8(1).u16(6).u8(0), 'Talk to Leto').bytes());
    expect(s.phase).toBe(0);
    expect(s.active!.waypoints.get(0)!.door).toBe(0x39500130);
    expect(s.openObjectives().map((o) => o.text)).toEqual(['Talk to Leto']);

    // Leto appears: a friendly mission NPC with the mission key and the Get tracker.
    const pos = f64(f64(f64(new W(), 23200), 2495), 14150).bytes();
    c.create({ t: 'creation', src: 'self', view: 0x31, goid: 599, spawn: 5, name: 'Leto', attrs: { MissionKey: '00030002', TalkActiveTracker: '01', GiverActiveTracker: '01', DontAttack: '01', Position: hex(pos) } });
    const leto = s.npcFor(s.openObjectives()[0])!;
    expect(leto).toMatchObject({ view: 0x31, spawn: 5, name: 'Leto', giver: true, hostile: false, pos: [23200, 2495, 14150] });
    expect(s.actionsFor(leto)).toEqual(['talk', 'get']);

    // A Defeat goal that names nobody: the hostile created since the accept nearest the mission's NPCs (not an ambient
    // mob down the street, not a friendly).
    const at = (x: number, y: number, z: number) => hex(f64(f64(f64(new W(), x), y), z).bytes());
    c.create({ t: 'creation', src: 'self', view: 0x40, goid: 599, spawn: 9, name: 'Lupine Scrapper', attrs: { IsEnemy: '01', Position: at(23300, 495, 14100) } });
    c.create({ t: 'creation', src: 'self', view: 0x41, goid: 599, spawn: 10, name: 'Watchman', attrs: { IsEnemy: '01', Position: at(23250, 2495, 14300) } });
    const kill = { goal: 9, text: 'Kill the simulacrum', state: 0, openedAt: 0, phase: 0 } as Parameters<MissionState['npcFor']>[0];
    expect(s.npcFor(kill)).toMatchObject({ view: 0x41, name: 'Watchman', hostile: true });
    expect(s.npcFor({ ...kill, text: 'Defeat Lupine Scrapper' })).toMatchObject({ view: 0x40 });
    expect(s.npcFor({ ...kill, text: 'Talk to the simulacrum' })).toBeUndefined();
    s.use(leto.view, leto.spawn, 0x09);
    expect(c.sent.at(-1)).toBe('80 c7 31 00 05 00 09 00');

    const dlg = new W().u8(0x80).u8(0xa1).u32(0x2800121f).u32(0).u16(0x14).u32(0).u16(0x14 + 2 + 5).u8(1).u8(0);
    sized(dlg, 'Leto'); sized(dlg, 'Here you go.');
    c.server(dlg.bytes());
    c.server(sized(new W().u8(0x80).u8(0xa0).u8(1).u16(6).u8(1), 'Talk to Leto').bytes());
    c.server(sized(new W().u8(0x80).u8(0xa0).u8(2).u16(6).u8(0), 'Get the data disk from Leto').bytes());
    c.server(new W().u8(0x5e).u16(0x60).u32(6831).u8(0).u16(3).u8(0x82).u8(1).bytes());
    expect(s.dialogue.at(-1)).toMatchObject({ speaker: 'Leto', text: 'Here you go.', phase: 0 });
    expect([...s.active!.items.values()]).toEqual([{ slot: 0x60, goid: 6831, element: 0, instance: 3, key: 2 }]);
    expect(s.openObjectives().map((o) => o.goal)).toEqual([2]);

    // The elevator ride down: the own-view teleport.
    let moved: number[] | null = null;
    s.on((e) => { if (e.t === 'teleport') moved = e.pos; });
    c.view(new W().u16(2).u8(1).u8(0x1c).u8(4).u16(0x395).u16(3).u16(0xffff).u8(0).f32(23050).f32(445).f32(14050).u32(1).bytes());
    expect(moved).toEqual([23050, 445, 14050]);

    // Phase 2 reuses goal ids 1 and 2: new rows in phase 1.
    c.server(sized(br, 'Take the disk to Neris.').bytes());
    c.server(sized(new W().u8(0x80).u8(0xa0).u8(1).u16(6).u8(0), 'Talk to Neris').bytes());
    expect(s.phase).toBe(1);
    expect(s.active!.objectives.get(1)).toMatchObject({ text: 'Talk to Neris', state: 0, phase: 1 });
    c.server(new Uint8Array([0x5f, 0x60, 0x00]));
    expect(s.active!.items.size).toBe(0);

    // The end: 80 a2, the XP gain and total, the info total; a level up from the reward.
    c.server(new W().u8(0x80).u8(0xa2).u8(0).u16(0).u16(0).u32(300).u32(31500).u32(22000).raw([0, 0, 0, 0, 0, 0]).u8(7).bytes());
    c.server(new W().u8(0x80).u8(0xe6).u32(22000).u8(2).raw([0, 0, 0]).bytes());
    c.server(new W().u8(0x80).u8(0xe5).u32(1304500).u32(2).bytes());
    c.server(new W().u8(0x80).u8(0xe4).u32(32500).u32(0).bytes());
    c.view(new W().u16(2).raw([0x02, 0x80, 0x80, 0x83]).u16(560).u8(11).u8(0xd4).u16(230).u16(230).u16(560).u8(0x30).u32(1).u8(2).bytes());
    expect(s.active).toBeNull();
    expect(s.results.at(-1)).toMatchObject({ title: 'Courier', status: 0, exp: 22000, info: 31500, expGain: 22000, expTotal: 1304500, infoTotal: 32500, levels: [11], contactMask: 7 });
    expect(s.steps.map((x) => x.op)).toEqual(expect.arrayContaining(['8095', '8096', '8097', '8099', '809c', '80a3', '809e', '80a0', '80a1', '5e', 'teleport', '5f', '80a2', '80e6', '80e5', '80e4', 'levelUp']));
  });

  it('records a neighbourhood contact met in the world (preview list) and shows it after the org contacts', () => {
    const c = fakeClient();
    const s = new MissionState(c as unknown as ProxyClient);
    s.contacts = parseSponsors('<contact id="47" org="0" name="The Newsie" name-id="0xb400005f" face="0x0A0011B7" /><contact id="2000" org="1" name="Tyndall" name-id="0xb4000031" face="0x28000CC0" />');
    c.server(new W().u8(0x80).u8(0x95).u32(0).u16(0).u16(1).u8(1).u8(0).u32(47).u32(0xb400005f).u32(0x0a0011b7).bytes());
    expect(s.contactList().map((x) => x.name)).toEqual(['Tyndall', 'The Newsie']);
  });

  it('reads records that arrived before it was made (login replay)', () => {
    const c = fakeClient();
    c.rpcs.push({ src: 'self', n: 0, bytes: sized(new W().u8(0x80).u8(0xa0).u8(4).u16(6).u8(0), 'Kill the simulacrum').bytes(), at: 1 });
    const s = new MissionState(c as unknown as ProxyClient);
    expect(s.openObjectives().map((o) => o.text)).toEqual(['Kill the simulacrum']);
  });
});
