import { describe, expect, it } from 'vitest';
import {
  BUDDY_CODE, BUDDY_OFFLINE, BUDDY_ONLINE, applyBuddyRecord, applyIgnoreRecord, buddyMenu, buddyText, buddyTree, ignoreRefusal,
  tellPrefill, type BuddyMap, type IgnoreMap,
} from '../src/ui/parity/buddy-list';
import { HudState } from '../src/ui/state';

const none = () => false;

describe('buddy list results (client.dll 0x62255800, 0x62256590, 0x62251bf4)', () => {
  it('lists the login entries silently and prints Added ... to Contacts for an add', () => {
    const m: BuddyMap = new Map();
    expect(applyBuddyRecord(m, { kind: 'status', handle: 'Neo', code: BUDDY_CODE.listedOnline }, none)).toEqual([]);
    expect(applyBuddyRecord(m, { kind: 'status', handle: 'Tank', code: BUDDY_CODE.listedOffline }, none)).toEqual([]);
    expect(m.get('Neo')).toEqual({ online: true, status: BUDDY_ONLINE });
    expect(m.get('Tank')).toEqual({ online: false, status: BUDDY_OFFLINE });
    expect(applyBuddyRecord(m, { kind: 'status', handle: 'Mouse', code: BUDDY_CODE.added }, none)).toEqual(['Added Mouse to Contacts.']);
    expect(m.get('Mouse')?.status).toBe(BUDDY_OFFLINE);
  });
  it('refuses an add without changing the list', () => {
    const m: BuddyMap = new Map();
    expect(applyBuddyRecord(m, { kind: 'status', handle: 'Nobody', code: 0x0e000041 }, none)).toEqual(['Failed to add Nobody to group Contacts.']);
    expect(applyBuddyRecord(m, { kind: 'status', handle: 'GM', code: BUDDY_CODE.adminRefused }, none)[0]).toMatch(/^Failed to add GM to group Contacts\.  Administrative users/);
    expect(m.size).toBe(0);
  });
  it('prints presence only on a change, for a listed and un-ignored handle', () => {
    const m: BuddyMap = new Map([['Neo', { online: false, status: BUDDY_OFFLINE }]]);
    expect(applyBuddyRecord(m, { kind: 'online', handle: 'Neo', quiet: false }, none)).toEqual(['Neo is in The Matrix.']);
    expect(applyBuddyRecord(m, { kind: 'online', handle: 'Neo', quiet: false }, none)).toEqual([]);
    expect(applyBuddyRecord(m, { kind: 'offline', handle: 'Neo' }, none)).toEqual(['Neo is offline.']);
    expect(applyBuddyRecord(m, { kind: 'online', handle: 'Neo', quiet: true }, none)).toEqual([]);
    expect(m.get('Neo')?.online).toBe(true);
    expect(applyBuddyRecord(m, { kind: 'offline', handle: 'Neo' }, () => true)).toEqual([]);
    expect(m.get('Neo')?.online).toBe(false);
    expect(applyBuddyRecord(m, { kind: 'online', handle: 'Stranger', quiet: false }, none)).toEqual([]);
    expect(m.has('Stranger')).toBe(false);
  });
  it('removes on a success for a listed handle, else says it failed', () => {
    const m: BuddyMap = new Map([['Neo', { online: true, status: BUDDY_ONLINE }]]);
    expect(applyBuddyRecord(m, { kind: 'removed', handle: 'Neo', code: 0x0e000068 }, none)).toEqual(['Failed to remove Neo from group contact list.']);
    expect(m.has('Neo')).toBe(true);
    expect(applyBuddyRecord(m, { kind: 'removed', handle: 'Neo', code: BUDDY_CODE.added }, none)).toEqual(['Removed Neo from contact list.']);
    expect(m.has('Neo')).toBe(false);
    expect(applyBuddyRecord(m, { kind: 'removed', handle: 'Neo', code: BUDDY_CODE.added }, none)).toEqual(['Failed to remove Neo from group contact list.']);
  });
  it('uses the install strings when they are there', () => {
    const str = (id: number) => (id === 0xaa00004d ? '%s entered.' : undefined);
    const m: BuddyMap = new Map([['Neo', { online: false, status: BUDDY_OFFLINE }]]);
    expect(applyBuddyRecord(m, { kind: 'online', handle: 'Neo', quiet: false }, none, str)).toEqual(['Neo entered.']);
    expect(buddyText(0xaa00002b, undefined, 'A', 'B')).toBe('Added A to B.');
  });
});

