import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ABILITY_LINE, ABILITY_STRING, RANGED_LINE, abilityChatChannel, abilityIdFromGoid, abilityIdOf,
  classifyAbilityMessage, formatAbilityMessage, parseAbilityMessage, rangedCasterNotice, rangedOutcome, viralOutcome,
} from '../src/net/ability-message';
import { CHAT_CHANNEL_COLORS } from '../src/ui/uia/chat-colors';
import { CHAT_STREAMS } from '../src/ui/prefs';
import { chatStream } from '../src/ui/readability-prefs';
import { pickRangedTarget, retreatPoint } from '../src/ui/items/ranged';

const INSTALL = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';

/** mxo-hd AbilityMessages.Build, byte for byte. */
function build(stringId: number, toCaster: boolean, ability: number, abilityObject: number, type: number, caster: string, target: string, values: number[]) {
  const out: number[] = [0x81, 0x67];
  const u16 = (v: number) => out.push(v & 0xff, (v >> 8) & 0xff);
  const u32 = (v: number) => out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  const name1At = 0x17, name2At = name1At + 2 + caster.length + 1, valuesAt = name2At + 2 + target.length + 1;
  u16(name1At); u16(name2At); u32(stringId); out.push(toCaster ? 1 : 0); u32(ability); u32(abilityObject); u16(valuesAt);
  out.push(0, type);
  u16(caster.length + 1); for (const c of caster) out.push(c.charCodeAt(0)); out.push(0);
  u16(target.length + 1); for (const c of target) out.push(c.charCodeAt(0)); out.push(0);
  u16(values.length); for (const v of values) u32(v >>> 0);
  return new Uint8Array(out);
}

describe('81 67 ability lines', () => {
  it('reads the viral contest line (FreeCastViralContest.Message)', () => {
    const b = build(ABILITY_LINE.viralDeflect, true, 57, 0, 0x01, 'Itm728053', 'E Pluribus Neo Crusader', [8123, 0, 20511, 0]);
    const m = parseAbilityMessage(b)!;
    expect(m).toMatchObject({ stringId: 0x240000f2, toCaster: true, ability: 57, caster: 'Itm728053', target: 'E Pluribus Neo Crusader', values: [8123, 0, 20511, 0] });
    expect(viralOutcome(b, 57)).toBe('deflect');
    expect(viralOutcome(b, 58)).toBeNull();
    expect(viralOutcome(build(ABILITY_LINE.viralHit, true, 57, 0, 1, 'A', 'B', [3, 0, 1, 0]), 57)).toBe('hit');
  });

  it('other lines and other records are not contest outcomes', () => {
    expect(viralOutcome(build(0x24000001, true, 57, 0, 1, 'A', 'B', []))).toBeNull();
    expect(parseAbilityMessage(new Uint8Array([0x81, 0x68, 0, 0]))).toBeNull();
    const b = build(ABILITY_LINE.viralHit, true, 57, 0, 1, 'A', 'B', [1, 2]);
    expect(parseAbilityMessage(b.subarray(0, b.length - 3))).toBeNull(); // truncated values
  });
});

