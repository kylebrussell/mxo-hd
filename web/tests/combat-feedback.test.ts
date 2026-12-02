import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ABILITY_STRING, abilityIdFromGoid, abilityIdOf, classifyAbilityMessage,
  formatAbilityMessage, parseAbilityMessage,
} from '../src/net/ability-message';
import {
  EXP_GAIN_REASONS, INFO_DELTA_REASONS, REFUSAL_STRING_IDS,
  formatAbilityRefusal, formatExpGain, formatInfoDelta,
} from '../src/net/combat-feedback';
import { forwardCombatLogToSystem } from '../src/ui/uia/combat-panels';
import { CHAT_CHANNEL_COLORS } from '../src/ui/uia/chat-colors';
import { createCore } from '../src/ui/core';
import { NodeFS } from '../tools/nodefs';
import { AssetStore } from '../src/assets';
import { parseSta, STA } from '../src/ui/install/sta';

function build8167(o: {
  stringId: number; toCaster?: boolean; ability: number; abilityObject?: number;
  type: number; caster: string; target: string; values?: number[] | null;
}) {
  const c = [...o.caster].map((x) => x.charCodeAt(0));
  const t = [...o.target].map((x) => x.charCodeAt(0));
  const name1At = 0x17;
  const name2At = name1At + 2 + c.length + 1;
  const hasValues = o.values !== null;
  const values = o.values ?? [];
  const valuesAt = hasValues ? name2At + 2 + t.length + 1 : 0;
  const total = hasValues ? valuesAt + 2 + values.length * 4 : name2At + 2 + t.length + 1;
  const b = new Uint8Array(total);
  const v = new DataView(b.buffer);
  b[0] = 0x81; b[1] = 0x67;
  v.setUint16(2, name1At, true);
  v.setUint16(4, name2At, true);
  v.setUint32(6, o.stringId >>> 0, true);
  b[10] = o.toCaster ? 1 : 0;
  v.setUint32(11, o.ability >>> 0, true);
  v.setUint32(15, (o.abilityObject ?? 0) >>> 0, true);
  v.setUint16(19, valuesAt, true);
  b[21] = 0; b[22] = o.type;
  v.setUint16(name1At, c.length + 1, true); b.set(c, name1At + 2);
  v.setUint16(name2At, t.length + 1, true); b.set(t, name2At + 2);
  if (hasValues) {
    v.setUint16(valuesAt, values.length, true);
    values.forEach((n, i) => v.setInt32(valuesAt + 2 + i * 4, n, true));
  }
  return b;
}

function build80ba(ability: number, error: number, isDeficit = 0) {
  const b = new Uint8Array(19);
  const v = new DataView(b.buffer);
  b[0] = 0x80; b[1] = 0xba;
  v.setUint32(2, ability >>> 0, true);
  b[6] = 0x6b;
  v.setUint32(7, error >>> 0, true);
  v.setUint32(11, isDeficit >>> 0, true);
  return b;
}

function build80e7(delta: number, reason: number) {
  const b = new Uint8Array(14);
  const v = new DataView(b.buffer);
  b[0] = 0x80; b[1] = 0xe7;
  v.setBigInt64(2, BigInt(delta), true);
  v.setUint32(10, reason >>> 0, true);
  return b;
}

function build80e6(gain: number, reason: number) {
  const b = new Uint8Array(10);
  const v = new DataView(b.buffer);
  b[0] = 0x80; b[1] = 0xe6;
  v.setUint32(2, gain >>> 0, true);
  b[6] = reason & 0xff;
  return b;
}