describe('ignore results (0x62255bb0, 0x6225aac4) and the local refusals (0x62253cf0)', () => {
  it('ignores with "Ignoring %s." and keeps the login entries silent', () => {
    const ign: IgnoreMap = new Map(), b: BuddyMap = new Map();
    expect(applyIgnoreRecord(ign, b, { add: true, handle: 'Smith', code: BUDDY_CODE.ignoreStored })).toEqual([]);
    expect(applyIgnoreRecord(ign, b, { add: true, handle: 'Brown', code: BUDDY_CODE.added })).toEqual(['Ignoring Brown.']);
    expect([...ign.values()]).toEqual(['Smith', 'Brown']);
    expect(applyIgnoreRecord(ign, b, { add: true, handle: 'Jones', code: 0x0e000041 })).toEqual(['Failed to ignore Jones.']);
    expect(applyIgnoreRecord(ign, b, { add: true, handle: '', code: 0x0e000041 })).toEqual(['Failed to add player to ignore list.']);
    expect(ign.has('jones')).toBe(false);
  });
  it('un-ignores a buddy and prints its presence again', () => {
    const ign: IgnoreMap = new Map([['neo', 'Neo'], ['smith', 'Smith']]);
    const b: BuddyMap = new Map([['Neo', { online: true, status: BUDDY_ONLINE }]]);
    expect(applyIgnoreRecord(ign, b, { add: false, handle: 'Neo', code: BUDDY_CODE.added })).toEqual(['Un-ignoring Neo.', 'Neo is in The Matrix.']);
    expect(b.get('Neo')).toEqual({ online: true, status: BUDDY_ONLINE });
    expect(applyIgnoreRecord(ign, b, { add: false, handle: 'Smith', code: BUDDY_CODE.added })).toEqual(['Un-ignoring Smith.']);
    expect(applyIgnoreRecord(ign, b, { add: false, handle: 'Smith', code: BUDDY_CODE.added })).toEqual(['Failed to remove Smith from group Ignore.']);
  });
  it('refuses yourself and a handle already ignored', () => {
    const ign: IgnoreMap = new Map([['smith', 'Smith']]);
    expect(ignoreRefusal('webrunner', 'WebRunner', ign)).toBe("You can't ignore yourself!");
    expect(ignoreRefusal('SMITH', 'WebRunner', ign)).toBe('SMITH is already on ignore list.');
    expect(ignoreRefusal('Brown', 'WebRunner', ign)).toBeNull();
  });
});

describe('the Buddy List tree and menu (0x62060af0, 0x62061310)', () => {
  it('always has Online, Offline and Ignore, each sorted, an ignored buddy only under Ignore', () => {
    const b: BuddyMap = new Map([['tank', { online: false }], ['Neo', { online: true }], ['Apoc', { online: true }], ['Switch', { online: true }]]);
    const ign: IgnoreMap = new Map([['switch', 'Switch'], ['brown', 'Brown']]);
    const t = buddyTree(b, ign);
    expect(t.map((g) => [g.name, g.type, g.rows.map((r) => r.handle)])).toEqual([
      ['Online', 1, ['Apoc', 'Neo']], ['Offline', 3, ['tank']], ['Ignore', 2, ['Brown', 'Switch']],
    ]);
    expect(buddyTree(new Map(), new Map()).map((g) => g.rows.length)).toEqual([0, 0, 0]);
  });
  it('offers Tell / Ignore / Remove online, Ignore / Remove offline, Un-Ignore under Ignore', () => {
    const acts = (g: 1 | 2 | 3, h: string | null, i = false) => buddyMenu(g, h, i).map((x) => `${x.action}:${x.fourcc}`);
    expect(acts(1, 'Neo')).toEqual(['tell:ChBr', 'ignore:ChIP', 'remove:ChRP']);
    expect(acts(1, 'Neo', true)).toEqual(['tell:ChBr', 'unignore:ChIP', 'remove:ChRP']);
    expect(acts(3, 'Tank')).toEqual(['ignore:ChIP', 'remove:ChRP']);
    expect(acts(2, 'Smith', true)).toEqual(['unignore:ChIP']);
    expect(acts(1, null)).toEqual(['removeGroup:ChRG']);
    expect(acts(3, null)).toEqual([]);
    expect(tellPrefill('Neo')).toBe('/t Neo ');
  });
});

describe('HudState prints the stock lines from the records', () => {
  const sized = (s: string) => [s.length + 1, 0, ...[...s].map((c) => c.charCodeAt(0)), 0];
  const fake = () => ({ creations: [], rpcs: [], on: () => () => {} }) as any;
  it('add, came online, ignore, went offline, un-ignore', () => {
    const st = new HudState(fake());
    const h = sized('SOE+MXO+Recursion+Trinity');
    const rec = (...b: number[]) => st.onRpc(new Uint8Array(b), 0);
    rec(0x80, 0xd7, 0x08, 0x00, 0x84, 0, 0, 0x8e, ...h);
    rec(0x80, 0xde, 0x05, 0x00, 0x00, ...h);
    rec(0x80, 0xe1, 0x08, 0x00, 0x84, 0, 0, 0x8e, ...h);
    rec(0x80, 0xdf, 0x04, 0x00, ...h);
    rec(0x80, 0xe3, 0x08, 0x00, 0x84, 0, 0, 0x8e, ...h);
    expect(st.chat.map((c) => c.line.text)).toEqual(['Added Trinity to Contacts.', 'Trinity is in The Matrix.', 'Ignoring Trinity.', 'Un-ignoring Trinity.', 'Trinity is offline.']);
  });
});