describe('at-rest ranged contest (mxo-hd PR 1205)', () => {
  it("reads the caster's 81 67 affect / miss lines (generic_free_attacks.py 0x7a0002d5 / 0x7a000217)", () => {
    expect(rangedCasterNotice(build(RANGED_LINE.casterMiss, true, 130, 0, 8, 'CSR', 'Sati', [11183, 0, 27566, 0]))).toEqual({ outcome: 'deflect', ability: 130, name: 'Hindering Shot', target: 'Sati', attack: 11183, defense: 27566 });
    expect(rangedCasterNotice(build(RANGED_LINE.casterHit, true, 454, 0, 8, 'CSR', 'E Pluribus Neo Crusader', [27566, 0, 11183, 0]))).toEqual({ outcome: 'hit', ability: 454, name: 'Deadly Shot', target: 'E Pluribus Neo Crusader', attack: 27566, defense: 11183 });
    expect(rangedCasterNotice(build(RANGED_LINE.casterHit, true, 146, 0, 8, 'CSR', 'A', [5, 0, 3, 0]))?.ability).toBe(146);
  });

  it('ignores other lines', () => {
    expect(rangedCasterNotice(build(RANGED_LINE.casterHit, true, 57, 0, 8, 'CSR', 'Sati', [1, 0, 2, 0]))).toBeNull(); // not a ranged special
    expect(rangedCasterNotice(build(RANGED_LINE.hit, true, 130, 0, 8, 'CSR', 'Sati', [1, 0, 2, 0]))).toBeNull(); // the target's line
    expect(rangedCasterNotice(new Uint8Array([0x2e, 0xc7, 0, 0]))).toBeNull();
  });

  it("reads a player target's 81 67 lines", () => {
    expect(rangedOutcome(build(RANGED_LINE.deflect, false, 130, 0, 1, 'Caster', 'Target', [1, 0, 2, 0]), 130)).toBe('deflect');
    expect(rangedOutcome(build(RANGED_LINE.hit, false, 454, 0, 1, 'Caster', 'Target', [2, 0, 1, 0]), 454)).toBe('hit');
    expect(rangedOutcome(build(RANGED_LINE.hit, false, 454, 0, 1, 'C', 'T', []), 130)).toBeNull();
    expect(rangedOutcome(build(ABILITY_LINE.viralHit, false, 130, 0, 1, 'C', 'T', []))).toBeNull();
  });
});

describe('ranged target choice', () => {
  const me: [number, number, number] = [0, 95, 0];
  const npc = (view: number, x: number, z: number, extra: Partial<{ name: string; dead: boolean; y: number }> = {}) =>
    ({ view, name: extra.name ?? 'Crusader', dead: extra.dead ?? false, pos: [x, extra.y ?? 95, z] as [number, number, number] });

  it('prefers the nearest NPC in the 400–1,300 band over a closer one', () => {
    const t = pickRangedTarget(me, [npc(1, 126, 0), npc(2, 0, 900), npc(3, 600, 0)])!;
    expect(t.npc.view).toBe(3);
    expect(t.inBand).toBe(true);
  });

  it('falls back to the nearest one (to step back from) when the band is empty; skips Agents, the dead and other floors', () => {
    const t = pickRangedTarget(me, [npc(1, 126, 0), npc(2, 50, 0, { name: 'Agent Gray' }), npc(3, 60, 0, { dead: true }), npc(4, 80, 0, { y: 600 })])!;
    expect(t.npc.view).toBe(1);
    expect(t.inBand).toBe(false);
    expect(pickRangedTarget(me, [npc(1, 2000, 0)])).toBeNull();
  });

  it('steps back directly away from the target to the middle of the band', () => {
    const [x, z] = retreatPoint(me, [126, 95, 0], 650, 0);
    expect(x).toBeCloseTo(126 - 650);
    expect(z).toBeCloseTo(0);
    const [x2, z2] = retreatPoint(me, [126, 95, 0], 650, Math.PI / 2);
    expect(Math.hypot(x2 - 126, z2)).toBeCloseTo(650);
  });
});