describe('81 67 SERVER_ABILITY_MESSAGE parsing and stock formatting', () => {
  const names: Record<number, string> = {
    12: 'Hyper-Speed',
    77: 'Repair RSI',
    180: 'Plague Zone 2.0',
    350: 'Logic Barrage',
    1061: 'Soldier Upgrade',
  };
  const strings = new Map<number, string>([
    [0x7a00003c, 'You are no longer %4z.'],
    [0x01000201, 'Stunned'],
    [0x5e000050, 'You Delete %2s %4o upgrade!'],
  ]);
  const resolve = {
    str: (id: number) => strings.get(id >>> 0),
    abilityName: (id: number) => names[id] ?? `ability ${id}`,
    objectName: (g: number) => `item ${g}`,
  };

  it('parses retail kill lines with valuesAt = 0 (DuelPackets.BuildKillLine)', () => {
    const pkt = build8167({
      stringId: ABILITY_STRING.killNotice,
      toCaster: false,
      ability: 0x1000,
      type: 0x08,
      caster: 'f1rewa11',
      target: 'AfterWhoruNeo',
      values: null,
    });
    const m = parseAbilityMessage(pkt)!;
    expect(m).not.toBeNull();
    expect(m.values).toEqual([]);
    const out = formatAbilityMessage(m, resolve)!;
    expect(out.text).toBe('AfterWhoruNeo was just killed by f1rewa11.');
    expect(out.channel).toBe('combat');
    expect(out.floater).toBeUndefined();
  });

  it('extracts ability ids from both type 0x07 GOID and type 0x08/0x00 ability fields', () => {
    const goid = (0x80000000 | (180 << 10)) >>> 0;
    expect(abilityIdFromGoid(goid)).toBe(180);
    expect(abilityIdFromGoid(0x000009c1)).toBeNull();

    const dmg = parseAbilityMessage(build8167({
      stringId: ABILITY_STRING.damageCaster,
      toCaster: true,
      ability: 0x1000,
      abilityObject: goid,
      type: 0x07,
      caster: 'WebRunner',
      target: 'Zombie Lurch',
      values: [69, 2],
    }))!;
    expect(abilityIdOf(dmg)).toBe(180);
    const out = formatAbilityMessage(dmg, resolve)!;
    expect(out).toEqual({
      text: 'Your Plague Zone 2.0 does 69 damage to Zombie Lurch.',
      channel: 'combat_hit',
      floater: { kind: 'outgoing', text: '69', targetName: 'Zombie Lurch', isSelf: false, amount: 69 },
    });
  });

  it('formats incoming damage, viral hit/deflect, heals, state end, counter upgrade, buff refresh, and out-of-combat refusal', () => {
    const incoming = formatAbilityMessage(parseAbilityMessage(build8167({
      stringId: ABILITY_STRING.damageTarget,
      toCaster: false,
      ability: 0x1000,
      abilityObject: (0x80000000 | (350 << 10)) >>> 0,
      type: 0x07,
      caster: 'Agent Smith',
      target: 'WebRunner',
      values: [42, 0],
    }))!, resolve)!;
    expect(incoming.text).toBe("Agent Smith's Logic Barrage does 42 damage to you.");
    expect(incoming.channel).toBe('combat_got');
    expect(incoming.floater).toEqual({ kind: 'incoming', text: '42', targetName: 'WebRunner', isSelf: true, amount: 42 });

    const deflect = formatAbilityMessage(parseAbilityMessage(build8167({
      stringId: ABILITY_STRING.viralDeflect,
      toCaster: true,
      ability: 350,
      type: 0x08,
      caster: 'WebRunner',
      target: 'Zombie Lurch',
      values: [40, 0, 55, 0],
    }))!, resolve)!;
    expect(deflect.text).toBe("Zombie Lurch deflected WebRunner's Logic Barrage attack.");
    expect(deflect.channel).toBe('combat_miss');
    expect(deflect.floater).toEqual({ kind: 'miss', text: 'deflect', targetName: 'Zombie Lurch', isSelf: false });

    const heal = formatAbilityMessage(parseAbilityMessage(build8167({
      stringId: ABILITY_STRING.healSelf,
      toCaster: true,
      ability: 0x1000,
      abilityObject: (0x80000000 | (77 << 10)) >>> 0,
      type: 0x07,
      caster: 'WebRunner',
      target: 'WebRunner',
      values: [85, 0],
    }))!, resolve)!;
    expect(heal.text).toBe('Your Repair RSI has restored 85 health to yourself.');
    expect(heal.channel).toBe('ability');
    expect(heal.floater).toBeUndefined();

    const stateEnd = formatAbilityMessage(parseAbilityMessage(build8167({
      stringId: ABILITY_STRING.stateEnded,
      toCaster: true,
      ability: 0,
      type: 0x08,
      caster: '',
      target: 'WebRunner',
      values: [0x01000201],
    }))!, resolve)!;
    expect(stateEnd.text).toBe('You are no longer Stunned.');
    expect(stateEnd.channel).toBe('ability');

    const counter = formatAbilityMessage(parseAbilityMessage(build8167({
      stringId: 0x5e000050,
      toCaster: true,
      ability: 350,
      type: 0x08,
      caster: 'WebRunner',
      target: 'Enemy',
      values: [((0x80000000 | (12 << 10)) >>> 0) | 0],
    }))!, resolve)!;
    expect(counter.text).toBe('You Delete WebRunner Hyper-Speed upgrade!');

    const refresh = formatAbilityMessage(parseAbilityMessage(build8167({
      stringId: ABILITY_STRING.buffRefreshedSelf,
      toCaster: true,
      ability: 12,
      type: 0x00,
      caster: 'WebRunner',
      target: 'WebRunner',
      values: [0x01000000],
    }))!, resolve)!;
    expect(refresh.text).toBe('You have refreshed your already running Hyper-Speed ability.');
    expect(refresh.channel).toBe('ability');

    const ooc = formatAbilityMessage(parseAbilityMessage(build8167({
      stringId: ABILITY_STRING.outOfCombatOnly,
      toCaster: true,
      ability: 1061,
      type: 0x08,
      caster: 'WebRunner',
      target: 'WebRunner',
      values: [0, 0, 0, 0],
    }))!, resolve)!;
    expect(ooc.text).toBe('Soldier Upgrade may not be used while you are affected by the combat state.');
    expect(classifyAbilityMessage(parseAbilityMessage(build8167({
      stringId: ABILITY_STRING.outOfCombatOnly, toCaster: true, ability: 1061, type: 0x08, caster: 'A', target: 'A', values: [0],
    }))!)).toBe('ability');
  });
});

