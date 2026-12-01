import { describe, expect, it } from 'vitest';
import { HudState, PVP_FLAG } from '../src/ui/state';
import { pvpToggleRecord, stuckRecord } from '../src/net/game';
import { runCommand, type CommandHost } from '../src/ui/s8social/commands';
import type { ProxyClient, ProxyEvent } from '../src/net/client';

// Synthetic bytes only: the records are hds RpcManager's 81 9e (PvpFlag.ProcessToggle) and 81 55 (ClientActionsHandler.Stuck).
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const u32 = (n: number) => new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
const hexU32 = (n: number) => hex(u32(n)).replace(/ /g, '');

function fakeHud() {
  const listeners = new Set<(e: ProxyEvent) => void>();
  const client = { open: true, creations: [], rpcs: [], views: [],
    on(f: (e: ProxyEvent) => void) { listeners.add(f); return () => listeners.delete(f); }, rpc() {} } as unknown as ProxyClient;
  return new HudState(client);
}
const ownCreation = (flags: number) => ({ t: 'creation', src: 'self', view: 2, goid: 0, spawn: 1, name: 'WebRunner', attrs: { ConditionStateFlags: hexU32(flags) } }) as Extract<ProxyEvent, { t: 'creation' }>;

describe('/pvp and /stuck', () => {
  it('sends the bare records', () => {
    expect(hex(pvpToggleRecord())).toBe('81 9e');
    expect(hex(stuckRecord())).toBe('81 55');
    const sent: string[] = [];
    const strings: Record<number, string> = { 0x7a000295: '/pvp', 0x3a000052: '/stuck' };
    const h = { rpc: (b: Uint8Array) => sent.push(hex(b)), sys: () => {}, str: (id: number) => strings[id], afk: { on: false } } as unknown as CommandHost;
    expect(runCommand('/pvp', h)).toBe(true);
    expect(runCommand('/stuck', h)).toBe(true);
    expect(sent).toEqual(['81 9e', '81 55']);
  });

  it('announces own PvP flag changes after the own view is created, not the baseline', () => {
    const hud = fakeHud();
    const flips: boolean[] = [];
    hud.onPvpFlag((on) => flips.push(on));
    // A world entry already flagged (a PvP server above the safe level): the baseline, no line.
    hud.onCreation(ownCreation(PVP_FLAG | 0x00100000));
    expect(hud.self).toMatchObject({ pvp: true, conditions: PVP_FLAG | 0x00100000 });
    expect(flips).toEqual([]);
    // Other bits change: no line.
    hud.onSelfAttrs({ ConditionStateFlags: u32(PVP_FLAG) });
    expect(flips).toEqual([]);
    // The respawn heal clears it, the next fight sets it again.
    let changes = 0;
    hud.on(() => changes++);
    hud.onSelfAttrs({ ConditionStateFlags: u32(0) });
    hud.onSelfAttrs({ ConditionStateFlags: u32(0) });
    hud.onSelfAttrs({ ConditionStateFlags: u32(PVP_FLAG) });
    expect(flips).toEqual([false, true]);
    expect(changes).toBe(2);
    // An update without the attribute leaves it alone.
    hud.onSelfAttrs({ Health: new Uint8Array([100, 0]) });
    expect(hud.self.pvp).toBe(true);
    // A new world: the creation is a new baseline, silent.
    hud.onCreation(ownCreation(0));
    expect(hud.self.pvp).toBe(false);
    expect(flips).toEqual([false, true]);
  });

  it('says nothing for updates before the own view exists', () => {
    const hud = fakeHud();
    const flips: boolean[] = [];
    hud.onPvpFlag((on) => flips.push(on));
    hud.onSelfAttrs({ ConditionStateFlags: u32(PVP_FLAG) });
    expect(flips).toEqual([]);
    expect(hud.self.pvp).toBe(true);
  });
});