describe('81 67 client.dll 0x62422050 formatter, 0x621e4b91 ability id, and viewchatsystem 0x62068c74 subtypes', () => {
  it('parses byte 21 onScreen and enforces client.dll bit-26 guard and 0xfff mask in abilityIdOf / abilityIdFromGoid', () => {
    const pkt = build(ABILITY_STRING.damageCaster, true, 0x1000, (0x80000000 | (474 << 10)) >>> 0, 0x07, 'A', 'B', [69, 2]);
    pkt[21] = 1;
    const m = parseAbilityMessage(pkt)!;
    expect(m.onScreen).toBe(true);
    expect(abilityIdOf(m)).toBe(474);
    expect(abilityIdFromGoid((0x84000000 | (57 << 10)) >>> 0)).toBeNull(); // bit 26 set -> not an ability GOID
    expect(abilityIdOf({ ...m, ability: 0x1000, abilityObject: (0x84000000 | (57 << 10)) >>> 0 })).toBeNull();
    expect(abilityIdOf({ ...m, ability: 0x1000, abilityObject: 184 })).toBe(184);
  });

  it('formats %% escapes, %I GetNumberFormatW thousands grouping, %+i sign flags, hex/float specifiers', () => {
    const strMap = new Map<number, string>([
      [0x7c0000f9, "%2s's %1z does %4I damage to you."],
      [0x99000001, 'Debuff %4i%% (%5+i, 0x%6X, %7.1f) on %3s.'],
    ]);
    const resolve = { str: (id: number) => strMap.get(id >>> 0), abilityName: () => 'Logic Barrage 1.0' };
    const big = parseAbilityMessage(build(0x7c0000f9, false, 0x1000, (0x80000000 | (57 << 10)) >>> 0, 0x07, 'Agent Gray', 'WebRunner', [1234, 0]))!;
    expect(formatAbilityMessage(big, resolve)?.text).toBe("Agent Gray's Logic Barrage 1.0 does 1,234 damage to you.");

    const spec = parseAbilityMessage(build(0x99000001, true, 57, 0, 0x08, 'WebRunner', 'Target', [-25, 15, 0x2a, 3]))!;
    expect(formatAbilityMessage(spec, resolve)?.text).toBe('Debuff -25% (+15, 0x2A, 3.0) on Target.');
  });

  it('maps viewchatsystem.cpp 0x62068c74 wire subtype bytes (including important and loot) to System-pane colormap entries', () => {
    expect(abilityChatChannel(0)).toBe('system');
    expect(abilityChatChannel(1)).toBe('important');
    expect(abilityChatChannel(2)).toBe('important');
    expect(abilityChatChannel(3)).toBe('important');
    expect(abilityChatChannel(6)).toBe('combat_got');
    expect(abilityChatChannel(7)).toBe('combat_hit');
    expect(abilityChatChannel(8)).toBe('ability');
    expect(abilityChatChannel(9)).toBe('loot');
    expect(abilityChatChannel(12)).toBe('system');
    for (const t of [0, 1, 6, 7, 8, 9]) {
      const ch = abilityChatChannel(t);
      expect(CHAT_CHANNEL_COLORS[ch]).toBeTruthy();
      expect(CHAT_STREAMS.find((s) => s.id === chatStream(ch))?.panel).toBe('system');
    }
    const imp = parseAbilityMessage(build(0x7c0000e6, true, 184, 0, 1, 'A', 'A', [15]))!;
    expect(classifyAbilityMessage(imp)).toBe('important');
    const loot = parseAbilityMessage(build(0x7c0000e6, true, 184, 0, 9, 'A', 'A', [15]))!;
    expect(classifyAbilityMessage(loot)).toBe('loot');
  });

  it.skipIf(!existsSync(INSTALL))('formats real install stringtable_client ability templates with zero leftover % tokens', async () => {
    const { AssetStore } = await import('../src/assets');
    const { NodeFS } = await import('../tools/nodefs');
    const { parseSta, STA } = await import('../src/ui/install/sta');
    const store = await AssetStore.open(new NodeFS(INSTALL));
    const st = parseSta(await store.read(STA.client));
    const resolve = { str: (id: number) => st.get(id >>> 0), abilityName: (id: number) => `Ability${id}` };
    const cases: [number, number, number[], string][] = [
      [0x7c0000e6, 184, [15, 0], 'Your movement speed increases by 15 percent!'],
      [0x7a00014f, 62, [0], 'You have refreshed your already running Ability62 ability.'],
      [0x7c0000fa, 57, [1234, 0], 'Your Ability57 does 1,234 damage to TargetNpc.'],
      [0x7c0000f9, 57, [19, 0], "WebRunner's Ability57 does 19 damage to you."],
      [0x7c00000c, 77, [65, 0], 'Your Ability77 has restored 65 health to yourself.'],
      [0x240000f1, 57, [100, 0, 50, 0], 'WebRunner hit TargetNpc with a Ability57 attack.'],
      [0x240000f2, 57, [50, 0, 100, 0], "TargetNpc deflected WebRunner's Ability57 attack."],
      [0xc6002776, 184, [0], 'Ability184 may not be used while you are affected by the combat state.'],
    ];
    for (const [id, abId, values, expected] of cases) {
      const m = parseAbilityMessage(build(id, true, abId, 0, 0x08, 'WebRunner', 'TargetNpc', values))!;
      const out = formatAbilityMessage(m, resolve);
      expect(out?.text, `string 0x${id.toString(16)}`).toBe(expected);
      expect(out?.text).not.toMatch(/%[0-9a-zA-Z]/);
    }
  });
});