describe('80 ba ability refusal formatting (client.dll 0x621e52dc)', () => {
  it('suppresses silent codes 10 (NoClientMessage) and 19', () => {
    expect(formatAbilityRefusal({ abilityName: 'Soldier Upgrade', error: 10 })).toBeNull();
    expect(formatAbilityRefusal({ abilityName: 'Soldier Upgrade', error: 19 })).toBeNull();
  });

  it('formats stock refusal lines with seconds, IS deficit, and ability name', () => {
    expect(formatAbilityRefusal({ abilityName: 'Hyper-Speed', error: 5, cooldownSeconds: 12.2 }))
      .toBe('You must wait 13 more seconds to use Hyper-Speed again.');
    expect(formatAbilityRefusal({ abilityName: 'Deadly Shot', error: 7 }))
      .toBe('You do not have this ability loaded.');
    expect(formatAbilityRefusal({ abilityName: 'Logic Barrage', error: 17, isDeficit: 25 }))
      .toBe('Could not perform Logic Barrage.  You need 25 more Inner Strength.');
    expect(formatAbilityRefusal({ abilityName: 'Operative Upgrade', error: 21 }))
      .toBe('Operative Upgrade cannot be used during combat.');
    expect(formatAbilityRefusal({ abilityName: 'Logic Barrage', error: 34 }))
      .toBe('Target is not in range of this ability.');
    expect(formatAbilityRefusal({ abilityName: 'Hyper-Jump', error: 11 }))
      .toBe('You cannot use this ability while moving.');
  });

  it('does not forward CombatHud refused lines to System chat on the .uia HUD', () => {
    expect(forwardCombatLogToSystem('refused')).toBe(false);
    expect(forwardCombatLogToSystem('buffl')).toBe(false);
    expect(forwardCombatLogToSystem('hit')).toBe(true);
    expect(CHAT_CHANNEL_COLORS.combat_hit).toBe('Text_Chat_System_Combat_Dmg_Other');
    expect(CHAT_CHANNEL_COLORS.combat_got).toBe('Text_Chat_System_Combat_Dmg_Self');
    expect(CHAT_CHANNEL_COLORS.combat_miss).toBe('Text_Chat_System_Combat_Miss');
    expect(CHAT_CHANNEL_COLORS.combat).toBe('Text_Chat_System_Combat');
  });
});

