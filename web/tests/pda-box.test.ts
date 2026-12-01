import { describe, expect, it } from 'vitest';
import { PDA_CAPTION, PdaQueue, parsePdaMessage } from '../src/ui/parity/pda-box';

/** Retail's level-3 advice (luizoe Recursion), as hds PlayerProgression.BuildLevelUpAdvice sends it. */
const retail = new Uint8Array([0x81, 0x8c, 0, 0, 0, 0, 0x2e, 0, 0, 0x80, 0x0e, 0, 1, 0, 1, 0, 0]);
const strings: Record<number, string> = { [PDA_CAPTION]: 'SYSTEM MESSAGES', 0x8000002e: 'Visit Mercury in Uriah.', 0x0400057d: 'The archive constructs.' };
const str = (id: number) => strings[id];
const advice = (id: number, pda = 1, transient = 0) => {
  const b = retail.slice();
  new DataView(b.buffer).setUint32(6, id, true);
  b[12] = pda; b[13] = transient;
  return b;
};

describe('81 8c PDA messages (client.dll 0x6217e1e0, PDA box 0x620e7ce0)', () => {
  it('reads the fields of the retail level-up advice: PDA on, Transient off', () => {
    expect(parsePdaMessage(retail)).toEqual({ speaker: 0, stringId: 0x8000002e, text: '', pda: true, transient: false });
    expect(parsePdaMessage(new Uint8Array([0x81, 0x8d, 0]))).toBeNull();
  });

  it('shows the advice in the PDA box: caption SYSTEM MESSAGES, the string as its text', () => {
    const q = new PdaQueue(str);
    expect(q.push(parsePdaMessage(retail)!)).toBe(true);
    expect(q.front).toEqual({ title: 'SYSTEM MESSAGES', text: 'Visit Mercury in Uriah.' });
  });

  it('queues several and shows the next one on Close', () => {
    const q = new PdaQueue(str);
    q.push(parsePdaMessage(retail)!);
    q.push(parsePdaMessage(advice(0x0400057d))!);
    expect(q.front?.text).toBe('Visit Mercury in Uriah.');
    expect(q.close()?.text).toBe('The archive constructs.');
    expect(q.close()).toBeNull();
  });

  it('leaves a Transient-only message to the compass popup', () => {
    const q = new PdaQueue(str);
    expect(q.push(parsePdaMessage(advice(0x8000002e, 0, 1))!)).toBe(false);
    expect(q.front).toBeNull();
  });
});
