import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { CHAT_SCROLLBACK_LINES, CHAT_MODEL_LINES, chatRowsToDrop } from '../src/ui/chat-cap';

describe('chat line limit (client.dll ChatScrollBackLines)', () => {
  it('keeps 100 lines a pane (cvar default 0x64, 0x627bee00) and both panes\' worth in the model', () => {
    expect(CHAT_SCROLLBACK_LINES).toBe(100);
    expect(CHAT_MODEL_LINES).toBe(200);
    expect(chatRowsToDrop(99)).toBe(0);
    expect(chatRowsToDrop(100)).toBe(0);
    expect(chatRowsToDrop(137)).toBe(37);
  });

  it('the HUD model lets the oldest lines go, with indexes and marks as before', async () => {
    const { HudState } = await import('../src/ui/state');
    const st = new HudState({ creations: [], rpcs: [], on: () => () => {} } as any);
    const mark = st.chat.length;
    for (let i = 0; i < 450; i++) st.sys(`line ${i}`);
    expect(st.chat.length).toBe(mark + 450);
    expect(st.chat.retained).toBe(CHAT_MODEL_LINES);
    expect(st.chat.first).toBe(mark + 450 - CHAT_MODEL_LINES);
    expect(st.chat.at(st.chat.first - 1)).toBeUndefined();
    expect(st.chat.at(-1)?.line.text).toBe('line 449');
    expect(st.chat.slice(mark + 440).map((c) => c.line.text)).toEqual(Array.from({ length: 10 }, (_, i) => `line ${440 + i}`));
    expect([...st.chat].length).toBe(CHAT_MODEL_LINES);
    expect(st.chat.find((c) => c.line.text === 'line 0')).toBeUndefined();
  });

  const installDir = 'C:/Users/russe/Developer/mxo-client/MxO';
  const itWithInstall = existsSync(installDir + '/client.dll') ? it : it.skip;
  itWithInstall('7.6005 client.dll registers ChatScrollBackLines with 100', () => {
    const dll = readFileSync(installDir + '/client.dll');
    // the PE sections, to read the pushed string's address (image base 0x62000000)
    const pe = dll.readUInt32LE(0x3c), nsec = dll.readUInt16LE(pe + 6), opt = dll.readUInt16LE(pe + 20);
    const base = dll.readUInt32LE(pe + 24 + 28);
    const secs = Array.from({ length: nsec }, (_, k) => { const o = pe + 24 + opt + k * 40; return { va: dll.readUInt32LE(o + 12), size: dll.readUInt32LE(o + 16), raw: dll.readUInt32LE(o + 20) }; });
    const toOff = (va: number) => { const r = va - base; const sct = secs.find((x) => r >= x.va && r < x.va + x.size); return sct ? r - sct.va + sct.raw : -1; };
    // 0x627bee07: push 0x64; push "ChatScrollBackLines"
    const pat = Buffer.from([0x6a, 0x64, 0x68]);
    let found = false;
    for (let i = dll.indexOf(pat); i >= 0 && !found; i = dll.indexOf(pat, i + 1)) {
      const o = toOff(dll.readUInt32LE(i + 3));
      if (o > 0 && dll.toString('latin1', o, o + 20) === 'ChatScrollBackLines' + String.fromCharCode(0)) found = true;
    }
    expect(found).toBe(true);
  });
});
