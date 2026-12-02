/**
 * Unit tests for the stock 7.6005 emote clip resolution pipeline:
 *  - `src/formats/ltp.ts` (`LTPb` archive reader + Python 2.3 `emotes.pyc` action extractor)
 *  - `src/ui/s8social/emotes.ts` (`buildPairedEmoteClips`, `resolveEmoteClip`, `emoteClipCoverage`)
 *  - `src/ui/s8social/emote-player.ts` (`EmotePlayer` plain + paired actor/partner playback)
 */
import { existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { MONOLITH_LTP_PATH, parseLtpEntries, parsePycEmoteActions, readLtpEntry } from '../src/formats/ltp';
import { parseAnimTable } from '../src/formats/animtbl';
import { parseIldb, type Ildb, type IlMove } from '../src/formats/ilb';
import { parseSta, STA } from '../src/ui/install/sta';
import {
  EMOTES, INTERACTIVE_EMOTES_ILDB, PAIRED_EMOTES,
  buildPairedEmoteClips, emoteClipCoverage, resolveEmoteClip,
  type EmoteClipTable,
} from '../src/ui/s8social/emotes';
import { EmotePlayer } from '../src/ui/s8social/emote-player';
import type { ViewParse } from '../src/net/views';

// ---- synthetic builders (no game data) -------------------------------------------------------------------

function makeLtpArchive(entries: { name: string; data: Uint8Array; compress?: boolean }[], trailer?: Uint8Array): Uint8Array {
  const w = new W();
  for (const e of entries) {
    const method = e.compress ? 8 : 0;
    const payload = e.compress ? new Uint8Array(deflateRawSync(e.data)) : e.data;
    w.str('LTPb')
      .u16(20).u16(0).u16(method).u16(0).u16(0)
      .u32(0).u32(payload.length).u32(e.data.length)
      .u16(e.name.length).u16(0)
      .str(e.name)
      .raw(payload);
  }
  if (trailer) w.raw(trailer);
  return w.bytes();
}

/** Build a synthetic Python 2.3 `.pyc` calling `emotes.<method>(*args)` in sequence. */
function makeSyntheticEmotesPyc(calls: { method: string; args: (string | number)[] }[]): Uint8Array {
  const consts: (string | number | null)[] = [null];
  const names: string[] = ['emotes'];
  const internConst = (v: string | number) => {
    const idx = consts.indexOf(v);
    if (idx >= 0) return idx;
    consts.push(v);
    return consts.length - 1;
  };
  const internName = (s: string) => {
    const idx = names.indexOf(s);
    if (idx >= 0) return idx;
    names.push(s);
    return names.length - 1;
  };

  const bc: number[] = [];
  const emit = (op: number, arg?: number) => {
    bc.push(op);
    if (op >= 90) { bc.push((arg ?? 0) & 0xff, ((arg ?? 0) >> 8) & 0xff); }
  };
  for (const c of calls) {
    emit(101, internName('emotes'));        // LOAD_NAME emotes
    emit(105, internName(c.method));        // LOAD_ATTR (Python 2.3 opcode 105)
    for (const a of c.args) emit(100, internConst(a)); // LOAD_CONST
    emit(131, c.args.length);               // CALL_FUNCTION
    emit(1);                                // POP_TOP
  }
  emit(100, 0); // LOAD_CONST None
  emit(83);     // RETURN_VALUE

  const marshalVal = (w: W, v: string | number | null) => {
    if (v === null) { w.u8(0x4e); return; } // 'N'
    if (typeof v === 'number') { w.u8(0x69).u32(v >>> 0); return; } // 'i'
    w.u8(0x73).u32(v.length).str(v); // 's'
  };

  const w = new W();
  w.raw([0x3b, 0xf2, 0x0d, 0x0a]).u32(0); // Python 2.3 magic + mtime
  w.u8(0x63); // 'c' code object
  w.u32(0).u32(0).u32(8).u32(0); // argcount, nlocals, stacksize, flags
  w.u8(0x73).u32(bc.length).raw(bc); // code bytes
  w.u8(0x28).u32(consts.length); for (const c of consts) marshalVal(w, c); // consts tuple
  w.u8(0x28).u32(names.length); for (const n of names) marshalVal(w, n);   // names tuple
  w.u8(0x28).u32(0); // varnames
  w.u8(0x28).u32(0); // freevars
  w.u8(0x28).u32(0); // cellvars
  marshalVal(w, 'emotes.py'); // filename
  marshalVal(w, '?');         // name
  w.u32(1);                   // firstlineno
  marshalVal(w, '');          // lnotab
  return w.bytes();
}

function makeSyntheticIldb(moves: { actionKey: string; aggrAnimId: number; defeAnimId?: number }[]): Ildb {
  const ilMoves: IlMove[] = moves.map((m, index) => ({
    index,
    groupIndex: 0,
    groupName: 'Interactive Emotes',
    name: `Move ${index}`,
    flags: 0,
    flagInfo: {} as any,
    durationMs: 1000,
    grid: { words: [0, 0, 0, 0, 0, 0], sets: [0n, 0n, 0n] },
    rules: {
      ok: true,
      raw: new Uint8Array(0),
      rules: [{ type: 13, className: 'ActionSelectionRule', kind: 'actionSelection', subject: 4, subjectName: 'actor', value: m.actionKey, qualifier: '' } as any],
    },
    aggressor: m.aggrAnimId ? [{ kind: 'anim', tag: 'ANIM', timeMs: 0, animId: m.aggrAnimId }] : [],
    defender: m.defeAnimId ? [{ kind: 'anim', tag: 'ANIM', timeMs: 0, animId: m.defeAnimId }] : [],
    extra: [],
    raw: new Uint8Array(0),
  }));
  return {
    header: { size: 0, groupCount: 1, version: 0x01000012, magic: 0xdabeef02 },
    groups: [{ index: 0, name: 'Interactive Emotes', path: ['Interactive Emotes'], moves: ilMoves, raw: new Uint8Array(0) }],
    moves: ilMoves,
  };
}

// ---- synthetic tests (always run in CI) ------------------------------------------------------------------

describe('Monolith.ltp and emotes.pyc parser', () => {
  it('parses stored and raw-deflated LTPb entries and stops at non-LTPb trailers', async () => {
    const raw = new Uint8Array([1, 2, 3, 4, 5]);
    const big = new TextEncoder().encode('hello monolith ltp '.repeat(12));
    const archive = makeLtpArchive(
      [{ name: 'stored.bin', data: raw, compress: false }, { name: 'Emotes.pyc', data: big, compress: true }],
      new Uint8Array([0x4c, 0x54, 0x50, 0x61, 0, 0, 0, 0]), // central dir trailer
    );
    const entries = parseLtpEntries(archive);
    expect(entries.map((e) => [e.name, e.method, e.uncompSize])).toEqual([
      ['stored.bin', 0, 5],
      ['Emotes.pyc', 8, big.length],
    ]);
    expect(await readLtpEntry(archive, 'stored.bin')).toEqual(raw);
    expect(await readLtpEntry(archive, 'emotes.pyc')).toEqual(big);
    expect(await readLtpEntry(archive, 'missing.pyc')).toBeNull();
  });

  it('extracts ordered action suffixes matching EmoteDictionary.createActionID', () => {
    const pyc = makeSyntheticEmotesPyc([
      { method: 'addEmote', args: [0x580002e6, 'beckon', 'BECKON'] },
      { method: 'addEmote', args: [0x58000d57, 'nod', 'NOD'] },
      { method: 'addZion', args: [0x58000d57, 'nod_zion'] },
      { method: 'addMachines', args: [0x58000d57, 'nod_mach'] },
      { method: 'addMerovingian', args: [0x58000d57, 'nod_mero'] },
      { method: 'addInteractiveEmote', args: [0x58000dfd, 'Beckon', 'hug', 'ShakeHead', 'HUG'] },
    ]);
    expect(parsePycEmoteActions(pyc)).toEqual([
      '', 'beckon', 'nod', 'nod_zion', 'nod_mach', 'nod_mero', 'Beckon', 'hug', 'ShakeHead',
    ]);
  });
});

describe('emote clip resolution (animtbl + Interactive Emotes ILDB)', () => {
  const animById = new Map<number, string>([
    [10, 'Stand_Emote_Nod'],
    [11, 'Sit_Emote_Nod'],
    [12, 'Stand_Emote_PointL'],
    [20, 'Stand_Emote_2PHug_A'],
    [21, 'Stand_Emote_2PHug_D'],
    [30, 'Stand_Emote_2PKissRing_D'],
    [31, 'Stand_Emote_2PKissRing_A'],
    [40, 'Stand_Emote_2PBangHurt_A'],
    [41, 'Stand_Emote_2PBangMiss_D'],
    [42, 'Stand_Emote_2PBangMiss2_D'],
  ]);
  const names = new Map([...animById.values()].map((n) => [n.toLowerCase(), n]));
  const db = makeSyntheticIldb([
    { actionKey: 'stand_emote_hug', aggrAnimId: 20, defeAnimId: 21 },
    { actionKey: 'stand_emote_kissthering', aggrAnimId: 30, defeAnimId: 31 },
    { actionKey: 'stand_emote_bangbang2person', aggrAnimId: 40, defeAnimId: 41 },
    { actionKey: 'stand_emote_bangbang2person', aggrAnimId: 40, defeAnimId: 42 },
  ]);
  const paired = buildPairedEmoteClips(db, animById);
  const table: EmoteClipTable = {
    names,
    actions: ['', 'nod', 'pointl', 'hug', 'kissthering', 'bangbang2person'],
    paired,
  };

  it('resolves direct animtbl clips with stance preference and stand fallback', () => {
    expect(resolveEmoteClip(1, table, 'stand')).toEqual({ clip: 'Stand_Emote_Nod', actionName: 'nod', source: 'animtbl' });
    expect(resolveEmoteClip(1, table, 'sit')).toEqual({ clip: 'Sit_Emote_Nod', actionName: 'nod', source: 'animtbl' });
    expect(resolveEmoteClip(2, table, 'sit')).toEqual({ clip: 'Stand_Emote_PointL', actionName: 'pointl', source: 'animtbl' });
  });

  it('resolves paired ILDB clips with actor + partner (preserving role swap and first-variant win)', () => {
    expect(resolveEmoteClip(3, table)).toEqual({ clip: 'Stand_Emote_2PHug_A', partnerClip: 'Stand_Emote_2PHug_D', actionName: 'hug', source: 'ildb' });
    expect(resolveEmoteClip(4, table)).toEqual({ clip: 'Stand_Emote_2PKissRing_D', partnerClip: 'Stand_Emote_2PKissRing_A', actionName: 'kissthering', source: 'ildb' });
    expect(resolveEmoteClip(5, table)).toEqual({ clip: 'Stand_Emote_2PBangHurt_A', partnerClip: 'Stand_Emote_2PBangMiss_D', actionName: 'bangbang2person', source: 'ildb' });
  });

  it('plays both requester and partner clips on paired accept (kind 0x02) via EmotePlayer', async () => {
    const calls: [number, string][] = [];
    const parsed = new Set<(r: ViewParse, list: Uint8Array) => void>();
    const player = new EmotePlayer({
      str: (id) => (id === 0x58000dfd ? '/hug' : id === 0x58000d57 ? '/agree' : undefined),
      avatars: () => ({
        character: (id: number) => ({
          play: async (clip: string) => { calls.push([id, clip]); return true; },
        }),
      }),
      selfId: 99,
      world: { parsed },
    });
    await player.ready;
    // Populate resolved tables as if loaded from install
    player.names = names;
    player.actions = new Array(204).fill('');
    player.actions[7] = 'nod';
    player.actions[202] = 'hug';
    player.paired = paired;

    const emit = (ev: any) => { for (const f of parsed) f({ events: [ev], trailing: 0 } as any, new Uint8Array(0)); };

    // 1. Plain /agree (action 7) on self view (view 2 -> selfId 99)
    emit({ type: 'update', view: 2, state: { flags: 0x20, block: { counter: 1, kind: 0x40, stance: 0, action: 0x25, emote: 7, ability: 0x1000 } } });
    // 2. Paired /hug accept (action 202, kind 0x02) from self (view 2) with partner view 31 (spawn 2 -> 0x0002001f)
    emit({ type: 'update', view: 2, state: { flags: 0x20, block: { counter: 2, kind: 0x02, stance: 0, action: 0x25, emote: 202, ability: 0x1000, target: 0x0002001f } } });
    // 3. Paired /hug accept observed where requester is view 31 and partner is self (view 2 -> selfId 99)
    emit({ type: 'update', view: 31, state: { flags: 0x20, block: { counter: 3, kind: 0x02, stance: 0, action: 0x25, emote: 202, ability: 0x1000, target: 0x00010002 } } });

    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual([
      [99, 'Stand_Emote_Nod'],
      [99, 'Stand_Emote_2PHug_A'],
      [31, 'Stand_Emote_2PHug_D'],
      [31, 'Stand_Emote_2PHug_A'],
      [99, 'Stand_Emote_2PHug_D'],
    ]);
    expect(player.played[1]).toMatchObject({ clip: 'Stand_Emote_2PHug_A', partnerClip: 'Stand_Emote_2PHug_D', played: true, partnerPlayed: true });
    player.destroy();
  });
});

// ---- real install verification (skipped in CI without MXO_INSTALL) ---------------------------------------

const INSTALL = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const describeInstall = existsSync(`${INSTALL}/${MONOLITH_LTP_PATH}`) ? describe : describe.skip;

describeInstall('real install emote clip coverage (213/213 rows, 239/239 actions)', () => {
  it('resolves every server action and every emote row from Monolith.ltp + 0x3a0002fe + animations.tbl', async () => {
    const { NodeFS } = await import('../tools/nodefs');
    const { AssetStore } = await import('../src/assets');
    const store = await AssetStore.open(new NodeFS(INSTALL));
    const sta = parseSta(await store.read(STA.client));
    const animTbl = parseAnimTable(await store.read(0x2400002d));
    const names = new Map([...animTbl.ids.keys()].map((n) => [n.toLowerCase(), n]));
    const pyc = await readLtpEntry(await store.readPath(MONOLITH_LTP_PATH), 'emotes.pyc');
    expect(pyc).not.toBeNull();
    const actions = parsePycEmoteActions(pyc!);
    expect(actions.length).toBe(240);

    const paired = buildPairedEmoteClips(parseIldb(await store.read(INTERACTIVE_EMOTES_ILDB)), animTbl.names);
    expect(paired.size).toBeGreaterThanOrEqual(17);

    const table: EmoteClipTable = { names, actions, paired };
    // Every server action 1..239 resolves
    const missingActions: number[] = [];
    for (let a = 1; a < actions.length; a++) {
      if (!resolveEmoteClip(a, table)) missingActions.push(a);
    }
    expect(missingActions).toEqual([]);

    // Every emote row (196 EMOTES + 17 PAIRED_EMOTES = 213) resolves
    const cov = emoteClipCoverage((id) => sta.get(id), table);
    expect(cov.total).toBe(EMOTES.length + PAIRED_EMOTES.length);
    expect(cov.hit).toBe(cov.total);
    expect(cov.missing).toEqual([]);

    // Spot-check previously broken plain and paired emotes
    expect(resolveEmoteClip(7, table)?.clip.toLowerCase()).toBe('stand_emote_nod');       // /agree
    expect(resolveEmoteClip(12, table)?.clip.toLowerCase()).toBe('stand_emote_pointl');   // /pointleft
    expect(resolveEmoteClip(202, table)).toMatchObject({ clip: 'Stand_Emote_2PHug_A', partnerClip: 'Stand_Emote_2PHug_D', source: 'ildb' });
    expect(resolveEmoteClip(190, table)).toMatchObject({ clip: 'Stand_Emote_2PShakeHand_A', partnerClip: 'Stand_Emote_2PShakeHand_D', source: 'ildb' });
    expect(resolveEmoteClip(211, table)).toMatchObject({ clip: 'Stand_Emote_2PKissRing_D', partnerClip: 'Stand_Emote_2PKissRing_A', source: 'ildb' });
    expect(resolveEmoteClip(238, table)).toMatchObject({ clip: 'Stand_Emote_2PBangHurt_A', partnerClip: 'Stand_Emote_2PBangMiss_D', source: 'ildb' });
  });
});
