import { describe, expect, it } from 'vitest';
import { DEMEANORS, MOODS, demeanorId, demeanorOfStance, moodChoices, moodWord, resolveMood } from '../src/ui/s8social/moods';
import { runCommand, type CommandHost } from '../src/ui/s8social/commands';
import { EmotePlayer } from '../src/ui/s8social/emote-player';
import type { ViewParse } from '../src/net/views';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
// The install's strings for the mood commands (stringtable_client) and the level line.
const STRINGS: Record<number, string> = {
  0x3a000077: '/mood', 0x3a00007c: 'You must be level %1I before you can use that mood.', 0x580015d5: '/mood normal',
  0x5800164d: '/mood drunk', 0x5800164b: '/mood hurt', 0x58001647: '/mood shy', 0x58001649: '/mood fidgety', 0x58001645: '/mood bouncy',
  0x58001643: '/mood casual', 0x58001641: '/mood cautious', 0x5800163f: '/mood stoic', 0x5800163d: '/mood shifty', 0x5800163b: '/mood aggressive',
  0x58001639: '/mood regal', 0x58001637: '/mood sly', 0x58001633: '/mood sultry', 0x04000513: '/mood cold', 0x58001635: '/mood cocky',
  0x04000514: '/mood umbrella', 0x58001631: '/mood sexy',
};
const str = (id: number) => STRINGS[id];

describe('moods', () => {
  it("number demeanors as the client's movement module does", () => {
    expect(DEMEANORS).toHaveLength(26);
    expect(demeanorId('None')).toBe(0);
    expect(demeanorId('Drunk')).toBe(0x16); // native QA: the stock client sent 35 16 for /mood drunk
    expect(demeanorId('Umbrella')).toBe(25);
    expect(MOODS.map(([, , l]) => l)).toEqual([0, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20]);
    expect(demeanorOfStance(0x1600)).toBe(22);
    expect(moodWord('/mood drunk')).toBe('drunk');
    expect(moodWord('/mood drunk (L 3)')).toBeNull();
  });

  it('resolve words to demeanors with the minimum level', () => {
    expect(moodChoices(str).map((m) => m.word)).toEqual(['normal', 'drunk', 'hurt', 'shy', 'fidgety', 'bouncy', 'casual', 'cautious', 'stoic', 'shifty', 'aggressive', 'regal', 'sly', 'sultry', 'cold', 'cocky', 'umbrella', 'sexy']);
    expect(resolveMood('Drunk', 10, str)).toEqual({ mood: { word: 'drunk', demeanor: 22, name: 'Drunk', level: 3 } });
    expect(resolveMood('sexy', 10, str)).toEqual({ refused: 'You must be level 20 before you can use that mood.' });
    expect(resolveMood('normal', 1, str)).toMatchObject({ mood: { demeanor: 0 } });
    expect(resolveMood('angry', 50, str)).toBeNull();
  });

  it('/mood sends 35 <demeanor>, lists, refuses', () => {
    const sent: string[] = [], said: string[] = [];
    const h = { rpc: (b: Uint8Array) => sent.push(hex(b)), sys: (t: string) => said.push(t), str, level: () => 10, afk: { on: false } } as unknown as CommandHost;
    expect(runCommand('/mood drunk', h)).toBe(true);
    expect(runCommand('/mood normal', h)).toBe(true);
    runCommand('/mood sexy', h);
    runCommand('/mood', h);
    runCommand('/mood angry', h);
    expect(sent).toEqual(['35 16', '35 00']);
    expect(said[0]).toBe('You must be level 20 before you can use that mood.');
    expect(said[1]).toMatch(/^Moods: normal, drunk, .*sultry \(L 15\), .*sexy \(L 20\)$/);
    expect(said[2]).toBe('Unknown mood: angry. Type /mood for the list.');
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
