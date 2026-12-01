import { describe, expect, it } from 'vitest';
import { DEMEANORS, MOODS, demeanorId, demeanorOfStance, moodChoices, resolveMood } from '../src/ui/s8social/moods';
import { runCommand, type CommandHost } from '../src/ui/s8social/commands';
import { EmotePlayer } from '../src/ui/s8social/emote-player';
import type { ViewParse } from '../src/net/views';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
// The install's ID_MOOD_* strings (stringtable_client) and the client's mood lines.
const STRINGS: Record<number, string> = {
  0x3a000077: '/mood', 0x3a00007a: 'off', 0x3a000079: 'normal', 0x580014ef: 'drunk', 0x580014f1: 'hurt', 0x580014f5: 'shy',
  0x580013f9: 'fidgety', 0x580014e5: 'bouncy', 0x580014e7: 'casual', 0x580014e9: 'cautious', 0x580014cd: 'stoic', 0x580014f3: 'shifty',
  0x580014c9: 'aggressive', 0x3a00007b: 'regal', 0x580014f7: 'sly', 0x580014cf: 'sultry', 0x580014ed: 'cold', 0x580014eb: 'cocky',
  0x580014f9: 'umbrella', 0x580014cb: 'sexy',
  0x3a00007c: 'You must be level %1I before you can use that mood.', 0x3a00007d: '"%s" is not a known mood.',
  0x02000158: "You're already in that mood.", 0x3a00007e: "You have successfully changed your RSI's mood.",
};
const str = (id: number) => STRINGS[id];

describe('moods', () => {
  it("number demeanors as the client's movement module does, from its own mood table", () => {
    expect(DEMEANORS).toHaveLength(26);
    expect(demeanorId('None')).toBe(0);
    expect(demeanorId('Drunk')).toBe(0x16); // native QA: the stock client sent 35 16 for /mood drunk
    expect(demeanorId('Umbrella')).toBe(25);
    // emotes.pyc's 19 moods.addMood calls: off and normal, then Drunk 3 ... Sexy 20.
    expect(MOODS).toHaveLength(19);
    expect(MOODS.map(([, , l]) => l)).toEqual([0, 0, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20]);
    expect(demeanorOfStance(0x1600)).toBe(22);
  });

  it('resolve words to demeanors with the minimum level and the mood you are in', () => {
    expect(moodChoices(str).map((m) => m.word)).toEqual(['off', 'normal', 'drunk', 'hurt', 'shy', 'fidgety', 'bouncy', 'casual', 'cautious', 'stoic', 'shifty', 'aggressive', 'regal', 'sly', 'sultry', 'cold', 'cocky', 'umbrella', 'sexy']);
    expect(resolveMood('Drunk', 10, str)).toEqual({ mood: { word: 'drunk', demeanor: 22, name: 'Drunk', level: 3 } });
    expect(resolveMood('sexy', 10, str)).toEqual({ refused: 'You must be level 20 before you can use that mood.' });
    expect(resolveMood('off', 1, str)).toMatchObject({ mood: { demeanor: 0 } });
    expect(resolveMood('drunk', 10, str, 22)).toEqual({ refused: "You're already in that mood." });
    expect(resolveMood('angry', 50, str)).toBeNull();
    // Without the install's strings, the demeanor names stand in.
    expect(moodChoices(() => undefined).slice(0, 3).map((m) => m.word)).toEqual(['off', 'normal', 'drunk']);
  });

  it("/mood sends 35 <demeanor> with the client's lines", () => {
    const sent: string[] = [], said: string[] = [];
    let current: number | undefined = 0;
    const h = { rpc: (b: Uint8Array) => sent.push(hex(b)), sys: (t: string) => said.push(t), str, level: () => 10, demeanor: () => current, afk: { on: false } } as unknown as CommandHost;
    runCommand('/mood drunk', h);
    current = 22;
    runCommand('/mood drunk', h);
    runCommand('/mood off', h);
    runCommand('/mood sexy', h);
    runCommand('/mood angry', h);
    runCommand('/mood', h);
    expect(sent).toEqual(['35 16', '35 00']);
    expect(said.slice(0, 5)).toEqual([
      "You have successfully changed your RSI's mood.", "You're already in that mood.", "You have successfully changed your RSI's mood.",
      'You must be level 20 before you can use that mood.', '"angry" is not a known mood.',
    ]);
    expect(said[5]).toMatch(/^Moods: off, normal, drunk, .*sultry \(L 15\), .*sexy \(L 20\)$/);
  });

  it("put a view's demeanor on its avatar, late or not", async () => {
    const parsed = new Set<(r: ViewParse, list: Uint8Array) => void>();
    const calls: [number, string | null][] = [];
    const loaded = new Set([100]);
    const avatars = { character: (id: number) => (loaded.has(id) ? { play: async () => true, setDemeanor: async (n: string | null) => { calls.push([id, n]); return { idle: `Stand_Idle1_${n}`, walk: '' }; } } : undefined) };
    const p = new EmotePlayer({ str, avatars: () => avatars, selfId: 100, world: { parsed } });
    const feed = (view: number, stance: number) => { for (const f of parsed) f({ events: [{ type: 'update', view, state: { stance } }] } as unknown as ViewParse, new Uint8Array()); };
    feed(2, 0x1600); // own view: 02 00 01 01 00 16
    feed(7, 0x0b00); // another player, not loaded yet
    feed(2, 0x1600); // unchanged: nothing more
    expect(calls).toEqual([[100, 'Drunk']]);
    loaded.add(7);
    feed(9, 0x0000);
    expect(calls).toEqual([[100, 'Drunk'], [7, 'Shy']]); // 7 once it loads; 9 has no avatar yet
    p.onDemeanor(2, 0); // a Demeanor creation attribute / /mood normal
    expect(calls.at(-1)).toEqual([100, 'None']);
    expect([...p.demeanors]).toEqual([[2, 0], [7, 11], [9, 0]]);
  });
});
