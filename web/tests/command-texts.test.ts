import { describe, expect, it } from 'vitest';
import { AFK_OFF, AFK_ON, UNRECOGNIZED, runCommand, type CommandHost } from '../src/ui/s8social/commands';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
function host(strings: Record<number, string> = {}) {
  const sent: string[] = [], said: string[] = [];
  const h = { rpc: (b: Uint8Array) => sent.push(hex(b)), sys: (t: string) => said.push(t), str: (id: number) => strings[id], afk: { on: false }, emote: () => {} } as unknown as CommandHost;
  return { h, sent, said };
}

describe('the stock command texts (client.dll 0x6225a73d, 0x6225a1b6)', () => {
  it('an unknown /word prints string 0x2e000002 and nothing more', () => {
    const { h, said, sent } = host({ [UNRECOGNIZED]: 'Unrecognized command.  Please try again.' });
    expect(runCommand('/c hello', h)).toBe(true);
    expect(runCommand('/f', h)).toBe(true);
    expect(said).toEqual(['Unrecognized command.  Please try again.', 'Unrecognized command.  Please try again.']);
    expect(sent).toEqual([]);
    const bare = host();
    runCommand('/zzz', bare.h);
    expect(bare.said).toEqual(['Unrecognized command.  Please try again.']);
  });
  it("/afk prints the client's own line and sends 2a <on>", () => {
    const { h, said, sent } = host({ [AFK_ON]: 'You are now marked AFK.', [AFK_OFF]: 'You are no longer marked AFK.' });
    runCommand('/afk', h);
    runCommand('/afk', h);
    expect(sent).toEqual(['2a 01', '2a 00']);
    expect(said).toEqual(['You are now marked AFK.', 'You are no longer marked AFK.']);
  });
});