describe('80 e7 Information delta & 80 e6 Experience gain formatting (client.dll 0x621e5b90 / 0x621e58f0)', () => {
  it('formats stock 80 e7 lines with comma-grouped amounts and suppresses silent reasons', () => {
    expect(formatInfoDelta(15860, 0x17)).toBe('You gained 15,860 information from searching a body.');
    expect(formatInfoDelta(-500, 0x08)).toBe('You lost 500 information from buying an item.');
    expect(formatInfoDelta(5000, 0x07)).toBe('You gained 5,000 information from selling an item.');
    expect(formatInfoDelta(250, 0x0f)).toBe('You gained 250 information from recycling an item.');
    expect(formatInfoDelta(0, 0x17)).toBeNull();
    expect(formatInfoDelta(100, 0x16)).toBeNull();
    expect(formatInfoDelta(100, 0x1a)).toBeNull();
  });

  it('formats stock 80 e6 lines with comma-grouped amounts and suppresses silent reasons', () => {
    expect(formatExpGain(391, 0x01)).toBe('You gained 391 experience from fighting.');
    expect(formatExpGain(1200, 0x02)).toBe('You gained 1,200 experience from completing a mission.');
    expect(formatExpGain(250, 0x1e)).toBe('You gained 250 experience from hacking a computer.');
    expect(formatExpGain(0, 0x01)).toBeNull();
    expect(formatExpGain(100, 0x17)).toBeNull();
    expect(formatExpGain(100, 0x19)).toBeNull();
    expect(formatExpGain(100, 0x1a)).toBeNull();
    expect(formatExpGain(100, 0x1c)).toBeNull();
  });
});

describe('HudState + createCore runtime wiring for 81 67, 80 ba, 80 e7, 80 e6', () => {
  it('decodes 81 67 without unknownOps, suppresses 80 ba error 10, and emits stock System chat lines', async () => {
    const prevRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => { setTimeout(() => cb(0), 0); return 0; }) as any;
    const listeners = new Set<(e: any) => void>();
    const client: any = {
      open: true, creations: [], rpcs: [], views: [],
      on(f: (e: any) => void) { listeners.add(f); return () => listeners.delete(f); },
      rpc() {},
    };
    const core = createCore(client, { position: () => [0, 0, 0], yaw: () => 0 });
    try {
      const pushRpc = (bytes: Uint8Array) => {
        client.rpcs.push({ src: 'self', bytes, at: 100 });
        for (const f of listeners) f({ t: 'rpc', src: 'self' });
      };

      pushRpc(build8167({
        stringId: ABILITY_STRING.healSelf,
        toCaster: true,
        ability: 0x1000,
        abilityObject: (0x80000000 | (77 << 10)) >>> 0,
        type: 0x07,
        caster: 'WebRunner',
        target: 'WebRunner',
        values: [95, 0],
      }));
      pushRpc(build80ba(454, 7, 0));
      pushRpc(build80ba(1061, 10, 0)); // silent NoClientMessage
      pushRpc(build80e7(15860, 0x17));
      pushRpc(build80e6(391, 0x01));

      await new Promise((r) => setTimeout(r, 20));

      expect(core.state.stats.unknownOps.get(0x8167)).toBeUndefined();
      expect(core.state.info).toBe(15860);
      const lines = core.state.chat.map((c) => ({ ch: c.line.channel, text: c.line.text }));
      expect(lines).toContainEqual({ ch: 'system', text: 'You gained 15,860 information from searching a body.' });
      expect(lines).toContainEqual({ ch: 'system', text: 'You gained 391 experience from fighting.' });
      expect(lines).toContainEqual({ ch: 'ability', text: 'You do not have this ability loaded.' });
      expect(lines).toContainEqual({ ch: 'ability', text: 'Your ability 77 has restored 95 health to yourself.' });
      expect(lines.some((l) => l.ch === 'modal')).toBe(false);
      expect(lines.some((l) => l.text.includes('error 10'))).toBe(false);
    } finally {
      core.destroy();
      globalThis.requestAnimationFrame = prevRaf;
    }
  });
});

const INSTALL = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
describe.skipIf(!existsSync(INSTALL))('real 7.6005 stringtable_client coverage', () => {
  it('resolves every 80 e7, 80 e6, 80 ba, and core 81 67 string id from the install', async () => {
    const store = await AssetStore.open(new NodeFS(INSTALL));
    const sta = parseSta(await store.read(STA.client));
    for (const id of INFO_DELTA_REASONS) if (id !== null) expect(sta.get(id), `80e7 0x${id.toString(16)}`).toBeTruthy();
    for (const id of EXP_GAIN_REASONS) if (id !== null) expect(sta.get(id), `80e6 0x${id.toString(16)}`).toBeTruthy();
    for (const id of Object.values(REFUSAL_STRING_IDS)) if (id !== null) expect(sta.get(id), `80ba 0x${id.toString(16)}`).toBeTruthy();
    for (const id of Object.values(ABILITY_STRING)) expect(sta.get(id), `8167 0x${id.toString(16)}`).toBeTruthy();
  });
});
